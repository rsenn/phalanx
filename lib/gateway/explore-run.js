import { quotaNote } from './availability.js';
import { fmtMs } from '../session/usage-stats.js';
import { emit } from '../events.js';
import { dim } from '../ansi.js';
import { oneLine } from '../tui/abbreviate.js';
import { mirrorLive, paneSoon } from '../tui/session-ui.js';
import { toView, views } from '../tui/views.js';
import { isTransientProbe } from './exploration.js';
import { considerTakeover } from '../failover/takeover.js';
import { fgHex } from '../tui/rawcolor.js';
import { note, card, panel } from '../look.js';
import { ACCENT, CYAN, ERROR, FUCHSIA, SHELL_STRING, WARN } from '../palette.js';
import { runCommand } from '../run-command.js';
import { diagnose } from '../agent/diagnose.js';
import { makeExploreClient } from '../clients/make-client.js';
import { loadRouteQueue } from './route-queue.js';
import { exploreOrder as exploreOrderOf, servedIds } from '../tui/transcript-text.js';
import { catalogId } from './key-models.js';
import { readUsage } from '../session/persist.js';
import { rateOf } from './rating.js';
import { runtime } from '../session/runtime.js';
import { bold, inKeyScope, standby, standbyReady, strengthColor, tierOf } from './state.js';
import { userMessage } from '../data/message.js';

export function exploreEvent(n, id, ev) {
  const { exploreLanes, tui } = runtime;
  paneSoon(); /* the status pane shows the exploration progress */
  if(ev.type === "start") emit("explore", `worker ${n + 1} asks ${id} (${ev.queued} more queued)`);
  else if(ev.type === "done") {
    const r = ev.result;
    emit(
      "explore",
      r.ok
        ? `${id} is usable${quotaNote(id)}: ${fmtMs(r.latencyMs ?? r.ms)}, ${r.toolOk ? "calls tools" : "no tool calls"}${r.deep ? `, ${Math.round(r.deep.tokens / 1000)}k context ${r.deep.ok ? "ok" : r.deep.transient ? "not tested (provider busy)" : "failed"}` : ""}`
        : r.diagnosis
          ? `${id} failed, diagnosed: ${r.diagnosis.cause} - ${r.diagnosis.detail}`
          : `${id} failed: ${String(r.error ?? "no answer").slice(0, 100)}`,
      r.ok ? "good" : "warn",
    );
  }

  if(!tui?.active) return;

  const L = (exploreLanes[n] ??= { pane: null, lines: [], history: [], count: 0 });
  const title = id ? `⌕ exploration · worker ${n + 1} · ${id}` : `⌕ exploration · worker ${n + 1} · idle after ${ev.count} model${ev.count === 1 ? "" : "s"}`;

  if(ev.type === "start") L.lines = [dim(`${ev.queued} more queued`)];
  else if(ev.type === "step") {
    if(ev.kind === "ask") L.lines.push(`\x1b[33m↑ ${ev.step}:\x1b[0m ${dim(oneLine(ev.text))}`);
    else if(ev.kind === "known") L.lines.push(`${dim(`⌁ ${ev.step}:`)} ${oneLine(ev.text)}`);
    else L.lines.push(`\x1b[${ev.ok === false ? 31 : 32}m↓\x1b[0m ${oneLine(ev.text) || dim("(empty)")} ${dim(fmtMs(ev.ms))}`);
  } else if(ev.type === "done") {
    const r = ev.result;
    L.lines.push(
      r.ok
        ? `\x1b[32m✔ usable\x1b[0m ${fmtMs(r.latencyMs ?? r.ms)}${r.toolOk ? ", calls tools" : ", no tool calls"}${r.deep ? ` · ${Math.round(r.deep.tokens / 1000)}k context: ${r.deep.ok ? `3/3 facts${r.deep.tps ? `, ${r.deep.tps} tok/s` : ""}` : oneLine(r.deep.error ?? `${r.deep.recall}/3 facts`, 50)}` : ""}`
        : `\x1b[31m✗ ${oneLine(r.error, 100)}\x1b[0m`,
    );
    L.history.push(`${r.ok ? "✔" : "✗"} ${id}`);
    L.count++;
  }

  const body =
    [...(L.history.length > (ev.type === "done" ? 1 : 0) ? [dim(L.history.slice(ev.type === "done" ? -5 : -4, ev.type === "done" ? -1 : undefined).join("  "))] : []), ...L.lines.slice(-14)].join(
      "\n",
    ) || dim("starting");
  const key = `explore-${n}`,
    show = (t, b) => {
      views.status.set(key, width => panel(t, b, width, { type: "info" }));
      mirrorLive(key, t, b, 1);
    };

  L.pane ??= { update: show, close: () => views.status.remove(key) };
  L.pane.update(title, body);
}

