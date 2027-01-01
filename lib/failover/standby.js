/**
 * standby: a second model of a freellmapi gateway, probed and warm, ready to
 * take over when the current one fails or to run a sub-agent.
 *
 * ```js
 * const next = await pickNext(gateway, availability, { exclude: ['kimi-k2'] });  // { id, platform, name, score }
 * const r = await probeModel(makeClient(next.id), next.id);                      // { ok, toolOk, ms, servedBy, error }
 * ```
 *
 * The next model is the one the gateway itself would prefer after the
 * current one: its routing scores (/api/fallback/routing, best first), only
 * models that are enabled, have a key and are usable now (availability.js),
 * without the excluded ones. Without a dashboard session the order of
 * /v1/models decides (usable first, then smartest).
 *
 * The probe is one small request with the model pinned: it must answer, and
 * a tool call for a `ping` tool shows whether the model can drive the
 * harness at all (a model without tool calls still works as a plain
 * chat standby). The request also warms the gateway's connection and key
 * selection for that model.
 */

import { excludesTools } from '../gateway/selector.js';
import { mayFailover } from './failover-mask.js';
import { probeTimeoutMs } from '../config.js';
import { setTimeout, clearTimeout } from 'quickjs:os';
import { causeOfStatus, isTransientCause } from './cause-of-status.js';
import { loadAvailability } from '../gateway/availability.js';
import { emit } from '../events.js';
import { rateOf } from '../gateway/rating.js';
import { runtime } from '../session/runtime.js';
import { STANDBY_TTL_MS, inKeyScope, standby } from '../gateway/state.js';
import { makeClient } from '../clients/make-client.js';
import { userMessage } from '../data/message.js';

/** the tool the probe offers */
const PING = {
  name: 'ping',
  description: 'Reports that the model can call tools.',
  parameters: { type: 'object', properties: { value: { type: 'integer', description: 'the number to report' } }, required: ['value'] },
};

/** requests left today on the freest key of a model (its per-key day limit), null when the route has none */
export function requestsLeft(av, platform, modelId) {
  const w = av?.rate?.get(`${platform}/${modelId}`)?.rpd;
  return w?.limit > 0 ? w.limit - w.used : null;
}

/** below this many requests left a route is not picked while another has room (see /budget requests) */
const RESERVE = 3;

/**
 * The model the gateway would use after the excluded ones.
 *
 * @param {import('../gateway/freellm.js').Gateway} gateway
 * @param {{byModel: Map<string, object>}|null} av  loadAvailability() result, null without a dashboard session
 * @param {{exclude?: string[], allowed?: (id: string) => boolean, rate?: (id: string) => number|null}} opts  model ids, or platform/modelId of a row, not to pick; allowed limits the choice (a key selection); rate: the best rating wins, else the gateway's routing order
 * @returns {Promise<{id: string, platform?: string, name: string, score?: number}|null>}
 */
export async function pickNext(gateway, av, { exclude = [], allowed = () => true, rate = () => null } = {}) {
  const skip = new Set(exclude);
  const usable = id => allowed(id) && !skip.has(id) && id !== 'auto' && id !== 'fusion' && !id.startsWith('auto:') && (av ? av.byModel.get(id)?.blocked === false : true);

  if(av && gateway.dashboard) {
    const [routing, chain] = await Promise.all([gateway.api('/api/fallback/routing').catch(() => null), gateway.api('/api/fallback').catch(() => null)]);
    const idOf = new Map((Array.isArray(chain) ? chain : []).map(r => [r.modelDbId, r.canonicalId ?? r.modelId]));
    /* a row that cannot call tools never serves a tool loop */
    const noTools = new Set((Array.isArray(chain) ? chain : []).filter(r => r.supportsTools === false && !excludesTools(runtime.opts?.failoverMask)).map(r => r.modelDbId));
    const scores = (routing?.scores ?? []).filter(s => s.enabled).sort((a, b) => b.score - a.score);

    const found = [];
    for(const s of scores) {
      const id = idOf.get(s.modelDbId) ?? s.modelId;
      const e = av.byModel.get(id);
      if(skip.has(`${s.platform}/${s.modelId}`) || noTools.has(s.modelDbId)) continue;
      if(usable(id) && e?.status === 'ready' && e.platforms.length) found.push({ id, platform: s.platform, name: s.displayName, score: s.score, rating: rate(id), left: requestsLeft(av, s.platform, s.modelId) });
    }

    /* the best rating wins, the gateway's own order (its routing score) breaks ties and decides without ratings */
    if(found.length) {
      /* a route whose freest key is nearly out of its day requests is not picked while another has room; of equals the one with more left */
      const room = found.filter(c => c.left == null || c.left > RESERVE);
      const pool = room.length ? room : found;
      return pool.reduce((best, c) => ((c.rating ?? -1) > (best.rating ?? -1) || ((c.rating ?? -1) === (best.rating ?? -1) && (c.left ?? Infinity) > (best.left ?? Infinity)) ? c : best));
    }
  }

  /* /v1/models lists the models that can serve a request first, the smartest first */
  const listed = (await gateway.models()).filter(m => m.execution_status === 'ready' && m.capabilities?.tools !== false && usable(m.id));
  if(listed.length) return listed.map(m => ({ id: m.id, name: m.name ?? m.id, rating: rate(m.id) })).reduce((best, c) => ((c.rating ?? -1) > (best.rating ?? -1) ? c : best));

  return null;
}

