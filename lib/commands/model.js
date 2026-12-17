import { ttyGetWinSize } from 'os';
import { ollamaModels } from '../clients/ollama-client.js';
import { skipNote } from '../failover/failover.js';
import { isModelGlob } from '../match.js';
import { fitTable } from '../session/usage-stats.js';
import { deepBudget } from '../gateway/probe-context.js';
import { costText, Exploration, probeCells } from '../gateway/exploration.js';
import { modelInfo } from '../gateway/key-models.js';
import { emit } from '../events.js';
import { Ratings, rateOf, ratingCell, sortByRating } from '../gateway/rating.js';
import { saveSessionState } from '../session/session-cache.js';
import { loadAvailability, kindsText, backText, untilText } from '../gateway/availability.js';
import { modelStatusTable } from '../gateway/model-status.js';
import { formatModelWhenDoesItComeBack } from '../gateway/command-views.js';
import { fgHex } from '../tui/rawcolor.js';
import { note, card, waveNote } from '../look.js';
import { piped, dim, red } from '../ansi.js';
import { ACCENT, ARROWS, SPENT } from '../palette.js';
import { isExhaustedError, isUpstreamFailure } from '../failover/gateway-errors.js';
import { runtime } from '../session/runtime.js';

/* pattern-cycling state of /model: the glob, its matches, the one
   selected, so repeating `/model qwen*` steps through every match */
let modelCycle = null;