/**
 * the async exploration found out about a model: say so in the log when it answers, and put it in the
 * standby slot when that is empty (the probe has warmed it up already)
 */
export function explored(id, r, quiet = false) {
  const { currentIds, ratings, tui } = runtime;
  if(!quiet) ratings?.recordProbe(id, { ok: r.ok, toolOk: r.toolOk, systemOk: r.systemOk, latencyMs: r.latencyMs ?? r.ms, deep: r.deep, transient: isTransientProbe(r) });
  tui?.drawStatus();
  if(!r.ok) return;

  const takeStandby = inKeyScope(id) && standby.on && !standby.busy && !standbyReady() && r.toolOk && !currentIds().includes(id) && !standby.bad.has(id);
  if(takeStandby) {
    Object.assign(standby, { id, name: id, state: "ready", ms: r.ms, toolOk: r.toolOk, servedBy: r.servedBy ?? "", error: "", at: Date.now() });
    emit('standby', `standby: ${id} ready`, 'info'); /* G1: standby filled by a warm probe */
  }

  /* a model that answered but failed the deep context test is a failure: it shows in the verbose view only (the explore event says so) */
  const ctxLost = r.deep && !r.deep.ok && !r.deep.transient;
  if((!quiet || takeStandby) && !ctxLost)
    toView(
      "status",
      card(
        "🔎",
        `probe: ${bold(fgHex(strengthColor(tierOf(id)), id))} ${quiet ? "is usable" : "responds"} in ${fgHex(WARN, fmtMs(r.latencyMs ?? r.ms))}, ${r.toolOk ? fgHex(SHELL_STRING, "✔ calls tools") : fgHex(ERROR, "✘ no tool calls")}${r.deep ? `, ${r.deep.ok ? fgHex(CYAN, `🧬 ${Math.round(r.deep.tokens / 1000)}k context holds`) : r.deep.transient ? fgHex(WARN, `⏳ ${Math.round(r.deep.tokens / 1000)}k context not tested (provider busy)`) : fgHex(FUCHSIA, `💥 ${Math.round(r.deep.tokens / 1000)}k context lost`)}` : ""}${quiet ? "" : dim(" - warm")}${takeStandby ? `, ${fgHex(ACCENT, "now the standby")}` : ""}`,
        [],
        ACCENT,
      ),
    );
  if(takeStandby) tui?.drawStatus();

  considerTakeover(id, { ...r, ms: r.latencyMs ?? r.ms }).catch(e => toView("status", note(`takeover: ${String(e.message).split("\n")[0]}`, "warn")));
}

/**
 * what is known about the models that passed their prompts, found out without prompting any of them: the gateway
 * answers a TCP connect, the usage and quota it reports (availability) say whether the model is limited, and the
 * requests of this session served by it. Models usable now go through explored() again (standby slot, takeover).
 */
