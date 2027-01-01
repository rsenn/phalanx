import { capsOk } from '../gateway/capabilities.js';
import { GatewaySelector, matchesSelector, noTools } from '../gateway/selector.js';
import { mayFailover } from '../failover/failover-mask.js';
import { skipNote } from '../failover/failover.js';
import { emit } from '../events.js';
import { rateOf } from '../gateway/rating.js';
import { loadAvailability, untilText } from '../gateway/availability.js';
import { note, waveNote } from '../look.js';
import { piped, dim, red } from '../ansi.js';
import { isExhaustedError, isUpstreamFailure } from '../failover/gateway-errors.js';
import { runtime } from '../session/runtime.js';
import { getFilteredModels, likelyModels, modelName, standby, standbyReady, cleanupSkips, exhaustedPlatforms, hopText, servedVia, skippedModels, requestWindow, modelScope } from '../gateway/state.js';
import { SKIP_COOLDOWN_MS, skipModel, skipModels } from '../gateway/model-pick.js';
import { unskipModels } from '../gateway/skips.js';
import { maskRe, skipMatches } from '../gateway/designator.js';
import { buildSelector } from './selector-build.js';
import { allModelNames } from '../clients/ollama-client.js';

/* a chooser title that says so when /model scope limits its rows.
 *
 *   'Switch to which model?' -> '... (limited to 4 models by /model scope)'
 */
export const scopedTitle = title => (modelScope.set ? `${title} (limited to ${modelScope.names.length} models by /model scope)` : title);

const BUILD = 'selector: build one (providers, models, +cap -cap)';

/* what marked or pinned rows run: ['a', 'b'] -> '/model a,b', pinned
 * '/model pin a,b'
 */
export const markedCommand = (names, pin) => `/model ${pin ? 'pin ' : ''}${names.join(',')}`;

/* /model next: choose among the models that are likely to work.
 *
 *
 *   object  client   the chat client, its model is set
 *   object  state    { known, remote } what the endpoint lists
 *   string  text     a selector that narrows the rows
 *
 *   returns  a /model command to run next (marked or pinned rows, or what
 *            the builder made), else undefined
 */
