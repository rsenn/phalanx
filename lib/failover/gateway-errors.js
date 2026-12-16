/** a gateway error that says no model could serve the request (429 routing_exhausted and the like) */
export function isExhaustedError(error) {
  return /all models (rate-limited|exhausted|unavailable)|routing_exhausted/i.test(error ?? "");
}

/** the gateway tried its routes and every one failed upstream (502 provider_error / upstream_failed, empty completions and the like) */
export function isUpstreamFailure(error) {
  return /upstream_failed|routed attempt\(s\) failed|upstream provider errors|stream interrupted|stream ended with no content/i.test(error ?? "");
}
