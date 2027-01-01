import { providerText } from '../gateway/model-status.js';
import { sideScrolled } from './side-scroll.js';
import { collapsed, collapsedLine } from './collapse.js';
import { roleLines } from './role-block.js';
import { formatOutput } from './markdown.js';
import { clearTimeout, getpid, realpath, setTimeout } from 'quickjs:os';
import { routeName, fmtNum, fmtMs, formatElapsed } from '../session/usage-stats.js';
import { MODE_COLOR, toolAllowed } from '../agent/modes.js';
import { routingHealth } from '../gateway/routing-health.js';
import { paceWindows, recentRate, spanShort } from '../gateway/pace.js';
import { dualMeter, file, gradientRule, meter, modeBadge, panel, reportPanel, shortPath, quotaMark, banner, logLine } from '../look.js';
import { statusBar } from 'terminal/widgets';
import { ui } from '../session/ui-state.js';
import { TOOLS } from '../agent/tool-requests.js';
import { contextBreakdown, contextBreakdownLines, contextUsage } from './context-usage.js';
import { contextPaneLines } from './context-pane.js';
import { changesPaneLines, gitPaneLines } from './changes-pane.js';
import * as pick from './context-select.js';
import { stampMessages } from '../session/message-id.js';
import { quotaPaneLines } from './quota-pane.js';
import { proxyViewLines } from './proxy-pane.js';
import { inspectPayload } from '../agent/inspect.js';
import { netPaneLines, kindOf, pin } from './net-pane.js';
import { processInfo } from '../project/resources.js';
import { relPaths, paintMarks } from '../rel-path.js';
import { dim, fgSgr } from '../ansi.js';
import { getColor, ARROWS, ERROR, FILE, GREY, OK, WARN } from '../palette.js';
import { wrapAt, wrapTask } from './rewrap.js';
import { modelInfo } from '../gateway/key-models.js';
import { slotQuip } from './quips.js';
import { lampState, paintLamp, updateLamp } from './lamp.js';
import { out as stdout } from 'std';
import { proxied } from '../gateway/proxy-probe.js';
import { messagesText } from './transcript-text.js';
import { colorContent, fgHex } from './rawcolor.js';
import { lineWindow } from './line-window.js';
import { stripAnsi } from 'terminal';
import { Estimator, barLine } from './fluent-progress.js';
import { runtime } from '../session/runtime.js';
import { install } from '../session/update.js';
import { checkLabel } from '../agent/check-state.js';
import { currentTask } from '../session/task.js';
import { kindsText } from '../gateway/availability.js';
import { keyScope, modelScope, proxyInfo, routeMeta, signedMs, skippedModels, standby, requestWindow, routePainter, strengthColor, strengthShade, tierOf } from '../gateway/state.js';
import { plannerLines, agentContextLines } from '../planner/pane.js';
import { totalChars, changes, projFactor, SESSION_T0, estimateTokens, bgAgents, bgShells, TIPS } from '../agent/state.js';
import { shellsStatus } from '../agent/shell-events.js';
import { globalSettings } from '../config.js';
import { spinnerFrame } from './spinner-anim.js';
import { net, fmtBytes, head, num, phase, size, time, tint, toks, SPINNER_MS, SPINNER_ELAPSED_THRESHOLD_MS, spinners, keepPanel, panels, processTag, inKind, agentChip, livePending, panelEvent, fmtAgo, PANE_MS, PANE_WAIT_MS } from '../session/state.js';
import { logUsage } from '../session/persist.js';
import { isReport } from '../commands/help-text.js';
import { takeTo } from '../form.js';
import { backgroundReport, isTurn, runLine } from '../commands/run-line.js';
import { gatewayView } from '../commands/gateway-view.js';
import { recordingBadge } from './recorder.js';

/* the nine-part breakdown of one context window for the Context block, in the TODO row order. Uses the numbers the
   Status pane already has: context-usage's per-category tokens, totalChars/estimateTokens and last.usage. Deterministic:
   same inputs give the same numbers (no Date.now). skills/brief/files have no separate measure here, so they stay 0 and
   contextBreakdown drops them. */
export function contextParts(opts, messages, last, ctxWindow) {
  const baseCount = opts?.baseMessageCount ?? 0;
  const tools = opts?.tools ?? [];
  const u = contextUsage({ messages: messages ?? [], baseMessageCount: baseCount, tools, window: ctxWindow || 0, compactAt: opts?.compactAt ?? 0 });
  const row = k => u.rows.find(r => r.key === k)?.tokens ?? 0;
  const reasoning = last?.usage?.reasoning ?? 0;
  const used = last?.usage ? (last.usage.prompt ?? 0) + (last.usage.completion ?? 0) : Math.round(totalChars(messages ?? []) / 4);
  return [
    { name: 'system prompt', tokens: row('system') },
    { name: 'tools', tokens: row('tools') },
    { name: 'skills', tokens: 0 },
    { name: 'brief', tokens: 0 },
    { name: 'files', tokens: 0 },
    { name: 'messages', tokens: row('user') + row('assistant') + row('results') },
    { name: 'reasoning', tokens: reasoning },
    { name: 'free space', tokens: row('free') },
    { name: 'compaction buffer', tokens: row('buffer') },
  ];
}
/* `edited 3 · not checked` for the running task, '' while no code changed */
const checkSegment = () => {
  currentTask(); // the task of the last run, after a restart
  const snap = runtime.checkState?.snapshot();
  if(!snap || snap.state === "none") return "";

  return `\x1b[${snap.state === "passed" ? 32 : snap.state === "failed" ? 31 : 33}m${checkLabel(snap)}\x1b[39m`;
};

export const replyForModel = (last, model) => {
  if(!last || last.error) return false;
  /* it was asked for the current model, or a failover of it was served under the model already */
  return (last.model ?? '').endsWith(model) || (last.requested ?? '').endsWith(model);
};

/* the model as the idle prompt names it, provider/model in its strength
 * colour: the route that answered, else the model asked for */
export function promptModel(opts, last, gateway) {
  const served = last && !last.error && replyForModel(last, opts.model);
  let route = served ? routeName(last) : opts.model;

  if(!route.includes('/')) {
    const routed = gateway?.enabled && !gateway.isBridge;
    const prov = served && last.provider ? last.provider : routed ? providerText({ name: route }, runtime.availability) : (opts.label ?? opts.provider);

    /* several possible providers name none */
    if(prov && prov !== '-' && !prov.includes(',')) route = `${prov}/${route}`;
  }

  return routePainter({ requested: opts.model })(route);
}

