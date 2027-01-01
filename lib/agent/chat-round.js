import { failoverAllowed, mayFailover } from '../failover/failover-mask.js';
import { messagesText, backoffSecs, earliestReset } from '../tui/transcript-text.js';
import { providerFallback, classify, isGone } from '../clients/provider-fallback.js';
import { recordLocalFailure } from '../gateway/availability.js';
import { Failover, failoverNote } from '../failover/failover.js';
import { isInterrupt, cooldownLeft } from '../failover/retry-gate.js';
import { isTransient } from '../failover/standby.js';
import { discardNote, shouldAskAgain, withContinuation } from '../failover/continuation.js';
import { emit } from '../events.js';
import { paintText, note, card, replyMark, waveNote, panel } from '../look.js';
import { piped, dim } from '../ansi.js';
import { ARROWS, ERROR, GREY } from '../palette.js';
import { isExhaustedError, isUpstreamFailure } from '../failover/gateway-errors.js';
import { waitUntil, backoff } from '../failover/wait.js';
import { out as stdout } from 'std';
import { emptyReplyNote, routeLine, routeName, formatMeta, fmtNum, fmtMs } from '../session/usage-stats.js';
import { recordLatency } from '../gateway/latency.js';
import { messageClick } from '../tui/open-message.js';
import { MarkdownStream, renderReply } from '../tui/markdown.js';
import { replyTrimmer, callHider } from '../reply-trim.js';
import { done as doneQuip } from '../tui/quips.js';
import { colorMeta, colorReasoning, lastLines } from '../tui/rawcolor.js';
import { runtime } from '../session/runtime.js';
import { ui } from '../session/ui-state.js';
import { AUTO_SKIPS, BACKOFF_SECS, routeFailure, routePainter, standby, standbyReady } from '../gateway/state.js';
import { checkStop, spentTokens, shownMessages, totalChars } from './state.js';
import { keepPanel } from '../session/state.js';
import { resolvePromptTier, tierOptions } from './model-profiles.js';
import { noteDisplaced } from '../failover/pin.js';
import { livePanel, showPanel, startSpinner } from '../tui/session-ui.js';
import { toolCallsOf } from '../data/message.js';

/* seconds before each retry of a cut local stream; the last one repeats */
const LOCAL_CUT_BACKOFF = [2, 5, 10, 30];

/* retries of a cut stream that carried tools before it is failed (parser EOF) */
const MAX_TOOL_EOF_RETRIES = 2;

/* one request round with failover; a switch of the session's model by failover is noted for the pin (lib/failover/pin.js) */
export async function chatRound(client, messages, opts, abortRef, chatOptions = {}) {
  const startModel = opts.model;
  try {
    return await chatRoundFailover(client, messages, opts, abortRef, chatOptions);
  } finally {
    noteDisplaced(opts, startModel, opts.model);
  }
}