export async function cmdModel(prompt, client) {
  const { SKIP_COOLDOWN_MS, agent, backgroundReport, bold, cacheKey, cleanupSkips, control, deepFor, diagnoseModel, endpoint, exhaustedPlatforms, exploreEvent, exploreOrder, gateway, gatewayRef, getFilteredModels, hopText, inKeyScope, inKeysOnly, keyScope, keyScopeCommand, likelyModels, makeExploreClient, modelName, modelScope, modelsForGlob, opts, panelInner, refreshExplored, rememberModel, repl, servedVia, showModelList, skipError, skipModel, skipModels, skipRetryMs, skippedModels, standby, standbyHook, standbyReady, strengthColor, thinkNote, tierOf, tui, unskipModels, updateCtxWindow } = runtime;
  let arg = prompt.replace(/^(\/model|-m)\s*/, "").trim();

  if(arg === "when" || arg === "when-does-it-come-back" || arg.startsWith("when ")) {
    const filter = arg.startsWith("when ") ? arg.slice(5).trim() : "";
    return void console.log(formatModelWhenDoesItComeBack(runtime.availability, filter));
  }

  if(!arg) return void console.log(`${opts.provider}/${opts.model} @ ${endpoint}`);

  /* openai: whatever the endpoint lists, if it lists at all (a
     chat-bridge does, with availability; plain servers may not) */
  const remote = opts.provider === "openai" ? await client.listModels().catch(() => null) : null;
  const known = opts.provider === "ollama" ? ollamaModels() : remote ? remote.map(m => m.name) : null;

  runtime.unavailableModels = new Set((remote ?? []).filter(m => m.available === false).map(m => m.name));
  if(remote && !gatewayRef?.enabled) runtime.modelNamesCache = remote.filter(m => m.available !== false).map(m => m.name);

  if(arg === "list" || arg === "list all") {
    if(remote) return void (await showModelList(remote, null, opts.provider, arg === "list all"));
    if(known) return void (await showModelList(null, known, opts.provider, arg === "list all"));
    return void console.log(note("model list is only available for --provider ollama and openai endpoints that serve /models"));
  }

  if(arg === "key" || arg.startsWith("key:")) return void (await keyScopeCommand(arg));

  /* /model scope [off]: show or lift the list set by /model a,b,c */
  if(arg === "scope" || arg === "scope off") {
    if(arg === "scope off") {
      modelScope.names = [];
      modelScope.set = null;
      emit("failover", "the model list restriction is lifted");
      tui?.drawStatus();
      return void console.log(note("the model list restriction is lifted: /model next and the failover pick from every model again"));
    }
    return void console.log(
      modelScope.set
        ? card(
            "📋",
            `model list: ${modelScope.names.length} models`,
            [...modelScope.names.map(n => `${fgHex(strengthColor(tierOf(n)), n)} ${ratingCell(rateOf(n))}`), dim("/model scope off lifts it")],
            ACCENT,
          )
        : note("no model list is set: /model a,b,c restricts /model next, /model skip and the failover to those models"),
    );
  }

  /* /model sweep: /model a,b,c with the usable models of the last /model explore sweep */
  if(arg === "sweep") {
    if(!runtime.lastSweep.length) return void console.log(note("no sweep has found usable models yet: /model explore PATTERN sweeps some"));
    if(runtime.lastSweep.length === 1) arg = runtime.lastSweep[0];
    else {
      arg = runtime.lastSweep.join(",");
      console.log(dim(`/model ${arg}`));
    }
  }

  /* /model a,b,c: the first becomes the model, /model next, /model skip, the standby and the failover pick from these only */
  if(/^[^\s,:*]+(,[^\s,:*]+)+$/.test(arg)) {
    const names = [...new Set(arg.split(","))];
    const av = await loadAvailability(gatewayRef).catch(() => null);
    const unknown = names.filter(n => (av ? !av.byModel.has(n) : known ? !known.includes(n) : false));
    if(unknown.length) return void console.log(red(`error: not a model of the endpoint: ${unknown.join(", ")} (/model list)`));
    modelScope.names = names;
    modelScope.set = new Set(names);
    emit("failover", `the model choice is restricted to ${names.length} models: ${names.join(", ")}`);
    console.log(
      card(
        "📋",
        `model list: ${bold(String(names.length))} models`,
        [...names.map(n => `${fgHex(strengthColor(tierOf(n)), n)} ${ratingCell(rateOf(n))}`), dim("/model next, /model skip and the failover pick from these; /model scope off lifts it")],
        ACCENT,
      ),
    );
    tui?.drawStatus();
    arg = names.includes(opts.model) ? opts.model : sortByRating(names)[0];
    if(arg === opts.model) return;
  }

  /* /model explore PATTERN.. : a sweep of the READY models that match (a glob with *, else a part of the name), probed again
     through both tiers whatever is cached, ratings updated, then the ranking */
  if(arg === "explore" || arg.startsWith("explore ")) {
    const rawWords = arg.slice(7).trim().split(/\s+/).filter(Boolean);
    /* options: --tier0 (no context probe), --workers N (models asked at once) */
    const tier0 = rawWords.includes("--tier0");
    const wi = rawWords.indexOf("--workers");
    const workers = wi >= 0 ? Math.max(1, Math.min(8, parseInt(rawWords[wi + 1], 10) || 2)) : 2;
    const words = rawWords.filter((w, i) => w !== "--tier0" && w !== "--workers" && !(wi >= 0 && i === wi + 1));
    const exact = new Set(runtime.availability?.byModel.keys() ?? []);
    /* a word that is exactly a model id (from the /model health selection) matches that model only */
    const pats = words.map(p =>
      exact.has(p)
        ? new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")}$`)
        : new RegExp(p.includes("*") ? `^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$` : p.replace(/[.+?^${}()|[\]\\*]/g, "\\$&"), "i"),
    );
    if(!pats.length)
      return void console.log(
        note(
          "usage: /model explore [--tier0] [--workers N] PATTERN [PATTERN..] - e.g. /model explore nemotron* (a glob with *, else a part of the name); probes the READY models that match again, updates their ratings",
        ),
      );
    const av = await loadAvailability(gatewayRef);
    if(!av) return void console.log("No dashboard session. Cannot explore.");
    runtime.exploration ??= new Exploration(gatewayRef.origin);
    runtime.ratings ??= new Ratings(gatewayRef.origin);

    const hits = [...av.byModel].filter(([id]) => id !== "auto" && id !== "fusion" && !id.startsWith("auto:") && inKeysOnly(id) && pats.some(r => r.test(id)));
    const ready = hits.filter(([, e]) => !e.blocked && !e.permanent && e.until == null && e.status !== "needsKey").map(([id]) => id);
    const skipped = hits.length - ready.length;
    if(!hits.length) return void console.log(note(`no model matches ${arg.slice(7).trim()}`));
    if(!ready.length)
      return void console.log(note(`${hits.length} models match, none is ready now (limited or without a key): /gateway limited ${arg.slice(7).trim().split(/\s+/)[0].replace(/\*/g, "")}`));

    await refreshExplored(av);
    const tools = {};
    for(const m of gateway?.modelsCached() ?? []) if(typeof m.capabilities?.tools === "boolean") tools[m.id] = m.capabilities.tools;
    const all = new Set(ready);
    const deep = id => (!tier0 && all.has(id) ? deepBudget(modelInfo(id, gatewayRef).ctx) : 0);
    console.log(
      card(
        "🧹",
        `sweep: ${bold(String(ready.length))} model${ready.length === 1 ? "" : "s"} matching ${arg.slice(7).trim()}`,
        [
          ...ready.slice(0, 12).map(id => `${fgHex(strengthColor(tierOf(id)), id)} ${ratingCell(rateOf(id))}`),
          ...(ready.length > 12 ? [dim(`… ${ready.length - 12} more`)] : []),
          ...(skipped ? [`${fgHex(SPENT, `${skipped} skipped`)} ${dim("limited or without a key")}`] : []),
          dim("both tiers, ratings updated, 2 at a time"),
        ],
        ACCENT,
      ),
    );
    emit("explore", `sweep of ${ready.length} models matching ${arg.slice(7).trim()}`);

    runtime.exploration.run(ready, makeExploreClient, {
      ...exploreOrder(),
      concurrency: workers,
      tools,
      deep,
      force: true,
      diagnose: diagnoseModel,
      onEvent: exploreEvent,
      onResult: explored,
      onDone: ({ explored: n, usable }) => {
        runtime.exploreLanes = [];
        tui?.drawStatus();
        emit("explore", `sweep finished: ${usable} of ${n} models usable${costText(runtime.exploration.cost()) ? ` (${costText(runtime.exploration.cost())})` : ""}`, usable ? "good" : "warn");
        const rows = sortByRating(ready);
        const table = fitTable(
          panelInner(),
          () => [
            ["rate", "model", "probe", "says"].map(h => `\x1b[1m${h}\x1b[0m`),
            ...rows.map(id => {
              const [pr, says] = probeCells(runtime.exploration, id);
              return [ratingCell(rateOf(id)), `\x1b[1m${fgHex(strengthColor(tierOf(id)), id)}\x1b[0m`, pr, says];
            }),
          ],
          [1, 3],
          [3],
        );
        backgroundReport(
          "/model explore",
          async () =>
            `${note(`sweep finished: ${usable} of ${n} usable, best rated first - /model next chooses among them`)}\n${table}${(() => {
                  /* the usable ones: tier 0 passed, tier 1 (when run) passed too, best rated first */
                  const good = rows.filter(id => {
                    const e = runtime.exploration.get(id);
                    return e?.ok && (!e.deep || e.deep.ok);
                  });
                  runtime.lastSweep = good;
                  return good.length
                    ? `\n${card("🧭", `use them: ${good.length} usable model${good.length === 1 ? "" : "s"}`, [...good.map(id => `${fgHex(strengthColor(tierOf(id)), id)} ${ratingCell(rateOf(id))}`), `${dim("type")} ${fgHex(ARROWS, "/model sweep")} ${dim("to restrict /model next, /model skip and the failover to them; /model scope off lifts it")}`], ARROWS)}`
                    : "";
                })()}`,
        );
      },
    });
    return;
  }

  if(arg === "health") {
    const av = await loadAvailability(gatewayRef);
    if(!av) {
      console.log("No dashboard session. Cannot load health.");
      return;
    }
    /* async exploration: every READY model is explored in the background (what is it, does it obey a system prompt, does it call tools), the results cached */
    runtime.exploration ??= new Exploration(gatewayRef.origin);
    runtime.ratings ??= new Ratings(gatewayRef.origin);
    const ready = [...av.byModel]
      .filter(([id, e]) => !e.blocked && !e.permanent && e.until == null && e.status !== "needsKey" && id !== "auto" && id !== "fusion" && !id.startsWith("auto:") && inKeyScope(id))
      .map(([id]) => id);
    await refreshExplored(av);
    const tools = {};
    for(const m of gateway?.modelsCached() ?? []) if(typeof m.capabilities?.tools === "boolean") tools[m.id] = m.capabilities.tools;
    const queued = runtime.exploration.run(ready, makeExploreClient, {
      ...exploreOrder(),
      tools,
      deep: deepFor(ready),
      diagnose: diagnoseModel,
      onEvent: exploreEvent,
      onResult: explored,
      onDone: ({ explored: n, usable }) => {
        runtime.exploreLanes = [];
        emit("explore", `exploration finished: ${usable} of ${n} models usable`, usable ? "good" : "warn");
        tui?.drawStatus();
        console.log(note(`async exploration: ${usable} of ${n} models usable (/model health shows them)`));
      },
    });
    if(queued) emit("explore", `${queued} ready models are explored in the background`);
    if(queued) console.log(dim(`probe: ${queued} ready models are being explored in the background, /model health again shows the results`));
    if(costText(runtime.exploration.cost())) console.log(dim(costText(runtime.exploration.cost())));
    const { rows, header } = modelStatusTable(av, runtime.exploration, modelInfo, rateOf);
    const width = repl.tui ? repl.tui.cols : (ttyGetWinSize(1)?.[0] ?? 100);
    /* fits the terminal: Model never truncates; Says/Probe give up width first;
       on a narrow terminal Tokens/month, Context and Probe drop out before Model */
    const hasProbe = header.length > 8;
    /* flex: the columns cut with an ellipsis when the table is too wide, the widest first: Says(9), the long
       text, and Quota / Reset(5), whose rare long entries are dates; without probe also Providers(7).
       Model, Status, Providers and Probe keep their width; what still does not fit is dropped (below). */
    const flex = hasProbe ? [9, 5] : [5, 7];
    /* drop: columns removed entirely when width is insufficient (lower priority first).
       Tokens/month(4), Context(3) drop before Probe(8) and Says(9).
       Model(0) is never dropped. */
    const drop = hasProbe ? [4, 3, 9, 8] : [4, 3];
    /* in the TUI the rows can be marked (a cursor and a box take 5 cells in front) */
    /* the header cells show the focused column (inverse) and the filters (amber) of the full-screen list */
    const headCell = (h, i, focus, filters) => {
      const f = filters?.get(i);
      const text = `${h}${f ? `⌕${f}` : ""}`;
      return focus === i ? `\x1b[7m ${text}▏\x1b[0m` : f ? `\x1b[1;33m${text}\x1b[0m` : `\x1b[1m${h}\x1b[0m`;
    };
    const build = ({ rows: vis = rows.map((_, i) => i), focus = null, filters = null } = {}) =>
      fitTable(
        repl.tui ? width - 7 : width - 2,
        () => [header.map((h, i) => headCell(h, i, focus, filters)), ...vis.map(r => [rows[r][0].length > 36 ? `${rows[r][0].slice(0, 35)}…` : rows[r][0], ...rows[r].slice(1)])],
        flex,
        drop,
      );
    const table = rows.length ? build() : "(no models with health data)";
    if(repl.tui) {
      repl.openPager(
        "model health",
        table,
        rows.length
          ? {
              select: {
                ids: rows.map(r => r[0]),
                columns: header,
                cell: (r, c) => String(rows[r][c] ?? "").replace(/\x1b\[[0-9;]*m/g, ""),
                build,
                actions: { "\r": ["use", "use as model list"], e: ["explore", "explore"] },
                onAction: (name, ids) => repl.restoreQueue([name === "explore" ? `/model explore ${ids.join(" ")}` : `/model ${ids.join(",")}`]),
              },
            }
          : {},
      );
    } else {
      console.log(table);
    }
    return;
  }

  /* /model skip [pattern] and /model unskip [pattern]: skip the active or
     last-routed model (no args) or every model matching a pattern, with a
     10m cooldown, and move on to the next non-skipped one. */
  /* /model next: choose among the models that are more or less sure to work, without skipping the current one */
  if(arg === "next") {
    if(gateway?.hasLimits && (!runtime.availability || Date.now() - runtime.availability.at > 5000)) runtime.availability = await loadAvailability(gateway).catch(() => runtime.availability);
    const fresh = gateway?.enabled ? await client.listModels().catch(() => remote) : remote;
    const usable = getFilteredModels(known, fresh).filter(
      m => m.name !== opts.model && m.available && !m.limited?.blocked && m.status !== "exhausted" && !runtime.exploration?.spentUntil(m.name) && (m.tools !== false || opts.noTools),
    );
    const cands = likelyModels(usable, 60, Date.now(), true, opts.requestReserve ?? 3);
    if(!cands.length) return void console.log(note("no model is rated well and verified enough to suggest: /model list shows them all", "warn"));

    const i = piped ? 0 : await repl.choose("Switch to which model?", [...cands.map(c => c.cells), `none: stay on ${opts.model}`], { drop: [5, 3] });
    if(i === cands.length) return void console.log(note(`staying on ${opts.model}`));

    const to = cands[i].name;
    if(standbyReady() && standby.id === to) standbyHook.switchTo(to);
    opts.model = to;
    client.model = to;
    rememberModel();
    repl.setPromptName(to);
    control?.update({ model: to });
    tui?.drawStatus();
    return void console.log(note(`switching to ${modelName(to)}`));
  }

  if(arg === "skip" || arg.startsWith("skip ") || arg === "unskip" || arg.startsWith("unskip ")) {
    const [verb, pattern] = arg.split(/\s+/);
    const wasAuto = /^auto(:|$)/.test(opts.model);
    let target = pattern || (opts.model !== "auto" ? opts.model : (agent.stats.last()?.routedVia ?? agent.stats.last()?.model ?? "auto"));

    /* a route like kilo/nvidia/nemotron-3-ultra-550b-a55b:free names the provider row: the catalog id it belongs to */
    if(!pattern && known && !known.includes(target)) target = known.find(n => target.includes(`/${n}`)) ?? known.find(n => target.split("/").pop().startsWith(n)) ?? target;

    /* the gateway ran out of models ("All models rate-limited ... Attempt trail: kilo/x key1: rate_limit; ..."):
       a bare /model skip then drops every model of the providers that failed, not just the last one */
    let spent = verb === "skip" && !pattern ? exhaustedPlatforms(skipError ?? agent.stats.last()?.error) : [];

    /* "All models exhausted: 1 route checked" names no trail: the providers behind the pinned (or last routed) model are the spent ones */
    if(verb === "skip" && !pattern && !spent.length && isExhaustedError(skipError ?? agent.stats.last()?.error)) spent = runtime.availability?.byModel.get(target)?.platforms ?? [];
    let byProvider = 0;
    let hop = null; /* an automatic skip is one line, printed with the next model (hopLine) */
    if(spent.length) {
      const names = (known ?? []).filter(m => {
        const ps = runtime.availability?.byModel.get(m)?.platforms ?? [];
        return ps.length && ps.every(p => spent.includes(p)) && runtime.availability?.byModel.get(m)?.blocked !== false;
      });
      for(const m of names) (skipModel(m, "provider exhausted", skipRetryMs ?? SKIP_COOLDOWN_MS, true), byProvider++); /* the names come from `known`: no lookup per model */
      if(byProvider) {
        const err = skipError ?? agent.stats.last()?.error ?? "";
        const why = isUpstreamFailure(err) ? "every route failed upstream" : /quota|exhausted/i.test(err) && !/rate.?limit/i.test(err) ? "quota used up" : "rate limited";
        const ends = names.map(m => runtime.availability?.byModel.get(m)?.until).filter(Boolean);
        const resets = ends.length ? `, back ${untilText(Math.min(...ends))}` : "";
        if(skipError) hop = { from: target, why, providers: spent, count: byProvider, back: resets.replace(/^, /, "") };
        else
          console.log(
            note(
              `the gateway ran out of models (${why}): skipped the ${byProvider} model(s) of ${spent.join(", ")}${resets}; asked again in ${Math.ceil((skipRetryMs ?? SKIP_COOLDOWN_MS) / 60000)} min at the earliest`,
              "skip",
            ),
          );
      }
    }

    if(verb === "skip" && byProvider) {
      /* done above */
    } else if(verb === "skip") {
      /* the real cause when the round skips by itself, 'manual' only when the user typed it */
      const cause = !skipError
        ? "manual"
        : /model_not_found|no longer available/i.test(skipError)
          ? "no longer available"
          : isUpstreamFailure(skipError)
            ? "every route failed upstream"
            : isExhaustedError(skipError) || /rate_limit_exceeded|keys are paused/i.test(skipError)
              ? "rate limited or quota used up"
              : String(skipError).split("\n")[0].slice(0, 60);
      const n = skipModels(target, cause, known, skipRetryMs ?? SKIP_COOLDOWN_MS);
      if(!n) return void console.log(red(`error: no model matches "${target}"`));
      if(skipError && n === 1) hop = { from: target, via: servedVia(target), why: `${cause}, skipped ${Math.ceil((skipRetryMs ?? SKIP_COOLDOWN_MS) / 60000)}m` };
      else console.log(note(n === 1 ? skipNote(target, cause) : `skipped ${n} models matching "${target}": ${[...skippedModels].map(([m]) => m).join(", ")}`, "skip"));
    } else {
      const n = unskipModels(target);
      if(!n) return void console.log(red(`error: "${target}" is not skipped`));
      console.log(dim(`unskipped ${n} model(s) matching "${target}"`));
      return;
    }

    /* immediately switch to the next highest-ranked non-skipped model */
    cleanupSkips();
    /* what the gateway says now: a stale picture would pin another model of the exhausted provider */
    if(gateway?.hasLimits && (!runtime.availability || Date.now() - runtime.availability.at > 5000)) runtime.availability = await loadAvailability(gateway).catch(() => runtime.availability);
    cleanupSkips();
    const fresh = gateway?.enabled ? await client.listModels().catch(() => remote) : remote;
    /* the next model: the warm standby while it is still usable, else the best rated one (getFilteredModels sorts by rating) */
    const usableNext = getFilteredModels(known, fresh).filter(m => m.name !== opts.model && m.available && !m.limited?.blocked && m.status !== "exhausted" && (m.tools !== false || opts.noTools));
    const warm = standbyReady() && !standby.bad.has(standby.id) ? usableNext.find(m => m.name === standby.id) : null;
    let next = warm ?? usableNext[0];

    /* typed by the user (not a round skipping by itself): choose among the models that are more or less sure to work */
    const manual = verb === "skip" && !skipError && !pattern;
    if(manual && usableNext.length > 1 && !piped) {
      const cands = likelyModels(usableNext, 60, Date.now(), true, opts.requestReserve ?? 3);
      if(cands.length > 1) {
        const i = await repl.choose(`${opts.model} is skipped - which model next?`, [...cands.map(c => c.cells), `none: stay on ${opts.model}`], { drop: [5, 3] });
        if(i === cands.length) return void console.log(note(`staying on ${opts.model} (it stays marked as skipped for 10 minutes)`));
        next = usableNext.find(m => m.name === cands[i].name) ?? next;
      }
    }

    if(next) {
      if(standbyReady() && standby.id === next.name) standbyHook.switchTo(next.name);
      opts.model = next.name;
      client.model = next.name;
      rememberModel();
      repl.setPromptName(next.name);
      control?.update({ model: next.name });
      const rating = rateOf(next.name);
      emit(
        "failover",
        `switching to ${next.name} (${standby.state === "used" && standby.id === next.name ? "the warm standby" : "best rated"}${rating != null ? `, rating ${rating}` : ""})`,
        "good",
      );
      if(hop) console.log(hopText({ ...hop, next: next.name, rating }));
      else
        console.log(
          note(`switching to ${modelName(next.name)} (${standby.state === "used" && standby.id === next.name ? "the warm standby" : "best rated"}${rating != null ? `, rating ${rating}` : ""})`),
        );
    } else {
      if(hop) console.log(hopText(hop));
      else console.log(note("no other model available to switch to", "warn"));
    }
    if(wasAuto && next) console.log(waveNote("the gateway has no exclusion: skipping pins the next best model, /route auto hands the choice back"));
    return;
  }

  /* glob pattern: /model qwen* cycles through every matching model on each
     repeat, /model qwen* again picks the next one */
  if(keyScope.models && !isModelGlob(arg) && !/^\d+$/.test(arg) && !keyScope.models.has(arg))
    return void console.log(red(`error: ${arg} is outside the key selection ${keyScope.ids.join(", ")} (/model key:off lifts it)`));

  if(isModelGlob(arg)) {
    const found = modelsForGlob(arg, known);
    if(!found.length) return void console.log(red(`error: no model matches "${arg}" (/model list shows the installed ones)`));

    /* an exhausted model is not cycled to: only how many were left out is said */
    if(gateway?.hasLimits && (!runtime.availability || Date.now() - runtime.availability.at > 30000)) runtime.availability = await loadAvailability(gateway).catch(() => runtime.availability);
    const matches = found.filter(n => !runtime.availability?.byModel.get(n)?.blocked && !runtime.exploration?.spentUntil(n));
    const left = found.length - matches.length;
    if(!matches.length)
      return void console.log(
        red(
          `error: all ${found.length} model${found.length === 1 ? "" : "s"} matching "${arg}" ${found.length === 1 ? "is" : "are"} exhausted right now (/gateway limited ${arg.replace(/\*/g, "")} shows when they are back)`,
        ),
      );

    /* advance within the same pattern; a fresh pattern (or one now
       matching a different set) restarts at the first match */
    if(!modelCycle || modelCycle.pattern !== arg || modelCycle.matches.join("\0") !== matches.join("\0")) {
      modelCycle = { pattern: arg, matches, index: 0 };
      saveSessionState(cacheKey, { modelPattern: arg });
    } else {
      modelCycle.index = (modelCycle.index + 1) % matches.length;
    }
    arg = matches[modelCycle.index];

    const ofN = matches.length === 1 ? " (only model matching)" : ` (${modelCycle.index + 1} of ${matches.length})`;
    console.log(note(`pattern "${modelCycle.pattern}" matched: ${matches.map(modelName).join(", ")}${left ? ` (${left} exhausted left out)` : ""} - switching to ${modelName(arg)}${ofN}`));
  } else {
    if(gateway?.hasLimits && (!runtime.availability || Date.now() - runtime.availability.at > 30000)) runtime.availability = await loadAvailability(gateway).catch(() => null);
    const lim = runtime.availability?.byModel.get(arg);
    if(lim?.blocked) return void console.log(red(`error: ${arg} is limited right now (${kindsText(lim)}), back: ${backText(lim, runtime.availability.at)} - /model list shows when`));

    if(gatewayRef && runtime.unavailableModels.has(arg)) return void console.log(red(`error: ${arg} has no key or is disabled in the gateway - /model list all shows such models`));

    /* only models already installed (or offered): switching never pulls one */
    if(known && !known.includes(arg) && !known.includes(`${arg}:latest`)) return void console.log(red(`error: no such model "${arg}" (/model list shows the installed ones)`));
    modelCycle = null; /* an exact switch resets any pattern cycle */
  }

  opts.model = arg;
  client.model = arg;
  rememberModel();
  repl.setPromptName(arg);
  control?.update({ model: arg });
  await updateCtxWindow();
  console.log(note(`model: ${opts.provider}/${arg} - the conversation so far is kept`));
  if(opts.provider === "ollama") console.log(dim(await thinkNote(client)));
  return;
}
