import { splitSpec, capsOk } from '../gateway/capabilities.js';
import { ttyGetWinSize } from 'quickjs:os';
import { fitTable } from '../session/usage-stats.js';
import { deepBudget } from '../gateway/probe-context.js';
import { costText, Exploration, probeCells } from '../gateway/exploration.js';
import { modelInfo } from '../gateway/key-models.js';
import { emit } from '../events.js';
import { Ratings, rateOf, ratingCell, sortByRating } from '../gateway/rating.js';
import { loadAvailability } from '../gateway/availability.js';
import { modelStatusTable } from '../gateway/model-status.js';
import { fgHex } from '../tui/rawcolor.js';
import { note, card } from '../look.js';
import { dim, red } from '../ansi.js';
import { ACCENT, ARROWS, SPENT } from '../palette.js';
import { runtime } from '../session/runtime.js';
import { explored, diagnoseModel, exploreEvent, exploreOrder, refreshExplored } from '../gateway/explore-run.js';
import { backgroundReport } from './run-line.js';
import { bold, inKeysOnly, strengthColor, tierOf, inKeyScope } from '../gateway/state.js';
import { makeExploreClient } from '../clients/make-client.js';
import { panelInner } from '../session/state.js';
import { noKeyPlan, keySetup } from '../gateway/key-setup.js';
import { parseCount } from '../count-arg.js';

/* /model explore [tier=0] [workers=N] PATTERN..: probe the ready
 * models that match again, update their ratings, then rank them.
 *
 *   string  arg  the whole argument, starting with `explore`
 */
export async function modelExplore(arg) {
  const { gateway, gatewayRef, tui } = runtime;
  const rawWords = arg.slice(7).trim().split(/[\s,]+/).filter(Boolean);
  /* options: tier=0 (no context probe), workers=N (models asked at once) */
  const dashed = rawWords.find(w => w.startsWith("--"));
  if(dashed) return void console.log(note(`/model explore takes tier=0 and workers=N, not ${dashed}`));
  const tier0 = rawWords.includes("tier=0");
  const asked = rawWords.find(w => w.startsWith("workers="));
  const workers = asked ? Math.max(1, Math.min(8, parseCount(asked.slice(8)) || 2)) : 2;
  /* `+cap -cap` words narrow what the patterns match; alone they match every model */
  const spec = splitSpec(rawWords.filter(w => !/^(tier|workers)=/.test(w)).join(" "), "");
  if(spec.error) return void console.log(red(`error: ${spec.error}`));
  const filtered = spec.need.length + spec.not.length > 0;
  const words = spec.name ? spec.name.split(" ") : filtered ? ["*"] : [];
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
        "usage: /model explore [tier=0] [workers=N] PATTERN [PATTERN..] - e.g. /model explore nemotron* (a glob with *, else a part of the name); probes the READY models that match again, updates their ratings",
      ),
    );
  const av = await loadAvailability(gatewayRef);
  if(!av) return void console.log("No dashboard session. Cannot explore.");
  runtime.exploration ??= new Exploration(gatewayRef.origin);
  runtime.ratings ??= new Ratings(gatewayRef.origin);

  const hits = [...av.byModel].filter(([id]) => id !== "auto" && id !== "fusion" && !id.startsWith("auto:") && inKeysOnly(id) && pats.some(r => r.test(id)) && capsOk(id, spec));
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

/* /model health: explore the ready models in the background and show
 * the status table (a pager with a selection in the TUI).
 */
export async function modelHealth() {
  const { deepFor, gateway, gatewayRef, repl, tui } = runtime;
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
              actions: { "\r": ["use", "use as model list; NO_KEY rows ask for the key"], "+": ["key", "add a key (NO_KEY rows)"], e: ["explore", "explore"] },
              onAction: (name, ids) => healthAction(name, ids, av),
            },
          }
        : {},
    );
  } else {
    console.log(table);
  }
  return;
}

/* an action of the /model health chooser on the selected ids.
 *
 *   string    name  'use' | 'key' | 'explore'
 *   string[]  ids   marked rows, else the focused one
 *   object    av    availability the table was made from
 *
 * NO_KEY rows (Enter or k) ask once per provider for its key; the rest
 * goes on as before (use: /model IDS, explore: the READY ones only).
 */
async function healthAction(name, ids, av) {
  const { gatewayRef, repl } = runtime;
  const plan = noKeyPlan(av, ids);
  const needKey = name !== "explore" && (plan.platforms.size || plan.orphans.length);

  if(needKey) {
    if(plan.orphans.length) console.log(note(`no provider known for ${plan.orphans.join(", ")}: /gateway providers`));
    if(plan.platforms.size) {
      const r = await keySetup({
        gateway: gatewayRef,
        plan,
        ask: t => repl.askSecret(t),
        reload: () => loadAvailability(gatewayRef, { fresh: true }),
        log: l => console.log(note(l)),
      });
      for(const [p, why] of r.failed) console.log(fgHex(SPENT, `key for ${p} not added: ${why}`));
      if(r.skipped.length) console.log(note(`skipped: ${r.skipped.join(", ")}`));
      if(r.added.length) console.log(note(`${r.added.join(", ")}: key stored; /model health shows the rows again`));
    }
  }
  const rest = needKey ? plan.usable : ids;
  if(name === "key" && !needKey) return void console.log(note("no NO_KEY row selected: nothing to add a key for"));
  if(name === "key" || !rest.length) return;
  repl.restoreQueue([name === "explore" ? `/model explore ${rest.join(" ")}` : `/model ${rest.join(",")}`]);
}
