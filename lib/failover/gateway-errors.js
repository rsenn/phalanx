/** a gateway error that says no model could serve the request (429 routing_exhausted and the like) */
export function isExhaustedError(error) {
  return /all models (rate-limited|exhausted|unavailable)|routing_exhausted/i.test(error ?? "");
}

/** the gateway tried its routes and every one failed upstream (502 provider_error / upstream_failed, empty completions and the like) */
export function isUpstreamFailure(error) {
  return /upstream_failed|routed attempt\(s\) failed|upstream provider errors|stream interrupted|stream ended with no content/i.test(error ?? "");
}

/** a stream the gateway committed after this long without text, then lost (freellmapi REASONING_HOLD_MAX_MS is 15 s) */
export const HOLD_TTFB_MS = 10000;

/**
 * gatewayFault: is a failed request the gateway's fault, not the model's.
 *
 * ```js
 * gatewayFault({ error: 'stream interrupted', ttfbMs: 15031 })   // 'hold'
 * gatewayFault({ error: '429 keys are paused by provider free limits' })   // 'quota'
 * gatewayFault({ error: 'All 1 routed attempt(s) failed ...' })   // 'upstream'
 * gatewayFault({ error: 'tool call schema invalid' })   // null
 * ```
 *
 *   string  error   the error text of the request or of the turn
 *   number  ttfbMs  time to the first byte of the request
 *   object  usage   the usage of the request, none when the stream died
 *
 *   returns  'hold' | 'quota' | 'upstream' | null (a real model error, or no error)
 */
export function gatewayFault({ error, ttfbMs, usage } = {}) {
  const e = String(error ?? "");
  if(!e) return null;
  const held = (ttfbMs ?? 0) >= HOLD_TTFB_MS && !usage;
  if(held && /interrupted|no first token|stream (ended|produced) no|empty completion|aborted/i.test(e)) return "hold";
  if(isExhaustedError(e) || /rate.?limit|\b429\b|keys are paused|quota/i.test(e)) return "quota";
  if(isUpstreamFailure(e) || /empty completion/i.test(e)) return "upstream";
  return null;
}
