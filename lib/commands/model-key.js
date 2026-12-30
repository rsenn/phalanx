/**
 * /model key:ID[,key:ID...]: the models reachable through those gateway keys are listed and the selection of models
 * (the model list, /model NAME, the next model after a skip, the standby, the takeover, the exploration) is
 * restricted to them; key:off lifts it. The gateway picks the key of a request itself, so this restricts which
 * models are chosen, not which key of a platform serves them (shared says where another key could).
 */

import { mayFailover } from '../failover/failover-mask.js';
import { loadKeyData, parseKeyScope, resolveKeyScope, modelsOfKeys, modelInfo } from '../gateway/key-models.js';
import { loadAvailability, kindsText } from '../gateway/availability.js';
import { fitTable, fmtNum } from '../session/usage-stats.js';
import { isTransientProbe, probeBrief } from '../gateway/exploration.js';
import { rateOf, ratingCell, sortByRating, modelStrength } from '../gateway/rating.js';
import { note, waveNote, pctCell } from '../look.js';
import { dim, red } from '../ansi.js';
import { updateCtxWindow } from './gateway.js';
import { emit } from '../events.js';
import { livePanel } from '../tui/session-ui.js';
import { makeExploreClient } from '../clients/make-client.js';
import { runtime } from '../session/runtime.js';
import { exploreOrder, diagnoseModel, exploreEvent, explored } from '../gateway/explore-run.js';
import { keyScope, skippedModels, inKeyScope, modelName } from '../gateway/state.js';
import { panelInner } from '../session/state.js';

export async function keyScopeCommand(arg) {
  const { client, control, exploration, gateway, opts, repl, tui } = runtime;
  if(!gateway?.hasLimits || gateway.isBridge) return void console.log(red("error: this needs a gateway with a dashboard session: /gateway login"));

  const p = arg === "key" ? { show: true } : parseKeyScope(arg);
  if(p.error) return void console.log(red(`error: ${p.error}`));

  if(p.show)
    return void console.log(
      keyScope.models
        ? note(`the model selection is restricted to the keys ${keyScope.label}: ${keyScope.models.size} models (/model key:off lifts it, /model list shows them)`)
        : note("no key restriction: /model key:ID,key:ID restricts the models to those of gateway keys (/gateway keys lists the ids)"),
    );

  if(p.off) {
    keyScope.ids = [];
    keyScope.label = "";
    keyScope.models = null;
    tui?.drawStatus();
    return void console.log(note("key restriction lifted: every model of the gateway can be chosen again"));
  }

  const data = await loadKeyData(gateway);
  runtime.keyIdsCache = data.keys.map(k => k.id);
  const scope = resolveKeyScope(p, data);
  if(scope.error) return void console.log(red(`error: ${scope.error}`));
  const set = modelsOfKeys(data, scope.ids, scope.masks);

  if(set.missing.length) return void console.log(red(`error: no such key: ${set.missing.join(", ")} (/gateway keys lists the ids)`));
  if(!set.ids.size) return void console.log(red(`error: the keys ${scope.label} reach no model (disabled, or every model is outside their scope or the mask)`));

  runtime.availability = await loadAvailability(gateway, { fresh: true }).catch(() => runtime.availability);
  keyScope.ids = scope.ids;
  keyScope.label = scope.label;
  keyScope.models = set.ids;
  tui?.drawStatus();

  const rows = [...set.models]
    .map(([id, rs]) => ({ id, rs, e: runtime.availability?.byModel.get(id), tier: modelStrength(id, runtime.availability?.byModel.get(id)?.intelligence) }))
    .sort((a, b) => a.tier.tier - b.tier.tier || a.id.localeCompare(b.id));
  const width = tui?.active ? tui.width - 5 : 0;
  const flag = r => (r.e?.blocked ? `\x1b[33m⏸ ${kindsText(r.e)}\x1b[0m` : "\x1b[32m✔\x1b[0m");
  console.log(
    `${waveNote(`${rows.length} models reachable through key${scope.ids.length > 1 ? "s" : ""} ${scope.label}`)}\n${fitTable(
        width,
        () => [
          ["model", "via", "keys", "strength", "now", "probe"],
          ...rows.map(r => [
            r.id,
            r.rs
              .map(x => x.platform)
              .filter((v, i, a) => a.indexOf(v) === i)
              .join(","),
            [...new Set(r.rs.flatMap(x => x.keyIds))].join(","),
            r.tier.label,
            flag(r),
            probeBrief(exploration, r.id),
          ]),
        ],
        0,
      )}`,
  );
  for(const s of set.shared) console.log(note(`${s.platform}: ${s.others} other enabled key${s.others > 1 ? "s" : ""} can serve its requests, too - the gateway picks the key itself`, "warn"));

  /* the model in use (auto included) is outside the set: the best usable one of it takes over */
  if(!set.ids.has(opts.model)) {
    const best = rows.find(r => mayFailover(opts, r.id) && !r.e?.blocked && !(skippedModels.get(r.id)?.until > Date.now()));
    if(!best) return void console.log(note(`every model of these keys is limited right now, ${opts.model} stays (and is outside the selection)`, "warn"));

    opts.model = best.id;
    client.model = best.id;
    repl.setPromptName?.(best.id);
    control?.update({ model: best.id });
    await updateCtxWindow?.();
    tui?.drawStatus();
    console.log(note(`model: ${best.id}, the strongest usable model of these keys (the conversation is kept)`));
  }
}