export async function modelNext(client, state, text = '') {
  const { control, gateway, opts, rememberModel, repl, standbyHook, tui } = runtime;
  const { known, remote } = state;
  if(gateway?.hasLimits && (!runtime.availability || Date.now() - runtime.availability.at > 5000)) runtime.availability = await loadAvailability(gateway).catch(() => runtime.availability);
  const fresh = gateway?.enabled ? await client.listModels().catch(() => remote) : remote;
  const sel = text ? GatewaySelector.parse(text) : null;
  if(sel?.error) return void console.log(red(`error: ${sel.error}`));
  const usable = getFilteredModels(known, fresh).filter(
    m => (!sel || matchesSelector(sel, m.name, { platformsOf: m => runtime.availability?.byModel?.get(m)?.platforms ?? null, partial: true })) && m.name !== opts.model && mayFailover(opts, m.name) && m.available && !m.limited?.blocked && m.status !== "exhausted" && !runtime.exploration?.spentUntil(m.name) && (m.tools !== false || noTools(opts)),
  );
  const cands = likelyModels(usable, 60, Date.now(), true, opts.requestReserve ?? 3);
  if(!cands.length) return void console.log(note("no model is rated well and verified enough to suggest: /model list shows them all", "warn"));

  const title = scopedTitle(sel ? `Switch to which model of ${text}?` : "Switch to which model?");
  const i = piped ? 0 : await repl.choose(title, [...cands.map(c => c.cells), BUILD, `none: stay on ${opts.model}`], { drop: [5, 3], markable: cands.length });
  if(typeof i === 'object') return markedCommand(i.marked.map(k => cands[k].name), i.pin);
  if(i === cands.length) return buildSelector({ names: known ?? [] });
  if(i < 0 || i > cands.length) return void console.log(note(`staying on ${opts.model}`));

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

/* skipMatches over a selector; a skip refuses an item that hits nothing, an
 * unskip (`every` false) lifts what there is: a cooldown may just have run out.
 * A skip is per model, so under providers it takes a model only when nobody
 * else serves it.
 *
 *   returns  { hit, kept } of all items, or { error }
 */
export function skipList(pattern, opts) {
  const { names, providers = new Set(), platformsOf = () => null, every } = opts;
  const sel = GatewaySelector.parse(pattern, { providers });
  if(sel.error) return sel;

  const models = sel.items.length ? sel.items.map(i => i.value.name) : ['*'];
  const mine = p => sel.scopes.some(q => maskRe(q).test(p));
  const hit = new Set(), kept = new Map();

  for(const item of models) {
    let found = 0;

    for(const n of skipMatches(item, { names }).hit) {
      if(!capsOk(n, { need: sel.filters.filter(f => f.value.op === '+').map(f => f.value.value), not: sel.filters.filter(f => f.value.op === '-').map(f => f.value.value) })) continue;

      const served = platformsOf(n) ?? [];
      const others = served.filter(p => !mine(p));

      if(!sel.scopes.length || (served.length && !others.length)) hit.add(n);
      else if(served.length > others.length) every ? kept.set(n, { name: n, others }) : hit.add(n);
      else continue;
      found++;
    }

    if(every && models.length > 1 && !found) return { error: `no model matches "${item}"` };
  }

  return { hit: [...hit], kept: [...kept.values()].filter(k => !hit.has(k.name)) };
}

/* /model skip|unskip [pattern]: skip the active or last routed model, or
 * every one matching the pattern, then move on to the next best.
 *
 *   string  arg
 *   object  client   the chat client, its model is set
 *   object  state    { known, remote } what the endpoint lists
 */
export async function modelSkip(arg, client, state) {
  const { agent, control, gateway, opts, rememberModel, repl, skipError, skipRetryMs, standbyHook } = runtime;
  const { known, remote } = state;
  const [verb, ...rest] = arg.split(/\s+/);
  const pattern = rest.join(" "); /* `a, b` is one list */
  const wasAuto = /^auto(:|$)/.test(opts.model);
  let target = pattern || (opts.model !== "auto" ? opts.model : (agent.stats.last()?.routedVia ?? agent.stats.last()?.model ?? "auto"));

  /* a gateway whose list could not be fetched has no names: the local Ollama
     list is not its list */
  const listed = opts.provider === "openai" ? (known ?? []) : known;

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

  /* a typed PATTERN is read as a designator, `kilo/qwen*` included (doc/15_DESIGNATORS.md) */
  let typed = null;
  if(pattern) {
    if(gateway?.hasLimits && !runtime.availability) runtime.availability = await loadAvailability(gateway).catch(() => null);
    const byModel = runtime.availability?.byModel;
    /* every item is read before anything changes */
    typed = skipList(pattern, {
      names: verb === "skip" ? allModelNames(listed) : [...skippedModels.keys()],
      providers: new Set([...(byModel?.values() ?? [])].flatMap(e => e.platforms ?? [])),
      platformsOf: m => byModel?.get(m)?.platforms,
      every: verb === "skip",
    });
    if(typed.error) return void console.log(red(`error: ${typed.error}`));
    if(typed.kept.length) console.log(note(`not skipped, others serve them too: ${typed.kept.map(k => `${k.name} (${k.others.join(", ")})`).join("; ")} - /model skip MODEL skips one everywhere`, "warn"));
    if(!typed.hit.length && typed.kept.length) return;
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
    const n = skipModels(target, cause, listed, skipRetryMs ?? SKIP_COOLDOWN_MS, typed?.hit ?? (pattern ? null : [target]));
    if(!n) return void console.log(red(`error: no model matches "${target}"`));
    if(skipError && n === 1) hop = { from: target, via: servedVia(target), why: `${cause}, skipped ${Math.ceil((skipRetryMs ?? SKIP_COOLDOWN_MS) / 60000)}m` };
    else console.log(note(n === 1 ? skipNote(typed?.hit[0] ?? target, cause) : `skipped ${n} models matching "${target}": ${[...skippedModels].map(([m]) => m).join(", ")}`, "skip"));
  } else {
    const n = unskipModels(target, typed?.hit);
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
  if(opts.provider === "openai" && !known && !fresh)
    return void console.log(note(`the gateway's model list is unavailable, staying on ${opts.model}`, "warn"));
  /* the next model: the warm standby while it is still usable, else the best rated one (getFilteredModels sorts by rating) */
  const usableNext = getFilteredModels(known, fresh).filter(m => m.name !== opts.model && mayFailover(opts, m.name) && m.available && !m.limited?.blocked && m.status !== "exhausted" && (m.tools !== false || noTools(opts)));
  const warm = standbyReady() && !standby.bad.has(standby.id) ? usableNext.find(m => m.name === standby.id) : null;
  let next = warm ?? usableNext[0];

  /* typed by the user (not a round skipping by itself): choose among the models that are more or less sure to work */
  const manual = verb === "skip" && !skipError && !pattern;
  if(manual && usableNext.length > 1 && !piped) {
    const cands = likelyModels(usableNext, 60, Date.now(), true, opts.requestReserve ?? 3);
    if(cands.length > 1) {
      const i = await repl.choose(scopedTitle(`${opts.model} is skipped - which model next?`), [...cands.map(c => c.cells), `none: stay on ${opts.model}`], { drop: [5, 3] });
      if(i === cands.length) return void console.log(note(`staying on ${opts.model} (it stays marked as skipped for 10 minutes)`));
      next = usableNext.find(m => m.name === cands[i].name) ?? next;
    }
  }

  if(next) {
    if(standbyReady() && standby.id === next.name) {
      standbyHook.switchTo(next.name);
      emit('standby', `standby: ${next.name} used`, 'info'); /* G1: the warm standby is taken for the switch */
    }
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
    /* F10: show the request-rate window for the route when a day limit applies */
    const w = requestWindow();
    if(w) console.log(dim(`${w.route} requests today: ${w.used}/${w.limit}`));
  } else {
    if(hop) console.log(hopText(hop));
    else console.log(note("no other model available to switch to", "warn"));
  }
  if(wasAuto && next) console.log(waveNote("the gateway has no exclusion: skipping pins the next best model, /route auto hands the choice back"));
  return;
}