async function chatRoundFailover(client, messages, opts, abortRef, chatOptions = {}) {
  /* tier2_small on a local Ollama model: no thinking (a user /think setting still wins) */
  if(!client.baseUrl && client.host !== undefined && (opts.think ?? 'auto') === 'auto') chatOptions = { ...tierOptions(resolvePromptTier(client.model, opts)), ...chatOptions };
  /* an explicit setting (on/off/low/medium/high) goes to every provider; detect and auto keep the default */
  if(opts.think !== undefined && opts.think !== 'detect' && opts.think !== 'auto') chatOptions = { ...chatOptions, think: opts.think === 'on' || opts.think === 'true' ? true : opts.think === 'off' || opts.think === 'false' ? false : opts.think };
  const { autoSkipHook, availability, failoverHook, providerHook, siblingHook, standbyHook, stopRequested, tui } = runtime;
  const tried = new Set([client.model]);
  const attempts = []; /* [route, reason] of every route that failed this round */
  let skips = 0;
  let backoffs = 0;
  let pass = 0;
  let dropRetried = false;
  let thinkRetried = false;
  let localCuts = 0;
  let toolEofs = 0;
  let dropped = null; /* said before the next try: it starts over, the printed partial does not count */
  let carried = ""; /* the answer text already shown by failed attempts of this round */
  let lastFailAt = 0;

  for(;;) {
    checkStop();

    /* a retry comes at least MIN_RETRY_MS after the failure: an instant refusal is not asked again back to back */
    const gap = cooldownLeft(lastFailAt);
    if(gap > 0 && !(await waitUntil(Date.now() + gap, abortRef))) throw Object.assign(new Error("interrupted"), { stopped: true });

    /* a route that is cooling down is not asked again: go straight to the next one */
    if(failoverAllowed(opts) && providerHook && providerHook.keys(client).some(k => providerHook.pf.cooling(k))) {
      const to = await providerHook.next(new Set(providerHook.keys(client)));
      if(to) {
        providerHook.announce(providerHook.label(client), providerHook.pf.cooling(providerHook.keys(client).find(k => providerHook.pf.cooling(k)))?.reason ?? "unviable", to, opts);
        client = to.client;
      }
    }

    runtime.usageAttempt = pass++; /* 0 = the first try of the round, n = the n-th retry (a skip, a wait, a standby or failover switch) */
    if(dropped && !opts.quiet) console.log(note(dropped, "warn"));
    dropped = null;

    try {
      const result = await chatRoundOnce(client, messages, opts, abortRef, carried ? { ...chatOptions, continuation: carried } : chatOptions);
      return carried ? { ...result, content: carried + (result.content ?? "") } : result;
    } catch(e) {
      if(stopRequested || isInterrupt(e)) throw e; /* no failover, no wait, no retry: the user stopped it */
      lastFailAt = Date.now();
      if(e?.partial && !e.status) carried += e.partial; /* kept: the next attempt continues after it (a server error frame is not a cut reply) */
      dropped = discardNote(e);

      /* a 400 that names the thinking field: asked once more without it (think 'auto' sends none), then the usual failover */
      if(!thinkRetried && chatOptions.think !== undefined && chatOptions.think !== 'auto' && (e.status === 400 || /\b400\b/.test(String(e.message))) && /thinkingLevel|thinkingConfig|reasoning_effort|reasoning|think/i.test(`${e.message ?? ""}\n${e.body ?? ""}`)) {
        thinkRetried = true;
        chatOptions = { ...chatOptions, think: 'auto' };
        if(!opts.quiet) console.log(note(`${client.model}: thinking setting refused, asking again without it`, "skip"));
        continue;
      }

      /* local Ollama: a cut or stalled stream is retried on the same server until the user stops it, never failed over */
      if(!client.baseUrl && client.host !== undefined && /connection closed before the response finished|stream stalled/i.test(String(e.message ?? e))) {
        /* a stream cut with no partial text (native or emulated tools) is a deterministic parser EOF (qwen3.5): retry without thinking, then give up */
        if(!e.partial && /connection closed/i.test(String(e.message ?? e))) {
          if(++toolEofs > MAX_TOOL_EOF_RETRIES) throw e;
          chatOptions = { ...chatOptions, think: false, presencePenalty: 0 };
        }
        const secs = LOCAL_CUT_BACKOFF[Math.min(localCuts++, LOCAL_CUT_BACKOFF.length - 1)];
        if(!opts.quiet) console.log(note(`${client.model}: ${e.message}, asking again in ${secs}s${carried ? " (continuing the reply)" : ""}`, "skip"));
        if(!(await backoff(secs, abortRef))) throw Object.assign(new Error("interrupted"), { stopped: true });
        continue;
      }

      /* the connection was cut in the middle of the reply (lib/lws/protocols.js "dropped after N ms"): the same route is
         asked once more, continuing after the partial reply (D9); not past the token budget, a second cut falls through to the failover */
      if(shouldAskAgain(e, { asked: dropRetried, spent: spentTokens(), budget: opts.tokenBudget })) {
        dropRetried = true;
        if(!opts.quiet) console.log(note(`${client.model}: ${e.message}, asking once more${carried ? " (continuing the reply)" : ""}`, "skip"));
        continue;
      }
      if(ui.verbose && e.headers && !opts.quiet) console.log(dim(`${e.message}\nheaders: ${JSON.stringify(e.headers, null, 2)}\nbody: ${e.body ?? ""}`));

      /* nothing can serve the request on this route: skip the spent model(s), switch to the next ready one, retry */
      const text = `${e.message ?? ""}\n${e.detail ?? ""}\n${e.body ?? ""}`;
      const fail = classify(e);
      if(fail?.kind === "limit" || fail?.kind === "upstream" || fail?.kind === "network") {
        recordLocalFailure(client.model, e);
      }

      /* a rate-limited model whose limit ends soon: wait on it, reusing the prefix cache, instead of switching models and
         re-sending everything. A model the user pinned (not auto) with every key at its limit is waited for up to
         opts.maxWaitMs (a day limit ends at 00:00 UTC): the work stays on one model; Esc cancels the wait */
      if(fail?.kind === "limit" && !opts.quiet) {
        const now = Date.now();
        const entry = availability?.byModel.get(client.model);
        let back = null;
        try {
          back = JSON.parse(e.body ?? "{}")?.error?.retryAtMs ?? null; /* the gateway: "N keys are paused ... first back in ..." */
        } catch(err) {}
        const until = back ?? entry?.until ?? null;
        const pinned = !/^auto(:|$)/.test(client.model);
        const limit = opts.waitOnLimit && pinned ? opts.maxWaitMs : 120000;

        /* a day-long limit on a pinned model: a sibling of the same family on the same provider takes the turn before any wait */
        if(failoverAllowed(opts) && pinned && opts.siblingFallback !== false && until != null && until - now > 120000 && siblingHook && client === siblingHook.client()) {
          const sib = siblingHook.pick(client.model, tried);
          if(sib) {
            const from = client.model;
            tried.add(sib.id);
            console.log(
              note(`${from} is at its limit on every key: continuing on its sibling ${sib.id} (same provider ${sib.platform}${sib.left != null ? `, ${sib.left} requests left today` : ""})`, "skip"),
            );
            emit("failover", `${from} at its limit on every key: sibling ${sib.id} on ${sib.platform} takes the turn`, "warn");
            siblingHook.switchTo(sib.id);
            continue;
          }
        }

        if(until != null && until - now > 0 && until - now <= limit) {
          const waitMs = until - now;
          const when = new Date(until).toTimeString().slice(0, 5);
          const left =
            waitMs >= 3600e3 ? `${Math.floor(waitMs / 3600e3)}h ${Math.round((waitMs % 3600e3) / 60e3)}min` : waitMs >= 90e3 ? `${Math.round(waitMs / 60e3)}min` : `${Math.round(waitMs / 1000)}s`;
          console.log(note(`${client.model} is at its limit on every key, back at ${when} (${left}) - waiting on the same model, Esc cancels (/model switches)`, "skip"));
          if(waitMs > 120000) emit("quota", `${client.model}: every key at its limit, waiting until ${when} (${left}) instead of switching models`, "warn");
          if(await waitUntil(until, abortRef)) continue;
          if(waitMs > 120000) throw Object.assign(new Error("interrupted"), { stopped: true }); /* Esc ends the turn, it does not switch the model */
        }
      }

      if(
        failoverAllowed(opts) &&
        autoSkipHook &&
        skips < AUTO_SKIPS &&
        !opts.quiet &&
        client === autoSkipHook.client() &&
        (isExhaustedError(text) || isUpstreamFailure(text) || isGone(e) || e.code === "timeout" || fail?.kind === "limit")
      ) {
        const from = client.model;
        skips++;
        if((await autoSkipHook.skip(text, e)) && client.model !== from) continue;
      }

      /* a gateway model that fails with a limit or an outage: the warm standby takes the turn */
      if(failoverAllowed(opts) && !failoverHook && standbyHook && standbyReady() && isTransient(e) && !tried.has(standby.id) && mayFailover(opts, standby.id) && client === standbyHook.client()) {
        const to = standby.id;
        tried.add(to);
        if(!opts.quiet)
          console.log(
            waveNote(
              `${client.model} failed (${String(e.detail ?? e.message)
                .split("\n")[0]
                .slice(0, 80)}), the standby ${to} takes over`,
            ),
          );
        emit("failover", `${client.model} failed, the standby ${to} takes the turn`, "warn");
        standbyHook.switchTo(to);
        continue;
      }
      /* a pinned site fails over here; auto is routed by the bridge, and when that ran out nothing is left to pick */
      if(failoverAllowed(opts) && failoverHook && Failover.applies(e) && !/^auto(:|$)/.test(client.model) && !isExhaustedError(text)) {
        const to = await failoverHook.failover.next(tried, id => mayFailover(opts, id));

        if(to) {
          /* the refusal came back before any reply text, so nothing was
             printed for this attempt: switch and ask the same question again */
          if(!opts.quiet) console.log(note(failoverNote(e, client.model, to), "skip"));
          tried.add(to);
          /* the next site starts from nothing: send it a compacted conversation, not all of it */
          if(failoverHook.handoff && !opts.noHandoff) await failoverHook.handoff(messages, opts);
          failoverHook.onSwitch(to);
          continue;
        }
      }

      /* the endpoint refuses (bad key), is out of quota or down: the next provider, finally the local model */
      const next = failoverAllowed(opts) ? await providerFallback(e, client, tried, attempts, opts) : null;
      if(next) {
        client = next;
        continue;
      }

      /* everything failed: a limit or an outage is waited out, a few times, before the error is surfaced */
      if(providerHook && fail && ["limit", "upstream", "network"].includes(fail.kind) && !opts.quiet && backoffs < BACKOFF_SECS.length) {
        const secs = backoffSecs(attempts, BACKOFF_SECS[backoffs++]);
        const lines = attempts.length ? attempts.map(([r, why]) => routeFailure(r, why)) : [fail.reason];
        const earliest = earliestReset(attempts);
        if(earliest) lines.push(`\x1b[2m${earliest}\x1b[0m`);
        const title = `every route failed · waiting ${secs}s · retry ${backoffs}/${BACKOFF_SECS.length}`;
        if(tui?.active) console.log(panel(title, lines.join("\n"), tui.width, { type: "warn" }));
        else console.log(card("⤼", `every route failed: waiting ${secs}s, retry ${backoffs}/${BACKOFF_SECS.length}`, lines, ARROWS));
        if(await backoff(secs, abortRef)) {
          providerHook.pf.release(["limit", "upstream", "network"]);
          tried.clear();
          tried.add(client.model);
          attempts.length = 0;
          skips = 0;
          continue;
        }
      }

      /* one line naming each route and why */
      if(attempts.length > 1) throw Object.assign(new Error(`every route failed: ${attempts.map(([r, why]) => `${r} ${why}`).join(", ")}`), { status: e.status, cause: e });
      throw e;
    }
  }
}

