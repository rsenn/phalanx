/**
 * route-queue: where the next request goes and who comes after, known before the first request is sent.
 *
 * ```js
 * const rq = await loadRouteQueue(gateway, av, { model: 'gemini-3.5-flash' });
 * // { model, route: { platform: 'google', routedVia: 'google/gemini-3.5-flash' },
 * //   queue: [{ id: 'google/gemini-3.5-flash', platform: 'google', q: { pct: 5, what: 'rpd' }, until: null, state: 'ready' }, ...] }
 * ```
 *
 * A pinned model: the provider rows that serve it, the one with the most room first (the gateway sends the
 * request there). `auto`: the routing scores of the gateway, best first, rows that cannot serve it now last.
 * A blocked row with a known `until` is reported as `waiting`, a blocked row without one stays `limited`.
 *
 *   returns  { model, route|null, queue[] }; route is null for `auto` before a request has shown where it goes
 */
import { tightestLimit } from './availability.js';
import { Model } from '../data/model.js';

const untilOf = blocks => blocks?.length && !blocks.some(b => b.until == null) ? Math.max(...blocks.map(b => b.until)) : null;
const rowOf = (av, key) => { const blocks = av.byRow?.get(key) ?? []; return { key, q: tightestLimit(av, { rowKeys: [key] }), blocked: !!blocks.length, until: untilOf(blocks) }; };

export async function loadRouteQueue(gateway, av, { model, exclude = [], n = 5 } = {}) {
  if(!av || !model) return { model, route: null, queue: [] };

  if(!/^auto(:|$)/.test(model)) {
    const entry = av.byModel.get(model);
    const rows = (entry?.rowKeys ?? []).map(k => rowOf(av, k)).sort((a, b) => a.blocked - b.blocked || (a.q?.pct ?? -1) - (b.q?.pct ?? -1));
    const queue = rows.slice(0, n).map(r => ({ id: r.key, platform: Model.fromRoute(r.key).provider, q: r.q, until: r.until, state: r.blocked ? (r.until != null ? 'waiting' : 'limited') : 'ready' }));
    const first = rows[0];

    return { model, route: first ? { platform: Model.fromRoute(first.key).provider, routedVia: first.key } : null, queue };
  }

  const [routing, chain] = await Promise.all([gateway.api('/api/fallback/routing').catch(() => null), gateway.api('/api/fallback').catch(() => null)]);
  const idOf = new Map((Array.isArray(chain) ? chain : []).map(r => [r.modelDbId, r.canonicalId ?? r.modelId]));
  const queue = [];

  for(const s of (routing?.scores ?? []).filter(x => x.enabled).sort((a, b) => b.score - a.score)) {
    const id = idOf.get(s.modelDbId) ?? s.modelId;
    const key = `${s.platform}/${s.modelId}`;
    if(exclude.includes(key) || id === 'auto' || id.startsWith('auto:')) continue;

    const r = rowOf(av, key);
    queue.push({ id: key, model: id, name: s.displayName, platform: s.platform, q: r.q, until: r.until, state: r.blocked || av.byModel.get(id)?.blocked ? (r.until != null ? 'waiting' : 'limited') : 'ready' });
  }

  /* ready first, in the gateway's order, then what cannot serve it now (waiting and limited) */
  queue.sort((a, b) => (a.state !== 'ready') - (b.state !== 'ready'));
  return { model, route: null, queue: queue.slice(0, n) };
}