export function statusLinesNow(opts, stats, messages, ctxWindow, busy, gateway, remote, cols, queued = 0) {
  const { availability, exploration, lastExit } = runtime;
  const t = stats.totals(stats.live());
  const last = stats.last();
  /* a reply older than the last /model switch is not an answer to the new model: show (no reply yet) */
  const current = last && !last.error && replyForModel(last, opts.model);
  const effective = current ? routeName(last) : null;
  const routedVia = last?.routedVia ?? last?.model ?? null;
  const dimmed = s => `\x1b[2m${s}\x1b[22m`;
  const tc = s => `\x1b[38;2;45;212;191m${s}\x1b[39m`;
  const fileFg = file;
  const lime = s => `\x1b[38;2;163;230;53m${s}\x1b[39m`;

  /* the model in its strength colour, as in /model list; a route like a/b:free is scored under its model id */
  const strong = (name, id = name) => `\x1b[1m${fgHex(strengthColor(tierOf(availability?.byModel.has(id) ? id : name)), name)}\x1b[22m`;

  const left = `${modeBadge(opts.mode, MODE_COLOR[opts.mode])} ${tc("⌂")} ${fileFg(shortPath(realpath(opts.root)[0] ?? opts.root, Math.max(12, Math.floor(cols / 4))))}${ui.verbose ? " \x1b[38;5;124m◉ verbose\x1b[0m" : ""}${remote ? ` ${tc("⇄")} \x1b[36m${remote}\x1b[0m` : ""}`;
  const center = effective
    ? `${lime("◆")} ${routePainter({ requested: opts.model })(effective, Infinity, availability?.byModel.has(last.model) ? last.model : undefined)}${routedVia && routedVia !== effective ? dimmed(` → ${routedVia}`) : ""}${last.provider ? dimmed(` via ${last.provider}`) : ""}${effective !== opts.model && !effective.endsWith(opts.model) ? dimmed(` (asked ${opts.model})`) : ""}`
    : `${lime("◇")} ${gateway?.enabled && !gateway.isBridge ? `${strong(opts.model)}${(prov => (prov === "-" || /^auto(:|$)/.test(opts.model) ? "" : dimmed(` via ${prov}`)))(providerText({ name: opts.model }, availability))}` : `${opts.label ?? opts.provider}/${strong(opts.model)}`}${dimmed(" (no reply yet)")}`;

  /* context in use after the last reply: its prompt plus its answer, else a chars/4 estimate */
  const used = last?.usage ? (last.usage.prompt ?? 0) + (last.usage.completion ?? 0) : Math.round(totalChars(messages ?? []) / 4);
  const right = ctxWindow
    ? `${tc("▤")} ctx ${meter(used / ctxWindow, 8)} ${Math.round((100 * used) / ctxWindow)}% ${dimmed(`${fmtNum(used)}/${fmtNum(ctxWindow)}`)}`
    : `ctx ${last?.usage ? "" : "~"}${fmtNum(used)} tok${dimmed(" (window ?)")}`;

  const two = [];
  if(last?.usage)
    two.push(
      `${tc("↯")} ${fmtNum(last.usage.prompt)}+${fmtNum(last.usage.completion)}${last.usage.reasoning ? ` (${fmtNum(last.usage.reasoning)} reasoning)` : ""}${last.usage.cached ? ` ${fmtNum(last.usage.cached)} cached` : ""}`,
    );
  /* the last error shows for a minute and a half, then only a count of the failures stays */
  if(last?.error && Date.now() - (last.at ?? 0) < 90e3) two.push(`\x1b[31m✗ last failed: ${last.error.slice(0, 60)}\x1b[39m`);
  else if(t.failed) two.push(dimmed(`✗ ${t.failed} failed`));
  two.push(`${tc("Σ")} ${t.requests} req ${fmtNum(t.total)} tok`);
  if(checkSegment()) two.push(checkSegment());

  /* the quota of the routed model as one segment: the month budget and the limit this pace hits first */
  const q = gateway?.modelQuota(last ?? routeMeta());
  const wins = q ? paceWindows(q, recentRate(stats.records)) : [];
  if(wins.length) {
    /* the month budget on the upper half in violet; the limit this pace hits first (else the fullest other one) on the lower half in orange, tags rpm rpd tpm mo */
    const month = wins.find(w => w.tag === "mo");
    const other = wins.filter(w => w !== month)[0];
    const [top, low] = month ? [month, other] : [wins[0], wins[1]];
    const VIOLET = [167, 139, 250];
    const ORANGE = [251, 146, 60];
    const paint = (rgb, s) => `\x1b[38;2;${rgb.join(";")}m${s}\x1b[39m`;
    const pc = w => `${w.tag} ${Math.round(100 * w.f)}%${w.hit ? ` ⏱${spanShort(w.ttxMs)}` : ""}`;

    two.push(`${tc("◔")} ${dualMeter(Math.min(top.f, 1), Math.min(low?.f ?? 0, 1), 8, VIOLET, ORANGE)} ${paint(VIOLET, pc(top))}${low ? ` ${paint(ORANGE, pc(low))}` : ""}`);
  } else if(gateway?.enabled) two.push(dimmed(`${tc("◔")} quota unknown`));

  if(last?.rateLimit) two.push(`gw ${last.rateLimit.remaining}/${last.rateLimit.limit}/min`);
  if(proxyInfo.settings?.active) {
    const o = proxyInfo.probe?.overhead;
    two.push(
      `${tc("⇆")} proxy${lastExit ? ` exit ${lastExit.ip}` : ""} ${proxyInfo.measuring ? "measuring…" : o == null ? "on" : `${o > 1000 ? "\x1b[33m" : ""}${signedMs(o)}\x1b[39m`}${last && last.proxied === false ? " (last direct)" : ""}`,
    );
  }
  if(standby.on)
    two.push(
      standby.state === "ready"
        ? `${tc("⏻")} standby ${standby.id} ✓ ${fmtMs(standby.ms)}${standby.toolOk ? "" : " (no tools)"}`
        : standby.state === "probing"
          ? `${tc("⏻")} standby probing…`
          : `\x1b[33m⏻ standby ${standby.state}\x1b[39m`,
    );
  const health = gateway?.enabled ? routingHealth({ skips: skippedModels.values(), av: availability }) : null;
  if(health) two.push(`\x1b[${health.level === "bad" ? 31 : 33}m⚠ ${health.text}\x1b[39m`);
  if(keyScope.models) two.push(`${tc("⚿")} keys ${keyScope.label.replace(/, /g, ",")}`);
  if(modelScope.set) two.push(`${tc("📋")} ${modelScope.names.length} models`);
  if(opts.failoverMask) {
    const items = opts.failoverMask.split(',').length; /* a pinned model list is too long for the line */
    two.push(`${tc("📌")} ${items > 3 ? `${items} models` : opts.failoverMask}`);
  }
  if(exploration?.pending.size) two.push(`\x1b[36m⌕ ${exploration.done}/${exploration.total}\x1b[39m`);
  else if(exploration) {
    /* the verified models that are usable right now, as the last live check saw them */
    const live = exploration.liveSummary();
    if(live.verified) two.push(`\x1b[2m⌕ ${live.usable}/${live.verified} live\x1b[22m`);
  }
  if(last?.fallbacks) two.push(`\x1b[33m⚑ ${last.fallbacks} fallback${last.fallbacks > 1 ? "s" : ""}\x1b[39m`);
  if(recordingBadge()) two.push(recordingBadge());
  if(queued) two.push(`\x1b[33m⏳ ${queued} queued\x1b[39m`);
  if(shellsStatus(bgShells)) two.push(runtime.shellsPaneOpen ? `\x1b[1;7m ❯_ ${shellsStatus(bgShells)} \x1b[0m` : `${tc("❯_")} ${shellsStatus(bgShells)}`);
  /* after an install /restart stands where /help was */
  const restart = install.updated() ? "\x1b[1;33m⟳ /restart\x1b[0m" : "";
  if(busy) two.push(dimmed(`${lime("⎋")} Esc cancels · ^X^S sends now`), ...(restart ? [restart] : []));
  else two.push(`${dimmed(`${lime("⇧⇥")} mode · ${lime("^O")} verbose ·`)} ${restart || dimmed(lime("/help"))}`);

  updateLamp(lampState(phase.name, busy), redrawStatus);

  return [gradientRule(cols), statusBar([left, center, right], cols - 1), `${paintLamp()} ${two.join(dimmed(" │ "))}`];
}

export function paneLinesNow(width, height) {
  const { mode } = runtime.split;
  const lines = paneViewLines(width, height);

  /* the pinned connection scrolls only its traffic, and does it itself */
  return mode === "net" && pin.key !== null ? lines : sideScrolled(lines, width, mode);
}

/* the lines of the view the pane shows, as long as they are */
export function paneViewLines(width, height) {
  const { ctxWindowNow, gatewayRef, opts, paneAgent, paneOpts, split } = runtime;
  const head = t => `\x1b[1;38;2;45;212;191m${t}\x1b[0m`;

  if(split.mode === "diff") return changesPaneLines(width, changes, split.diffView);

  if(split.mode === "git") return gitPaneLines(width, split.git, split.gitView);

  if(split.mode === "context" && paneAgent) {
    /* numbers before picking, so that a pick stays on its message */
    const all = stampMessages(paneAgent.messages);
    const data = {
      baseMessageCount: paneAgent.baseMessageCount,
      tools: TOOLS.filter(x => toolAllowed(paneOpts?.mode ?? opts.mode, x.name)),
      window: ctxWindowNow ?? 0,
      compactAt: paneOpts?.compactAt ?? opts.compactAt,
      last: paneAgent.stats?.last(),
      previewChars: 1000 /* the pane scrolls sideways, the web page does not */,
    };
    const { context } = inspectPayload({ messages: all, ...data });
    if(pick.findText()) {
      const found = pick.matching(all);
      const base = found.filter(m => all.indexOf(m) < data.baseMessageCount).length;
      context.messages = inspectPayload({ messages: found, ...data, baseMessageCount: base }).context.messages;
    }
    const view = () => ({ selected: pick.selected(), cursor: pick.cursorId(), spec: pick.spec(), find: pick.findText() });
    /* twice: the first drawing tells which messages the pick is about */
    let lines = contextPaneLines(width, context, view());
    pick.setRows(lines.rows, lines.specLine);
    lines = contextPaneLines(width, context, view());
    pick.setRows(lines.rows, lines.specLine);
    /* at the end: the message rows above keep their line numbers */
    lines.push(...agentContextLines(runtime.planners));
    return lines;
  }

  if(split.mode === "report") return runtime.reportPane.viewLines(width);

  if(split.mode === "proxy") return proxyViewLines(width);

  if(split.mode === "quota") return [...routingLines(width), ...quotaPaneLines(width, gatewayRef?.enabled ? gatewayRef.quotaData() : null, routeMeta()?.routedVia ?? null)];

  if(split.mode === "net") return netPaneLines(width, split.sockets, net.records, Date.now(), netRoute, opts.firstTokenSecs, strengthShade);

  return statusPane(width);
}

/** the status pane: what happens now, the current request, the sockets and their traffic */
export function statusPane(width) {
  const { ratings } = runtime;
  const m = phase.meta;
  const p = processInfo();
  const color = { idle: "2", you: "33", tool: "35" }[phase.name] ?? "32";
  const kv = (k, v) => `\x1b[38;2;156;163;175m${k.padEnd(10)}\x1b[0m ${v}`;
  const sgr = phase.name === "sub-agent" ? `\x1b[1m${fgSgr(getColor("PANEL.net.sub"))}` : `\x1b[1;${color}m`;
  const glyph = phase.name === "idle" ? "◌" : phase.name === "you" ? "✎" : phase.name === "tool" ? "⚒" : "◉";
  const out = [`${sgr}${glyph} ${phaseText() ?? "idle"}\x1b[0m`, kv("⏱ for", time(fmtMs(Date.now() - phase.since))), ""];
  if(checkSegment()) out.push(kv("✓ task", checkSegment()), "");
  out.push(...roleLines(runtime.triad?.mode === "off" ? null : runtime.triad, runtime.roleState, { width }));
  out.push(...plannerLines(runtime.planners, { width }));
  out.push(...runningAgentLines(width));

  if(m) {
    const paint = routePainter(m);
    out.push(kv("⇄ request", `${paint(m.requested ?? "?")}${m.routedVia ? ` ${tint(ARROWS, "→")} ${paint(m.routedVia)}` : ""}`));
    out.push(kv("⇅ traffic", `${size(`↑ ${fmtBytes(m.bytesOut)}`)}  ${size(`↓ ${fmtBytes(m.bytesIn)}`)}  \x1b[2m${m.chunks ?? 0} chunks\x1b[0m`));
    /* both lines are kept when empty, so what is below does not jump */
    out.push(m.ttfbMs != null ? kv("⚡ headers", `after ${time(fmtMs(m.ttfbMs))}${m.firstTokenMs != null ? `, first token ${time(fmtMs(m.firstTokenMs))}` : ""}`) : "");
    out.push(m.proxied != null ? kv("⛨ proxy", m.proxied ? `${tint(OK, "yes")}${proxyInfo.probe?.overhead != null ? `, ${time(signedMs(proxyInfo.probe.overhead))} measured` : ""}` : tint(GREY, "no")) : "");
    out.push("");
  }

  /* local-model work in flight (/brief, compaction, exploration): what it is and how long, no bar */
  const jobs = net.active.filter(r => !["main", "sub-agent"].includes(r.label));
  if(jobs.length) {
    out.push(head("⚙", "local work"));
    for(const r of jobs) {
      const k = kindOf(/:(\d+)/.exec(r.meta.url ?? "")?.[1], r.label);
      out.push(`${fgSgr(getColor(`PANEL.net.${k}`))}● \x1b[1m${r.label}\x1b[0m ${r.phase ?? "waiting"} \x1b[1m${r.meta.requested ?? "?"}\x1b[0m ${time(fmtMs(Date.now() - r.t0))}`);
      if(r.meta.subject) out.push(...paintMarks(wrapTask(relPaths(r.meta.subject, true), width - 4, Infinity), `\x1b[22;${fgSgr(FILE).slice(2, -1)}m`, "\x1b[39;2m").map(l => `  \x1b[2m↑ ${l}\x1b[0m`));
    }
    out.push("");
  }

  out.push(...routingLines(width), ...workLines(width, kv));
  out.push(...contextLines(width, kv), ...subAgentLines(kv, width));
  out.push("", head("▦", "process"), kv("memory", size(p.rssKB ? fmtBytes(p.rssKB * 1024) : "-")), kv("fds", num(p.fds ?? "-")));
  return out;
}

/**
 * the background mechanisms as blocks of the status pane: exploration (progress, who is asked, what is live), the
 * quota of the routed model, standby, skipped models, and the proxy (exit address, direct trials)
 */
export function workLines(width, kv) {
  const { directTrials, exploration, gatewayRef, lastExit, projRoute, projTurns, statsRef } = runtime;
  const out = [];
  const grey = s => `\x1b[2m${s}\x1b[0m`;
  const bar = f => meter(Math.max(0, Math.min(1, f)), 10);

  if(exploration) {
    const live = exploration.liveSummary();
    if(exploration.pending.size) {
      const f = exploration.total ? exploration.done / exploration.total : 0;
      const ids = [...exploration.pending].slice(0, 3);
      out.push(head("🔎", "exploration"), kv("◌ probing", `${bar(f)} ${exploration.done}/${exploration.total} ${grey(`${Math.round(100 * f)}%`)}`));
      for(const id of ids) out.push(`  \x1b[36m◌\x1b[0m ${id}`);
      if(exploration.pending.size > ids.length) out.push(grey(`  … ${exploration.pending.size - ids.length} more`));
      if(live.verified) out.push(kv("✔ live", `${tint(OK, String(live.usable))}${grey(` of ${live.verified} verified`)}`));
      out.push("");
    } else if(live.verified)
      out.push(
        head("🔎", "exploration"),
        kv("✔ live", `${tint(OK, String(live.usable))}${grey(` of ${live.verified} verified`)}${live.at ? grey(`, looked ${fmtMs(Date.now() - live.at)} ago`) : ""}`),
        "",
      );
  }

  const q = gatewayRef?.enabled ? gatewayRef.modelQuota(routeMeta()) : null;
  const wins = q ? paceWindows(q, recentRate(statsRef?.records ?? [])) : [];
  if(wins.length) {
    out.push(head("◔", "quota of the route"));
    wins.forEach((w, i) => out.push(kv(`${w.tag}${i === 0 ? " ▲" : ""}`, `${bar(w.f)} ${Math.round(100 * w.f)}%${w.hit ? grey(` ⏱${spanShort(w.ttxMs)}`) : ""}`)));
    out.push("");
  }

  const bits = [];
  if(standby.on)
    bits.push(
      kv(
        "⏻ standby",
        standby.state === "ready" ? `${standby.id} ${tint(OK, "✓")} ${grey(fmtMs(standby.ms))}` : standby.state === "probing" ? "\x1b[36mprobing…\x1b[0m" : `\x1b[33m${standby.state}\x1b[0m`,
      ),
    );
  if(skippedModels.size) bits.push(kv("⏸ skipped", `${skippedModels.size} model${skippedModels.size > 1 ? "s" : ""} ${grey("/model unskip")}`));
  if(lastExit) bits.push(kv("🧅 exit", `${lastExit.ip} ${grey(`${fmtMs(Date.now() - lastExit.at)} ago`)}`));
  /* running work projection: context of the routed model x prompts finished x 1.2 overhead, against
     the route's tightest day window; the count resets when the routed model changes */
  {
    const rm = routeMeta();
    if(rm?.model && rm.model === projRoute) {
      const ctx = modelInfo(rm.model, gatewayRef).ctx;
      if(ctx && projTurns > 0) {
        const projected = Math.round(ctx * projTurns * projFactor);
        const win = requestWindow();
        bits.push(kv("📊 proj", `~${fmtNum(projected)} tok ${win ? `(${Math.min(999, Math.round((projected / win.limit) * 100))}% rpd)` : grey("no day limit")}`));
      }
    }
  }
  if(directTrials?.size) bits.push(kv("↪ direct", `${[...directTrials.keys()].join(", ")} ${grey("without the proxy")}`));
  if(bits.length) out.push(head("🛰", "mechanisms"), ...bits, "");

  return out;
}

/* context window and session totals for the status pane: the meter, the messages, the requests so far */
export function contextLines(width, kv) {
  const { ctxWindowNow, paneAgent, paneOpts, usageSession } = runtime;
  const stats = paneAgent?.stats;
  if(!stats) return [];

  const last = stats.last();
  const t = stats.totals();
  const msgs = paneAgent.messages ?? [];
  const win = ctxWindowNow ?? paneAgent.ctxWindow;
  const used = last?.usage ? (last.usage.prompt ?? 0) + (last.usage.completion ?? 0) : Math.round(totalChars(msgs) / 4);
  const out = [head("▤", "context")];

  out.push(
    win
      ? kv("window", `${meter(used / win, Math.max(10, Math.min(28, width - 34)))} ${num(`${Math.round((100 * used) / win)}%`)} ${toks(fmtNum(used))}\x1b[2m/${fmtNum(win)}\x1b[0m`)
      : kv("window", `${last?.usage ? "" : "~"}${toks(fmtNum(used))} tok \x1b[2m(window ?)\x1b[0m`),
  );
  out.push(kv("messages", `${num(msgs.length)} \x1b[2m(~${fmtNum(estimateTokens(msgs))} tok next request)\x1b[0m`));
  if(win && paneOpts?.compactAt) out.push(kv("compact", `at ${num(`${paneOpts.compactAt}%`)} \x1b[2m(${fmtNum(Math.round((win * paneOpts.compactAt) / 100))} tok)\x1b[0m`));

  /* the per-part Context breakdown (I7): header, stacked bar, one line per non-zero row */
  if(win) {
    const b = contextBreakdown({ used, window: win, parts: contextParts(paneOpts ?? {}, msgs, last, win) });
    out.push(...contextBreakdownLines(b, Math.max(20, Math.min(60, width - 2))));
    out.push("");
  }
  out.push("", head("◈", "session"));
  out.push(kv("name", `\x1b[1m${paneOpts?.name ?? usageSession ?? "-"}\x1b[0m`));
  out.push(kv("pid", num(getpid())));
  out.push(kv("up", time(fmtMs(Date.now() - SESSION_T0))));
  out.push(kv("requests", `${num(t.requests)}${t.failed ? ` ${tint(ERROR, `(${t.failed} failed)`)}` : ""}${t.fallbacks ? ` \x1b[2m${t.fallbacks} fallbacks\x1b[0m` : ""}`));
  out.push(kv("tokens", `${toks(`↑ ${fmtNum(t.prompt)}`)}  ${toks(`↓ ${fmtNum(t.completion)}`)}${t.cached ? ` \x1b[2m${fmtNum(t.cached)} cached\x1b[0m` : ""}`));
  return out;
}

/* the pattern and colour sweep of the settings */
function spinnerLook() {
  const { spinner: pattern, spinnerColor: color } = globalSettings();

  return { pattern, color };
}

/* the rule says a quip for the phase (see lib/tui/quips.js), then what really happens */
export function tuiSpinner(label) {
  const { tui } = runtime;
  const t0 = Date.now();
  const nextQuip = slotQuip();
  let timer;
  let facts = "";
  let factsAt = -Infinity;
  let lastText = "";
  let look = {};

  const tick = () => {
    const now = Date.now();
    const elapsed = now - t0;

    /* the facts (rates, byte counts) are rebuilt twice a second, not on every frame */
    if(now - factsAt >= 500) {
      facts = phaseText() ?? label;
      look = spinnerLook();
      factsAt = now;
    }

    /* the rule is dim; the coloured frame is not */
    const [frame, below] = spinnerFrame(Math.floor(elapsed / SPINNER_MS), { ...look, rows: 2 });

    /* waiting for the user: no animation, no quip; the time is how long the question has been open */
    const text =
      phase.name === "you"
        ? `✎ waiting for you · ${formatElapsed(now - phase.since)}`
        : `\x1b[22m${frame}\x1b[2m ${nextQuip(phase.name, elapsed)}…${facts ? ` · ${facts}` : ""} ${formatElapsed(elapsed)}`;

    const spin = phase.name === "you" ? null : below;
    const shown = `${text}${spin}`;

    if(shown !== lastText) {
      lastText = shown;
      tui.setActivity(text, spin);
    }
    timer = setTimeout(tick, SPINNER_MS);
  };

  tick();
  tui.drawStatus();

  return () => {
    if(timer == null) return;

    clearTimeout(timer);
    timer = null;
    tui.setActivity("");
    tui.drawStatus();
  };
}

/** Starts an animated "<glyph> Thinking...(1m 5s)" line - the elapsed-time
    suffix only appears past SPINNER_ELAPSED_THRESHOLD_MS - and returns a
    function that stops it and clears the line. */
export function plainSpinner(label) {
  const t0 = Date.now();
  const nextQuip = slotQuip();
  let timer;
  let lastLen = 0;
  let lastText = "";

  const tick = () => {
    const elapsed = Date.now() - t0;
    const suffix = elapsed >= SPINNER_ELAPSED_THRESHOLD_MS ? ` (${formatElapsed(elapsed)})` : "";
    const frame = spinnerFrame(Math.floor(elapsed / SPINNER_MS), { ...spinnerLook(), color: null });
    const text = `${frame} ${label ?? nextQuip(phase.name, elapsed)}...${suffix}`;

    /* \r and clear-to-end-of-line: the frame is overwritten in place, only when it differs */
    if(text !== lastText) {
      stdout.puts(`\r${text}\x1b[K`);
      stdout.flush();
      lastText = text;
    }
    lastLen = text.length;
    timer = setTimeout(tick, SPINNER_MS);
  };

  tick();

  /* Idempotent - safe to call more than once (chatRound() below always
     calls this in a `finally`, on top of whichever call site already
     stopped it on success) - a second call is a harmless no-op instead
     of re-clearing an already-cleared timer or re-printing the blank
     line. Without this, a failed chat()/chatStream() call (the timer was
     never explicitly stopped on that path) left the tick() loop running
     forever - confirmed directly: it kept overwriting the terminal with
     "\r<glyph> Thinking..." every SPINNER_MS, right through the next
     prompt and whatever the user typed into it, garbling both. */
  return () => {
    if(timer == null) return;

    clearTimeout(timer);
    timer = null;
    stdout.puts(`\r${" ".repeat(lastLen)}\r`);
    stdout.flush();
  };
}

export function startSpinner(label) {
  return spinners(label);
}

export function watchNet(client, label) {
  const { split, tui, usageSession } = runtime;
  /* the other clients (explore, standby, sub-agent) log their requests too, with the label; the main client's onMeta does it itself */
  if(label !== "main" && label !== "local fallback" && "onMeta" in client) {
    const prev = client.onMeta;
    client.onMeta = meta => {
      prev?.(meta);
      logUsage(client, usageSession, client.usageKind ? { ...meta, kind: client.usageKind } : meta, label);
    };
  }
  if("onPhase" in client) {
    const prev = client.onPhase;
    const lend = new Map(); /* meta -> stop of the spinner this request started */
    /* no spinner here: the main client and sub-agents show their own, and exploration and standby probes run in the
       background, where nobody waits for them */
    const own = !["main", "sub-agent", "explore", "standby"].includes(label);
    client.onPhase = (name, meta) => {
      prev?.(name, meta);
      net.phase(label, name, meta);

      /* work a command waits for outside a turn (/brief, /triage): the same spinner and quips as a turn */
      if(own && tui?.active) {
        if(name === "idle") {
          lend.get(meta)?.();
          lend.delete(meta);
          if(phase.meta === meta) setPhase("idle");
        } else {
          if(!lend.has(meta)) lend.set(meta, startSpinner());
          if(phase.name === "idle" || phase.meta === meta) setPhase(name, { meta });
        }
      }
      if(split.mode === "net") tui?.drawPane();
    };
  } else net.wrap(client, label);
  return client;
}

/**
 * how a connection of the network pane leaves: a socket to the SOCKS proxy itself is socks; a request the gateway serves
 * through a platform goes the way the gateway's proxy settings send that platform (a key's own proxy, else the global
 * one unless bypassed); a connection to the gateway without a request says what its platforms do in general; anything
 * else (a local model, the browser) is direct. null when the proxy settings are not known (no dashboard session).
 */
export function netRoute(sock, rec) {
  const { gatewayRef } = runtime;
  const st = proxyInfo.settings;
  const socksPort = /:(\d+)\/?$/.exec(st?.url ?? "")?.[1] ?? "9050";
  const peerPort = /:(\d+)$/.exec(sock?.peer ?? "")?.[1];
  if(peerPort && /^socks/.test(st?.url ?? "socks") && peerPort === socksPort) return "socks";

  const platform = rec?.meta?.platform ?? rec?.meta?.routedVia?.split("/")[0];
  if(st && platform) {
    const p = proxied(st, platform);
    if(p != null) return p ? "socks" : "direct";
  }

  const url = rec?.meta?.url ?? "";
  const gatewayPort = /:(\d+)/.exec(gatewayRef?.origin ?? "")?.[1];
  if(!(peerPort && peerPort === gatewayPort) && !(url && gatewayPort && url.includes(`:${gatewayPort}`))) return "direct";
  if(!st) return null;
  return st.active || st.keyProxies.size ? (st.active && !st.bypass.length && !st.keyProxies.size ? "socks" : "mixed") : "direct";
}

/**
 * the traffic of a local-model call the REPL does not drive itself (/brief) as verbose panels: in the TUI always
 * written, tagged verbose-only, so Ctrl+O shows them later; outside it printed while verbose is on
 */
export function localTrace(label) {
  const { tui } = runtime;
  return ev => {
    const n = ev.messages?.length;

    if(ev.dir === "out") {
      const title = `→ ${ev.model} (${label}) · ${n} messages, ${fmtNum(totalChars(ev.messages))} chars`;
      if(tui?.active) showPanel(title, messagesText(ev.messages), { type: "request", kind: 1 });
      else if(ui.verbose) console.log(dim(`${title}\n${stripAnsi(messagesText(ev.messages))}`));
      return;
    }

    const title = `← ${ev.model} (${label}) · ${fmtMs(ev.ms)}${ev.error ? " · failed" : ""}`;
    const text = ev.error ? `\x1b[31m${ev.error}\x1b[0m` : colorContent(ev.content || "(empty)");
    if(tui?.active) showPanel(title, text, { type: ev.error ? "error" : "request", kind: 1 });
    else if(ui.verbose) console.log(dim(`${title}\n${stripAnsi(text)}`));
  };
}

export function phaseTextBase() {
  const m = phase.meta ?? {};
  const secs = Math.max(0.001, (Date.now() - phase.since) / 1000);

  switch (phase.name) {
    case "sending":
      return `sending the request, ${fmtBytes(m.bytesOut)}`;
    case "waiting":
      return `waiting for the model${proxyInfo.settings?.active ? ", upstream through the proxy" : ""}`;
    case "headers":
      return `waiting for the first token (headers in, ${m.status ?? "-"}${m.routedVia ? ` from ${m.routedVia}` : ""})`;
    case "receiving":
      return `receiving the reply${m.routedVia ? ` from ${m.routedVia}` : ""}`;
    case "reasoning":
      return `model reasoning, ${fmtBytes(m.bytesIn)} in`;
    case "streaming":
      return `streaming the reply, ${m.chunks} chunks ${(m.chunks / secs).toFixed(1)}/s, ${fmtBytes(m.bytesIn)} in`;
    case "tool-call":
      return `receiving a tool call, ${fmtBytes(m.bytesIn)} in`;
    case "tool":
      return `running ${phase.tool}`;
    case "sub-agent":
      return phase.tool;
    case "you":
      return "waiting for you";
  }

  return null;
}

/** the phase in words, null when idle */
export function phaseText() {
  const { subAgentInfo } = runtime;
  const t = phaseTextBase();
  return subAgentInfo ? (t ? `${t} · ${subAgentInfo}` : subAgentInfo) : t;
}

function redrawStatus() {
  if(runtime.tui?.active) runtime.tui.drawStatus();
}

export function setPhase(name, extra = {}) {
  Object.assign(phase, { name, since: Date.now(), tool: null }, extra);
  updateLamp(lampState(name, runtime.repl?.busy), redrawStatus);
  paneSoon();
}

/**
 * a panel that changes after it is shown (TUI only): update(title, text) replaces its lines in the transcript, where
 * it was written, and the text `/view N` shows. `tail`: a text longer than the panel shows its last lines (a growing
 * reasoning is read at its end), else the first ones.
 */
export function livePanel(title, text, { kind = 0, tail = false, ...opts } = {}) {
  const { tui } = runtime;
  const n = keepPanel(title, text);
  const max = () => Math.max(6, Math.floor(tui.rows / 2) - 4);
  const win = lineWindow({ n, tail });
  const group = opts.type === "thinking" ? "reasoning" : opts.group;
  let last = [title, text];
  const render = (t, x, o = {}) => {
    last = [t, x, o];
    if(collapsed[group]) return collapsedLine(t, o.full ?? x, tui.width, { n, growing: o.full !== undefined });

    return panel(t, win.view(x, max()), tui.width, { ...opts, ...o });
  };
  const id = tui.openPanel(render(title, text), kind);
  tui.onPanelClick?.(id, panelClick(n));
  const pid = `p${processTag}-${++runtime.panelSeq}`;
  mirrorLive(pid, title, text, kind);
  /* the side pane or a resize changes the width: draw it again */
  tui.onPanelWidth(id, () => render(...last));

  /* the wheel over the panel scrolls its lines; false at either end hands the wheel to the transcript */
  tui.onPanelScroll(id, d => !collapsed[group] && win.scroll(d) && tui.updatePanel(id, render(...last)));

  return {
    n,
    id,
    close() {
      tui?.closePanel(id);
    },
    update(t, x, o) {
      panels[n - 1] = { ...panels[n - 1], title: stripAnsi(t), text: x };
      mirrorLive(pid, t, x, kind);
      tui.updatePanel(id, render(t, x, o));
    },
  };
}

/* the click action of panel n */
const panelClick = n => Object.assign(() => openPanelNumber(n), { target: { kind: 'panel', n } });

/* panel n in the pager, as /view n shows it */
function openPanelNumber(n) {
  const p = panels[n - 1];
  if(p) runtime.repl.openPager(`#${n} ${p.title}`, p.text);
}

/** a panel at most half the screen high into the transcript, the full text kept */
export function showPanel(title, text, { kind = 0, mirror = true, ...opts } = {}) {
  const { tui } = runtime;
  const n = keepPanel(title, text);
  if(mirror) mirrorPanel(title, text, kind);
  /* no transcript to replay from outside the TUI: verbose-only panels print only while verbose is on */
  if(!tui?.active && kind === 1 && !ui.verbose) return;
  const group = opts.type === "thinking" ? "reasoning" : opts.group;
  const win = lineWindow({ n });
  const render = () => (collapsed[group] ? collapsedLine(title, text, tui.width, { n }) : panel(title, win.view(text, Math.max(6, Math.floor(tui.rows / 2) - 4)), tui.width, opts));
  render.scroll = d => !collapsed[group] && win.scroll(d);

  if(!tui?.active) return void inKind(kind, () => console.log(render()));

  /* a live panel: drawn again at the new width when the side pane opens or the terminal resizes */
  const id = tui.openPanel(render(), kind);
  tui.onPanelRender(id, render);
  tui.onPanelClick?.(id, panelClick(n));
}

/**
 * the log of a long local-model job (/brief): one pane titled `title`, a line per step (a file condensed, an explore
 * round) streamed into it, without the "brief: " prefix. The running step's line ends in a bar that fills by an
 * estimate (lib/tui/fluent-progress.js) and freezes into a plain line when the step ends. Outside the TUI the
 * lines are printed. `onStep` and `add` go to briefFrom, buildBrief, exploreProject; `close()` freezes the last line.
 */
export function stepLog(title) {
  const { tui } = runtime;
  const est = new Estimator({ rate: 400 });
  const lines = []; /* finished lines */
  let running = null; /* the text of the running step */
  let pane = null;
  let timer = null;
  const strip = t => String(t).replace(/^brief:\s*/, "");

  const body = () => [...lines.map(logLine), ...(running !== null ? [barLine(running, est, Math.max(20, tui.width - 8), ARROWS)] : [])].join("\n");

  const paint = () => {
    if(!tui?.active) return;
    if(pane) pane.update(title, body());
    else pane = livePanel(title, body(), { tail: true });
  };

  const freeze = () => {
    clearTimeout(timer);
    timer = null;
    if(running === null) return;
    est.end();
    lines.push(running);
    running = null;
  };

  return {
    /** a plain line */
    add(text) {
      lines.push(strip(text));
      if(tui?.active) paint();
      else console.log(logLine(text));
    },

    onStep(ev) {
      freeze();
      if(ev.type === "end") return void paint();

      running = strip(ev.text);
      est.begin(ev.weight);
      if(!tui?.active) return void console.log(logLine(ev.text));

      paint();
      timer = setTimeout(function tick() {
        paint();
        timer = setTimeout(tick, 250);
      }, 250);
    },

    close() {
      freeze();
      paint();
      if(pane) flushLive();
    },
  };
}

/* in the TUI the output of a report command becomes one panel, control
   clients get the plain text as before */
/* `reply` when its output goes to the control client that sent the line alone */
/* these ask a model and run long: capturing them would swallow what commands
   beside them print, so they show as typed ones do */
const ASKS_MODEL = /^\/(brief(?!\s+(show|copy|save))|compact|handoff)(\s|$)|^\/(report|export|triage)\s(.*\s)?by=/;
const repliesTo = (prompt, reply) => (reply && prompt.startsWith("/") && !isTurn(prompt) && !ASKS_MODEL.test(prompt) && !/^\/restart\b/.test(prompt) ? reply : null);

/* run a line; while a client's command is in flight runtime.remote counts
 * it, and no command opens a form, pager or panel at the terminal.
 */
async function asClient(mine, run) {
  if(!mine) return run();
  runtime.remote = (runtime.remote | 0) + 1;
  try {
    return await run();
  } finally {
    runtime.remote--;
  }
}

export const reportLine = async (line, reply, run = runLine) => {
  const { control, gateway, tui } = runtime;
  const prompt = line.trim();
  const name = /^\/[a-z-]+/.exec(prompt)?.[0];
  const mine = repliesTo(prompt, reply);
  /* a command that reports to the sender later (/image) takes it from here, before its first await */
  const start = () => {
    runtime.lineReply = mine;
    try {
      return run(line);
    } finally {
      runtime.lineReply = null;
    }
  };
  /* with to= a model runs: capturing would swallow its stream */
  if(takeTo(prompt).to !== null || (!mine && (!tui?.active || !isReport(prompt)))) return start();

  /* /gateway views run in the background for the terminal: no waiting for the gateway, no captured stdout (a streamed reply would be swallowed) */
  if(name === "/gateway" && gateway?.enabled) {
    const [what = "usage", ...rest] = prompt.slice("/gateway".length).trim().split(/\s+/).filter(Boolean);
    const make = what !== "login" && what !== "status" && gatewayView(what, rest);
    if(make) return backgroundReport(prompt, async () => make(), mine);
  }

  const puts = stdout.puts;
  let text = "";

  stdout.puts = s => ((text += s), true);
  runtime.capturing = true;
  try {
    await asClient(mine, start);
  } finally {
    stdout.puts = puts;
    runtime.capturing = false;
  }

  emitReport(prompt, text, mine);
};

/* the panel of a report command: control clients, the web (mirrorPanel), the kept list and the TUI */
function emitReport(prompt, text, reply) {
  const { control, tui } = runtime;

  if(!text.trim()) return;
  if(reply) {
    reply({ type: "output", text: stripAnsi(text) });
    if(isReport(prompt)) reply({ type: "activity", phase: "panel", ...panelEvent(prompt, text, 0) });
    return;
  }
  control?.output(stripAnsi(text));
  mirrorPanel(prompt, text);

  text = formatOutput(text, tui.width - 4);
  const n = keepPanel(prompt, text);
  const win = lineWindow({ n });
  const render = width => reportPanel(prompt.length > 40 ? prompt.slice(0, 39) + "…" : prompt, win.view(text, Math.max(6, tui.rows - 12)), width);
  render.scroll = d => win.scroll(d);
  tui.onPanelRender(tui.openPanel(render(tui.width)), render);
}

/* a report command that runs while a turn streams (/queue list, /status): the same panel, but only what the
   command prints before its first await is captured; the stream shares stdout.puts and must not be swallowed */
export function reportBusy(line, run = runLine, reply) {
  const { tui } = runtime;
  const prompt = line.trim();

  const mine = repliesTo(prompt, reply);
  if(!mine && (!tui?.active || !isReport(prompt))) return run(line);
  const puts = stdout.puts;
  let text = "";
  let done;

  stdout.puts = s => ((text += s), true);
  runtime.capturing = true;
  try {
    done = asClient(mine, () => run(line));
  } finally {
    stdout.puts = puts;
    runtime.capturing = false;
  }
  emitReport(prompt, text, mine);
  return done;
}

const taskRows = (task, width) => paintMarks(wrapTask(relPaths(task, true), width - 2, Infinity), `\x1b[22;${fgSgr(FILE).slice(2, -1)}m`, "\x1b[39;2m").map(l => `  \x1b[2m${l}\x1b[0m`);

/* the running sub-agents, shown beside the planners at the top of the status pane */
export function runningAgentLines(width = 40, now = Date.now()) {
  if(!runtime.subAgents?.size) return [];

  const out = [head("☍", "sub-agents")];

  for(const { id, kind, task, model, t0 } of runtime.subAgents.values()) {
    out.push(
      `${agentChip(id)} \x1b[2m${model || kind}\x1b[0m`,
      `  ${fgSgr(OK)}● running\x1b[0m \x1b[38;2;251;191;36m${fmtMs(now - t0)}\x1b[0m \x1b[2m${kind}\x1b[0m`,
      ...taskRows(task, width),
    );
  }

  return [...out, ""];
}

/* the finished background sub-agents for the status pane, newest 5 */
export function subAgentLines(kv, width = 40) {
  const rows = bgAgents.list().filter(r => r.state !== "running");
  if(!rows.length) return [];

  const out = ["", head("☍", "finished sub-agents")];

  for(const r of rows.slice(-5).reverse()) {
    const state = r.ok ? `${fgSgr(OK)}✓ done\x1b[0m` : `${fgSgr(ERROR)}✗ failed\x1b[0m`;
    out.push(`${agentChip(r.id)} \x1b[2m${r.kind}\x1b[0m ${state} \x1b[38;2;251;191;36m${fmtMs(r.ms)}\x1b[0m`, ...taskRows(r.task, width));
  }

  if(rows.length > 5) out.push(`\x1b[2m(${rows.length - 5} older: /agents)\x1b[0m`);
  return out;
}

/** the routing block of the status and quota panes: where the next request goes, and the queue behind it */
export function routingLines(width) {
  const { routeQueue, statsRef } = runtime;
  const rq = routeQueue;
  if(!rq) return [];

  const grey = s => `\x1b[2m${s}\x1b[0m`;
  const kv = (k, v) => `\x1b[38;2;156;163;175m${k.padEnd(10)}\x1b[0m ${v}`;
  const out = [head("🧭", "routing")];
  const paint = routePainter({ requested: rq.model });
  const pinned = /^auto(:|$)/.test(rq.model) ? undefined : rq.model;

  /* a name too long for the pane goes on in the next row, nothing is cut off */
  const put = (key, text) => wrapAt(text, Math.max(12, width - 11), 2).forEach((l, i) => out.push(kv(i ? "" : key, l)));

  put("model", `${paint(rq.model)}${rq.route ? ` → ${paint(rq.route.routedVia)}${statsRef?.last() ? "" : grey(" (expected)")}` : grey(" (the gateway picks per request)")}`);
  rq.queue.forEach((x, i) =>
    put(
      i === 0 ? "queue" : "",
      `${grey(`${i + 1}`)} ${paint(x.name ?? x.id, Infinity, x.model ?? pinned)} ${x.q ? quotaMark(x.q) : ""}${x.state === "limited" ? " \x1b[33m⏸ limited\x1b[0m" : ""}`.trimEnd(),
    ),
  );
  if(!rq.queue.length) out.push(kv("queue", grey("(nothing known yet)")));
  out.push("");

  return out;
}

/** a live panel's state: sent at most every 250 ms (the latest wins), kept when the turn is idle */
export function mirrorLive(id, title, text, kind) {
  const { control } = runtime;
  const ev = panelEvent(title, text, kind, id);
  const sending = livePending.has(id) && livePending.get(id).sending;
  livePending.set(id, { ev, sending });
  if(sending) return;

  livePending.get(id).sending = true;
  setTimeout(() => {
    const e = livePending.get(id);
    if(!e) return;
    e.sending = false;
    control?.activity("panel", e.ev);
  }, 250);
  control?.activity("panel", ev);
}

/** writes the live panels' last states to the journal (the turn is over) */
export function flushLive() {
  const { control, journal } = runtime;
  for(const [id, e] of livePending) {
    control?.activity("panel", e.ev);
    journal?.add(e.ev);
  }
  livePending.clear();
  control?.endLive();
}

/** a finished panel: sent and kept */
export function mirrorPanel(title, text, kind = 0) {
  const { control, journal } = runtime;
  const ev = panelEvent(title, text, kind);
  control?.activity("panel", ev);
  journal?.add(ev);
}

/** what is left of a model: a limit that is on now (with its end), or the share of its monthly token budget */
export function leftCell(id, now = Date.now()) {
  const { availability, gatewayRef } = runtime;
  const e = availability?.byModel.get(id);
  if(e?.blocked) return fgHex(ERROR, `⏸ ${kindsText(e)}${e.until != null ? `, back in ${fmtAgo(Math.max(0, e.until - now))}` : ""}`);
  if(e?.until != null) return fgHex(WARN, `◔ cooling, ${fmtAgo(Math.max(0, e.until - now))}`);

  const i = modelInfo(id, gatewayRef);
  if(i.budget > 0) {
    const left = Math.max(0, 1 - i.used / i.budget);
    return fgHex(
      left > 0.3 ? OK : left > 0.1 ? WARN : ERROR,
      `${fgHex(WARN, `${Math.round(left * 100)}%`)}${"\x1b[38;2;" + (left > 0.3 ? "74;222;128" : left > 0.1 ? "251;191;36" : "248;113;113") + "m"} tokens left (${fmtNum(Math.max(0, i.budget - i.used))})`,
    );
  }
  return dim("no token cap known");
}

export function paneSoon() {
  const { tui } = runtime;
  if(!tui || runtime.paneTimer) return;

  const wait = runtime.paneAt + (phase.name === "waiting" ? PANE_WAIT_MS : PANE_MS) - Date.now();
  const run = () => {
    runtime.paneTimer = null;
    runtime.paneAt = Date.now();
    tui?.drawPane();
  };

  if(wait <= 0) run();
  else runtime.paneTimer = setTimeout(run, wait);
}

export function setMode(mode) {
  const { control, opts, tui } = runtime;
  opts.mode = mode;
  control?.update({ mode });
  tui?.drawStatus();
}

/* the banner as a live panel: drawn again at the new width when the side pane opens or the terminal resizes */
export function showBanner() {
  const { aboutRows, tui } = runtime;
  const id = tui.openPanel(banner(aboutRows(), TIPS, tui.width));
  tui.onPanelWidth(id, w => banner(aboutRows(), TIPS, w));
  console.log("");
}
