/* test-gateway-errors.js: tests for isUpstreamFailure and isExhaustedError in lib/failover/gateway-errors.js */
import { exit } from 'std';
import { gatewayFault, isUpstreamFailure, isExhaustedError } from '../lib/failover/gateway-errors.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`test-gateway-errors: ${what}`);
    exit(1);
  }
};

// isUpstreamFailure tests
check('isUpstreamFailure: "stream interrupted" matches', isUpstreamFailure('OpenAI HTTP 502: Provider error (Agnes 2.5 Flash): stream interrupted') === true);
check('isUpstreamFailure: "stream ended with no content and no finish_reason" matches', isUpstreamFailure('OpenAI HTTP 502: stream ended with no content and no finish_reason') === true);
check('isUpstreamFailure: "upstream_failed" matches', isUpstreamFailure('OpenAI HTTP 502: upstream_failed') === true);
check('isUpstreamFailure: "routed attempt(s) failed" matches', isUpstreamFailure('OpenAI HTTP 502: routed attempt(s) failed') === true);
check('isUpstreamFailure: "upstream provider errors" matches', isUpstreamFailure('OpenAI HTTP 502: upstream provider errors') === true);
check('isUpstreamFailure: "invalid api key" (401) does not match', isUpstreamFailure('OpenAI HTTP 401: invalid api key') === false);
check('isUpstreamFailure: "rate limited" (429) does not match', isUpstreamFailure('OpenAI HTTP 429: rate limited') === false);

// isExhaustedError tests
check('isExhaustedError: "all models rate-limited" matches', isExhaustedError('all models rate-limited') === true);
check('isExhaustedError: "all models exhausted" matches', isExhaustedError('all models exhausted') === true);
check('isExhaustedError: "all models unavailable" matches', isExhaustedError('all models unavailable') === true);
check('isExhaustedError: "routing_exhausted" matches', isExhaustedError('routing_exhausted') === true);
check('isExhaustedError: "invalid api key" does not match', isExhaustedError('invalid api key') === false);
check('isExhaustedError: "stream interrupted" does not match', isExhaustedError('stream interrupted') === false);
check('isExhaustedError: empty string does not match', isExhaustedError('') === false);
check('isExhaustedError: null does not match', isExhaustedError(null) === false);

if(gatewayFault({ error: 'no first token in 90s', ttfbMs: 15031 }) !== 'hold') throw new Error('test-gateway-errors: a watchdog abort on a held stream is the gateway fault');

console.log('test-gateway-errors: ok');
exit(0);