/* /model likely [N]: draw the "likely routes" list again.
 *
 *   string  arg  'likely' or 'likely 20', N rows instead of 8
 */
export async function likelyCommand(arg) {
  const n = arg.slice("likely".length).trim();
  if(n && !/^[1-9]\d*$/.test(n)) return void console.log(red("usage: /model likely [N]"));

  const { gateway } = runtime;
  if(!gateway?.enabled || gateway.isBridge) return void console.log(note("likely routes need a freellmapi gateway", "warn"));

  await showLikelyRoutes(n ? Number(n) : 8, { startup: false });
}

/**
 * the startup list: the routes the harness is likely to use, best rating first, with what is known about each (the
 * cached verdict of the exploration, its latency, tools, context, the monthly token budget). The best ones that were
 * never probed are probed in the background and the list is filled in as the answers come.
 */
export async function showLikelyRoutes(limit = 8, { startup = true } = {}) {
  const { deepFor, exploration, gateway, gatewayRef, ratings, tui } = runtime;
  if(gateway.hasLimits && !runtime.availability) runtime.availability = await loadAvailability(gateway).catch(() => runtime.availability);
  await gateway.models().catch(() => null);

  const pool = runtime.availability
    ? [...runtime.availability.byModel].filter(([id, e]) => !e.blocked && !e.permanent && e.status !== "needsKey").map(([id]) => id)
    : gateway
        .modelsCached()
        .filter(m => (m.execution_status ?? "ready") === "ready")
        .map(m => m.id);
  /* the best rated usable ones; a model whose probe failed (busy, gone, no key, ...) is not a likely route, and drops out of the list when its probe fails */
  const picks = () =>
    sortByRating(
      pool
        .filter(id => id !== "auto" && id !== "fusion" && !id.startsWith("auto:") && inKeyScope(id))
        .filter(id => {
          const e = exploration.get(id);
          return !(e && e.ok === false && exploration.fresh(id));
        }),
    ).slice(0, limit);
  let ids = picks();

  if(!ids.length) return void console.log(note("no usable model route yet - /gateway providers shows what the gateway has", "warn"));

  const text = () => {
    ids = picks();
    return fitTable(
      panelInner(),
      bar => [
        ["rate", "model", "route", "probe", "context", "month tokens"].map(h => `\x1b[1m${h}\x1b[0m`),
        ...ids.map(id => {
          const i = modelInfo(id, gatewayRef);
          const e = runtime.availability?.byModel.get(id);
          return [ratingCell(rateOf(id)), modelName(id), (e?.platforms ?? []).join(",") || "-", probeBrief(exploration, id), i.ctx ? fmtNum(i.ctx) : "-", i.budget > 0 ? pctCell(i.used / i.budget, bar) : "-"];
        }),
      ],
      [2, 3, 1],
      [5, 4],
    );
  };

  const todo = ids.filter(id => !exploration.fresh(id) || exploration.needsDeep(id)).slice(0, 6);
  const title = () => `likely routes · ${ids.length} best rated${todo.length && exploration.pending.size ? ` · probing ${exploration.pending.size}` : ""}`;
  const foot = dim("✔ verified · ◌ probing · · not probed yet · a model whose probe failed is left out, /model health tells why · /model next chooses");

  const pane = tui?.active && !runtime.remote ? livePanel(title(), `${text()}\n${foot}`, { type: "info" }) : null;
  if(!pane) console.log(`${waveNote(title())}\n${text()}\n${foot}`);
  const refresh = () => pane?.update(title(), `${text()}\n${foot}`);

  if(todo.length) {
    const tools = {};
    for(const m of gateway.modelsCached()) if(typeof m.capabilities?.tools === "boolean") tools[m.id] = m.capabilities.tools;
    /* 0: all of them are being probed already */
    const started = exploration.run(todo, makeExploreClient, {
      ...exploreOrder(),
      tools,
      deep: deepFor(ids),
      diagnose: diagnoseModel,
      onEvent: exploreEvent,
      onResult: (id, r) => {
        ratings?.recordProbe(id, { ok: r.ok, toolOk: r.toolOk, systemOk: r.systemOk, latencyMs: r.latencyMs ?? r.ms, deep: r.deep, transient: isTransientProbe(r) });
        explored(id, r, true);
        refresh();
      },
      onDone: ({ explored: n, usable }) => {
        runtime.exploreLanes = [];
        emit("explore", `${startup ? "startup " : ""}exploration finished: ${usable} of ${n} models usable`, usable ? "good" : "warn");
        refresh();
      },
    });
    if(started) emit("explore", `${started} likely routes are probed in the background`);
    refresh();
  }
}
