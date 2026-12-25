/**
 * retry-gate: when a failed request may be asked again (doc/17_ARCHITECTURE.md, "Retries").
 *
 * ```js
 * isInterrupt(new Error('interrupted'))   // true: the user stopped it, never retried
 * cooldownLeft(lastFailAt, Date.now())    // ms still to wait before the next attempt, 0 when none
 * ```
 *
 * A request the user interrupted (Esc, Ctrl-C) is not retried on another route; any retry waits until MIN_RETRY_MS have
 * passed since the last failure, so an instant refusal (429, a dropped connection) does not turn into a burst of
 * back-to-back requests.
 */

/** least gap between a failure and the next attempt, ms */
export const MIN_RETRY_MS = 500;

/** the abort of a running request, which the clients reject with a plain Error('interrupted') */
export const isInterrupt = e => e?.message === 'interrupted' || e?.stopped === true;

/** ms to wait before the next attempt: 0 when there was no failure yet or the gap has passed */
export const cooldownLeft = (lastFailAt, now = Date.now(), min = MIN_RETRY_MS) => (lastFailAt > 0 ? Math.max(0, min - (now - lastFailAt)) : 0);

/** how long a gateway error says to stay away, in ms (Retry-After header or the body's retryAtMs, plus a
    cushion, clamped to 30s..30min), or null when it gives no time */
export function retryMs(e) {
  const ms = e?.retryAfter > 0 ? e.retryAfter * 1000 : e?.retryAtMs > 0 ? e.retryAtMs - Date.now() : 0;
  return ms > 0 ? Math.min(30 * 60000, Math.max(30000, ms + 15000)) : null;
}