/**
 * One pinned request to `id` through `client` (a client whose model is `id`).
 *
 * @returns {Promise<{ok: boolean, toolOk: boolean, ms: number, servedBy?: string, error?: string}>}
 */
export async function probeModel(client, id, { timeoutMs = probeTimeoutMs() } = {}) {
  const t0 = Date.now();
  const timer = setTimeout(() => client.abort(), timeoutMs);

  try {
    const r = await client.chat([userMessage('Call the ping tool with value 7. Do not write anything else.')], { tools: [PING], toolChoice: 'auto', max_tokens: 512 });
    const toolOk = !!r.toolCalls?.some(c => c.name === 'ping' && !c.args?.__unparsed);
    const answered = toolOk || String(r.content ?? '').trim().length > 0;

    return { ok: answered, toolOk, ms: Date.now() - t0, servedBy: r.meta?.routedVia, ...(answered ? {} : { error: 'empty answer' }) };
  } catch(e) {
    return { ok: false, toolOk: false, ms: Date.now() - t0, status: e.status, code: e.code, error: (e.detail ?? e.message ?? String(e)).split('\n')[0].slice(0, 160) };
  } finally {
    clearTimeout(timer);
  }
}

/** an error another model could make up for: a limit, an outage or a dead connection */
export function isTransient(e) {
  const cause = causeOfStatus(e?.status, e?.code);
  if(cause) return isTransientCause(cause);
  return /no response after|stream stalled|connection|timed? ?out|ECONN|EPIPE/i.test(String(e?.message ?? ''));
}

export async function refreshStandby(force = false) {
  const { agent, currentIds, exploration, gateway, opts, tui } = runtime;
  if(!standby.on || !gateway?.enabled || standby.busy) return;

  const now = Date.now();
  const lim = runtime.availability?.byModel.get(standby.id);
  const good = standby.state === "ready" && now - standby.at < STANDBY_TTL_MS && !currentIds().includes(standby.id) && !lim?.blocked;
  if(!force && good) return;

  standby.busy = true;
  standby.state = "probing";
  tui?.drawStatus();

  try {
    if(gateway.hasLimits) runtime.availability = await loadAvailability(gateway).catch(() => runtime.availability);

    for(const [id, until] of standby.bad) if(until < now) standby.bad.delete(id);

    /* the candidates in the gateway's order; one that fails its probe is set aside for 10 minutes */
    for(let attempt = 0; attempt < 3; attempt++) {
      const av = gateway.hasLimits ? runtime.availability : null;
      const exclude = [...currentIds(), ...standby.bad.keys()];

      /* nothing routed yet on auto: the gateway's first choice is what the first request will use, the standby is the one after it */
      if(!standby.pinned && !agent.stats.last()?.routedVia && /^auto(:|$)/.test(opts.model)) {
        const first = await pickNext(gateway, av, { exclude, allowed: id => inKeyScope(id) && mayFailover(opts, id) && !exploration?.spentUntil(id), rate: rateOf });
        if(first) exclude.push(first.id);
      }

      const pick = standby.pinned
        ? { id: standby.pinned, name: standby.pinned }
        : await pickNext(gateway, av, { exclude, allowed: id => inKeyScope(id) && mayFailover(opts, id) && !exploration?.spentUntil(id), rate: rateOf });

      if(!pick) {
        Object.assign(standby, { id: null, name: "", state: "none", error: "no other usable model", at: Date.now() });
        emit("standby", "no other usable model for the standby slot", "warn");
        return;
      }

      const c = makeClient(pick.id);
      const r = await probeModel(c, pick.id);
      c.destroy();

      if(r.ok) {
        Object.assign(standby, { id: pick.id, name: pick.name ?? pick.id, state: "ready", ms: r.ms, toolOk: r.toolOk, servedBy: r.servedBy ?? "", error: "", at: Date.now() });
        emit(
          "standby",
          `${pick.id} is warm in the standby slot (${r.ms} ms${r.toolOk ? ", calls tools" : ", no tool calls"}${rateOf(pick.id) != null ? `, rating ${rateOf(pick.id)}` : ""})`,
          "good",
        );
        return;
      }

      standby.bad.set(pick.id, Date.now() + STANDBY_TTL_MS);
      Object.assign(standby, { id: pick.id, name: pick.name ?? pick.id, state: "failed", error: r.error ?? "no answer", at: Date.now() });
      emit("standby", `${pick.id} failed its probe for the standby slot: ${r.error ?? "no answer"}`, "warn");
      if(standby.pinned) return;
    }
  } catch(e) {
    Object.assign(standby, { state: "failed", error: String(e.message).split("\n")[0] });
  } finally {
    standby.busy = false;
    tui?.drawStatus();
  }
}
