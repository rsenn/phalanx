/**
 * breaker: a model that mostly fails or answers slowly leaves the route.
 *
 * ```js
 * const b = createBreaker();
 * b.record('gemini-3.5-flash', { status: 502, ms: 900 }); // null: too few
 * // ... on the request that tips it:
 * // { reason: '5 of the last 8 requests failed (62%)', ms: 600000 }
 * ```
 *
 *   string  model   the model's name
 *   object  sample  { status, ms } of one finished request
 *
 *   returns  { reason, ms } on the request that trips it, else null
 *
 * Trips when, of the last WINDOW requests (at least MIN_SAMPLES), over
 * MAX_ERROR_RATE ended 429 or 5xx, or the median took over SLOW_MS.
 * Its samples are dropped then: it starts clean when the skip ends.
 */
/* window of requests, fewest for a verdict, error share, slow median
   in ms, skip time in ms */
export const WINDOW = 20;
export const MIN_SAMPLES = 8;
export const MAX_ERROR_RATE = 0.2;
export const SLOW_MS = 30000;
export const BACK_OFF_MS = 10 * 60000;

/* a limit or a dead upstream; a 400 or 401 says nothing about the model */
const failed = status => status === 429 || status >= 500;

export function createBreaker({ window = WINDOW, minSamples = MIN_SAMPLES, rate = MAX_ERROR_RATE, slowMs = SLOW_MS, backOffMs = BACK_OFF_MS } = {}) {
  const samples = new Map();

  return {
    record(model, { status = 200, ms = 0 } = {}) {
      if(!model) return null;

      const list = samples.get(model) ?? [];
      list.push({ bad: failed(status), ms });
      if(list.length > window) list.shift();
      samples.set(model, list);
      if(list.length < minSamples) return null;

      const bad = list.filter(s => s.bad).length;
      const sorted = list.map(s => s.ms).sort((a, b) => a - b);
      const median = sorted[sorted.length >> 1];
      let reason = null;

      if(bad / list.length > rate) reason = `${bad} of the last ${list.length} requests failed (${Math.round((100 * bad) / list.length)}%)`;
      else if(median > slowMs) reason = `median ${Math.round(median / 1000)} s over the last ${list.length} requests`;
      if(!reason) return null;

      samples.delete(model);
      return { reason, ms: backOffMs };
    },
    clear: model => samples.delete(model),
  };
}

/* the session's breaker; repl.js feeds it from every finished request */
export const routeBreaker = createBreaker();
