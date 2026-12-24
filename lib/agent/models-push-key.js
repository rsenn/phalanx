/* models-push-key - tells the web model table when its rows can have changed.
 *
 *   const gate = modelsPushGate(60000);
 *   if(gate.stale(remote, extra)) rebuildRows();   // false while nothing moved
 *
 * The rows cost ~150 ms of a blocked loop (168+ models), so they are
 * rebuilt only when an input changed, or after maxAge ms (cooldowns and
 * ratings move with the clock).
 */
import { runtime } from '../session/runtime.js';
import { skippedSig, keyScope, modelScope, standby } from '../gateway/state.js';

/** one string from everything the rows are computed from */
export function modelsInputKey(remote, extra = '') {
  const r = (remote ?? []).map(m => `${m.name}|${m.available}|${m.status ?? ''}|${m.resetsAt ?? ''}|${m.tools}`).join('\n');

  return [r, skippedSig(), keyScope.models ? `${keyScope.label}:${keyScope.models.size}` : '', modelScope.set ? modelScope.names.join() : '', standby.id, standby.state, extra].join('\u0001');
}

const ids = new WeakMap();
let nextId = 1;
const idOf = o => (o && typeof o === 'object' ? ids.get(o) ?? (ids.set(o, nextId++), ids.get(o)) : '');

export function modelsPushGate(maxAge = 60000) {
  let last = null;
  let at = 0;

  return {
    /* true when the rows must be rebuilt; remembers the answer */
    stale(remote, extra = '', now = Date.now()) {
      /* a new availability object means a gateway refresh; exploration moves in place, maxAge covers it */
      const k = `${modelsInputKey(remote, extra)}\u0001${idOf(runtime.availability)}`;
      if(k === last && now - at < maxAge) return false;
      last = k;
      at = now;
      return true;
    },
    reset() {
      last = null;
    },
  };
}