export async function refreshExplored(av, { notify = true } = {}) {
  const { agent, exploration, gateway } = runtime;
  if(!exploration || !gateway?.origin) return;

  const m = /^https?:\/\/([^/:]+)(?::(\d+))?/.exec(gateway.origin);
  const port = m ? (m[2] ?? (gateway.origin.startsWith("https") ? 443 : 80)) : null;
  const reachable = m ? (await runCommand(`timeout 2 bash -c 'exec 3<>/dev/tcp/${m[1]}/${port}'`, { timeoutMs: 4000 }).catch(() => ({ status: 1 }))).status === 0 : undefined;

  const served = new Map();
  for(const r of agent.stats.records) if(!r.error && r.at) for (const n of [r.model, r.routedVia?.slice((r.platform?.length ?? -1) + 1)]) if (n) served.set(n, { at: r.at, ms: r.ms });

  const now = Date.now();
  const live = {};
  for(const [id, e] of av?.byModel ?? [])
    if(exploration.verified(id)) live[id] = { at: now, reachable, blocked: !!e.blocked, kinds: e.kinds, until: e.until ?? null, servedAt: served.get(id)?.at, servedMs: served.get(id)?.ms };

  exploration.setLive(live);
  if(notify) for(const [id, l] of Object.entries(live)) if (l.reachable !== false && !l.blocked && l.until == null) explored(id, exploration.get(id), true);
}

/* the live state of the verified models, every 2 minutes while the session is idle: no request to the gateway (the last availability and one TCP connect), no takeover or standby side effects */
export function watchLive() {
  const { availability, exploration, gateway, repl, tui } = runtime;
  setTimeout(async () => {
    try {
      if(exploration && gateway?.enabled && availability && !repl?.busy && !exploration.pending.size) {
        await refreshExplored(availability, { notify: false });
        tui?.drawStatus();
      }
    } catch(e) {
    } finally {
      watchLive();
    }
  }, 120000);
}

/** why a probe failed (lib/agent/diagnose.js): the error, the gateway's picture of the model, its provider and keys, one more try; run by the exploration worker */
export async function diagnoseModel(id, result) {
  const { availability, gateway } = runtime;
  const [keys, provs] = await Promise.all([
    gateway.api("/api/keys").catch(() => []),
    gateway
      .providers()
      .then(p => p.providers ?? [])
      .catch(() => []),
  ]);

  return diagnose({
    id,
    error: result.error,
    status: result.status,
    code: result.code,
    entry: availability?.byModel.get(id),
    keys: Array.isArray(keys) ? keys : [],
    providers: provs,
    retry: async () => {
      const c = makeExploreClient(id);
      const timer = setTimeout(() => c.abort(), 30000);
      try {
        const r = await c.chat([userMessage("Reply with the word OK.")], { max_tokens: 16 });
        return { ok: String(r.content ?? "").trim().length > 0 || !!r.toolCalls?.length };
      } catch(e) {
        return { ok: false, error: String(e.detail ?? e.message ?? e).split("\n")[0] };
      } finally {
        clearTimeout(timer);
        c.destroy();
      }
    },
  });
}

export async function refreshRouteQueue() {
  const { availability, gateway, opts, tui } = runtime;
  if(runtime.rqBusy || !gateway?.enabled || !gateway.hasLimits || gateway.isBridge || !availability) return;
  if(Date.now() - runtime.rqAt < 15e3 && runtime.routeQueue?.model === opts.model) return;
  runtime.rqBusy = true;

  try {
    runtime.routeQueue = await loadRouteQueue(gateway, availability, { model: opts.model });
    runtime.rqAt = Date.now();
    paneSoon();
    tui?.drawStatus();
  } catch(e) {
  } finally {
    runtime.rqBusy = false;
  }
}

/**
 * options that make an exploration run sensible (lib/gateway/exploration.js): the platforms of a model, so a provider that just
 * rate-limited is not probed again at once, and the order, best rated first with the models that served a request in the
 * last 24 hours ahead of the rest
 */
export const exploreOrder = () => {
  const { availability, gatewayRef } = runtime;
  let served = new Set();
  try {
    served = servedIds(readUsage({ origin: gatewayRef?.enabled ? gatewayRef.origin : undefined, sinceMs: Date.now() - 86400e3 }), catalogId);
  } catch(e) {}
  /* seed: other facts in every run's tier 1 probe, so a provider that caches prompts cannot answer from an earlier one */
  return { ...exploreOrderOf({ served, platformsOf: id => availability?.byModel.get(id)?.platforms ?? [], rateOf }), seed: Date.now() };
};