export async function chatRoundOnce(client, messages, opts, abortRef, chatOptions = {}) {
  const { control, tui } = runtime;
  //console.log('chatRound');
  const t0 = Date.now();
  const stopSpinner = piped || opts.quiet ? () => {} : startSpinner();
  /* closing line of a round: time, and with a gateway's metadata where it went and the tokens;
     a reply shown in it is kept for /view, which prints nothing */
  const cogitated = (result, reply = '') => {
    if(opts.quiet) return;
    if(!piped && reply.trim()) keepPanel(`reply ${client.model}`, reply.trim());
    console.log(paintText(`${doneQuip((Date.now() - t0) / 1000)}${result?.meta ? ` - ${routeLine(result.meta, routePainter(result.meta))}` : ""}`, { fg: GREY }) + "\n");
  };

  abortRef.current = () => client.abort();

  /* in the TUI the verbose panels are always written, tagged: the verbose view shows the ones of the past, too */
  const panes = !!tui?.active && !opts.quiet;
  const verbose = ui.verbose && !opts.quiet;

  control?.activity("request", { model: client.model, messages: messages.length });

  /* TUI verbose: what goes out, the messages new since the last request */
  const from = shownMessages.get(messages) ?? 0;
  shownMessages.set(messages, messages.length);

  if(panes) {
    /* a round of tool calls is titled by them, the stats of a plain request are in the title otherwise */
    const called = [...new Set(messages.slice(from).flatMap(m => toolCallsOf(m).map(tc => tc.name)))];
    showPanel(
      called.length
        ? `→ ${client.model} · tool call ${called.map(n => `\`${n}\``).join(", ")}`
        : `→ ${client.model} · ${messages.length} messages, ${fmtNum(totalChars(messages))} chars, ${chatOptions.tools?.length ?? 0} tools${from ? `, ${messages.length - from} new` : ""}`,
      messagesText(messages.slice(from)) || "(nothing new)",
      { type: "request", kind: 1, mirror: false },
    );
  } else if(verbose)
    console.log(
      dim(
        `-> ${client.model}: ${messages.length} messages, ${fmtNum(totalChars(messages))} chars, ${chatOptions.tools?.length ?? 0} tools${opts.stream ? ", streamed" : ""}${chatOptions.toolChoice ? `, tool_choice ${chatOptions.toolChoice}` : ""}`,
      ),
    );

  /* verbose: reasoning text as it streams, dim, before the reply */
  let thinking = false;
  let reasoning = "";

  /* TUI: the reasoning as one panel, before the reply (kind 0: not verbose only); it grows while the model thinks */
  let liveReasoning = null;
  const showReasoning = () => {
    if(reasoning) {
      const body = colorReasoning(reasoning.trim());
      if(liveReasoning) liveReasoning.update("◌ reasoning", body);
      else showPanel("◌ reasoning", body, { type: "thinking" });
    }
    reasoning = "";
    liveReasoning = null;
  };

  let reasonAt = 0;
  if(panes && opts.stream)
    chatOptions = {
      ...chatOptions,
      onReasoning: text => {
        reasoning += text;
        control?.activity("reasoning", { text });
        /* the panel shows the tail: colouring all of it on every chunk made a long reasoning block the loop (350 KB: 400 ms
           per chunk); the whole text is coloured once when the reply starts (showReasoning) */
        const fresh = !liveReasoning;
        if(fresh) liveReasoning = livePanel("◌ reasoning", colorReasoning(lastLines(reasoning).trim()), { type: "thinking", tail: true });
        /* full: what a folded panel counts, the shown text is only the tail */
        if(fresh || Date.now() - reasonAt >= 100) liveReasoning.update("◌ reasoning", colorReasoning(lastLines(reasoning).trim()), { full: reasoning });
        reasonAt = Date.now();
      },
    };
  else if(!piped && opts.stream)
    chatOptions = {
      ...chatOptions,
      onReasoning: text => {
        control?.activity("reasoning", { text });
        if(!thinking) {
          if(!tui?.active) stopSpinner();
          stdout.puts(dim("\nthinking: "));
          thinking = true;
        }

        stdout.puts(dim(text));
        stdout.flush();
      },
    };

  /* verbose: what came back, with every gateway header; the panel is there from the start and shows the progress until the answer is complete */
  let liveResponse = panes ? livePanel("← waiting for the first token", dim("request sent"), { type: "request", kind: 1 }) : null;
  let responseAt = 0;
  const progress = (chars, chunks) => {
    if(!liveResponse || Date.now() - responseAt < 150) return;
    responseAt = Date.now();
    liveResponse.update(`← streaming · ${fmtMs(Date.now() - t0)}`, dim(`${fmtNum(chars)} chars in ${chunks} chunks${reasoning ? `, ${fmtNum(reasoning.length)} chars of reasoning` : ""}`));
  };
  const response = result => {
    const m = result?.meta;
    if(!m) return;
    if(panes) {
      const title = `← ${m.status ?? "-"} ${routeName(m)}${m.provider ? ` via ${m.provider}` : ""} · ${fmtMs(m.ms)}`;
      const body = colorMeta(formatMeta({ ...m, reasoning: result.reasoning }));
      if(liveResponse) liveResponse.update(title, body);
      else showPanel(title, body, { type: "request", kind: 1 });
      liveResponse = null;
      return;
    }
    if(verbose)
      console.log(
        dim(
          [
            `<- ${m.status ?? "-"} ${routeName(m)}${m.provider ? ` (${m.provider})` : ""} ${fmtMs(m.ms)}, finish ${m.finish ?? "-"}${m.usage ? `, ${m.usage.prompt}+${m.usage.completion} tok` : ""}`,
            ...Object.entries(m.headers ?? {}).map(([k, v]) => `   ${k}: ${v}`),
          ].join("\n"),
        ),
      );
  };

  // `finally` (not just the explicit stopSpinner() calls below, which only
  // cover the success path) - client.chat()/chatStream() throwing (a
  // timeout, a dropped connection, ...) must never leave the spinner's
  // timer running; stopSpinner() is idempotent, so this is a harmless
  // no-op on top of an already-stopped spinner.
  /* a request that shows no token (nor reasoning) within firstTokenSecs is cancelled: a stuck route fails over like an error */
  /* explicit option wins (<= 0 = off); a local Ollama loads and prefills slowly: 300s, 600s with a big window; remote 90s */
  const localHost = !client.baseUrl && client.host !== undefined;
  const waitSecs = opts.firstTokenSecs ?? (localHost ? 900 : 90);
  const endpoint = localHost ? `${client.host}:${client.port ?? 11434}` : String(client.baseUrl ?? "").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  let stalled = false;
  let partial = () => "";
  let watchdog = null;
  const disarm = () => {
    if(watchdog !== null) clearTimeout(watchdog);
    watchdog = null;
  };

  if(opts.stream && waitSecs > 0) {
    watchdog = setTimeout(() => {
      stalled = true;
      client.abort(`no first token in ${waitSecs}s`);
    }, waitSecs * 1000);

    const onReasoning = chatOptions.onReasoning;
    chatOptions = {
      ...chatOptions,
      onReasoning: text => {
        disarm();
        onReasoning?.(text);
      },
    };
  }

  try {
    if(opts.stream) {
      let first = true;
      const trim = replyTrimmer(!!chatOptions.continuation);
      /* a call written as XML text is not printed: it runs (or is refused with a note) as a tool line */
      const hide = callHider();
      let answered = "";
      let printed = ""; /* the reply as shown */
      let chars = 0;
      let chunks = 0;
      const md = piped ? null : new MarkdownStream(tui?.width, { reflow: !!tui?.active });
      /* around the reply in the log, so a click on it opens it */
      const [open, close] = tui?.active ? tui.clickMarks(messageClick('assistant', () => answered)) : ['', ''];

      const sent = withContinuation(messages, chatOptions.continuation);
      partial = () => answered;
      const result = await client.chatStream(sent, chatOptions, token => {
        opts.onRawToken?.(token);
        disarm();
        answered += token;
        chars += token.length;
        progress(chars, ++chunks);
        control?.activity("answer", { text: token });
        const visible = hide.push(token);
        /* blank tokens before the text (a model that opens with "\n" and then calls a tool) draw nothing: no lone reply mark */
        if(first && !visible.trim()) return;
        if(first) {
          if(panes) showReasoning();
          if(!tui?.active) stopSpinner(); // in the TUI it runs on in its own row until the round is done
          if(thinking) stdout.puts("\n");
          /* a continuation goes on right after the text already shown: no new reply mark */
          stdout.puts(open);
          if(!chatOptions.continuation) stdout.puts(`\n${piped ? `${opts.label ?? opts.provider}> ` : replyMark()}`);
          first = false;
        }

        /* the reply starts on the mark's line and ends at its last word */
        const shown = trim(visible);
        if(!shown) return;
        printed += shown;
        stdout.puts(md ? md.push(shown) : shown);
        stdout.flush();
      }).catch(e => {
        /* the held table rows belong to the partial answer */
        if(md && !first) stdout.puts(md.end() + close);
        throw e;
      });

      const held = !first ? trim(hide.flush()) : "";
      printed += held;
      if(held) stdout.puts(md ? md.push(held) : held);
      if(md && !first) stdout.puts(md.end());

      if(first) stopSpinner(); // no text token ever arrived to stop it (empty or tool-only reply)
      if(panes) showReasoning();

      if(!first) {
        stdout.puts(close + "\n\n");
        stdout.flush();
      }

      response(result);
      cogitated(result, printed);
      recordLatency(client.model, Date.now() - t0);
      if(!opts.quiet && emptyReplyNote(result)) console.log(note(emptyReplyNote(result), "warn"));
      return result;
    }

    const result = await client.chat(messages, chatOptions);
    stopSpinner();
    if(result.reasoning) control?.activity("reasoning", { text: result.reasoning });
    if(result.content) control?.activity("answer", { text: result.content });
    if(panes) {
      reasoning = result.reasoning ?? "";
      showReasoning();
    } else if(!piped && result.reasoning) console.log(dim(`\nthinking: ${result.reasoning}`));
    if(result.content?.trim() && !opts.quiet)
      console.log((tui?.active ? tui.clickText : String).call(tui, `\n${piped ? `${opts.label ?? opts.provider}> ` : replyMark()}${piped ? result.content : renderReply(result.content.trim(), tui?.width, { reflow: !!tui?.active })}\n`, messageClick('assistant', result.content)));
    response(result);
    cogitated(result, result.content ?? "");
    recordLatency(client.model, Date.now() - t0);
    if(!opts.quiet && emptyReplyNote(result)) console.log(note(emptyReplyNote(result), "warn"));
    return result;
  } catch(e) {
    liveResponse?.update(`← failed · ${fmtMs(Date.now() - t0)}`, `\x1b[31m${String(e.detail ?? e.message ?? e).split("\n")[0]}\x1b[0m`, { border: ERROR });
    liveResponse = null;
    if(stalled) throw Object.assign(new Error(`no response after ${waitSecs}s (no first token) from ${client.model}${endpoint ? ` @ ${endpoint}` : ""}`), { code: "timeout" });
    if(partial() && e && typeof e === "object" && !e.partial) e.partial = partial(); /* the answer text shown before the failure, see chatRound; a client-set partial wins */
    throw e;
  } finally {
    liveResponse?.update(`← ${fmtMs(Date.now() - t0)} · no metadata`, dim("the endpoint reported none"));
    liveResponse = null;
    disarm();
    abortRef.current = null;
    stopSpinner();
  }
}
