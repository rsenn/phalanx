/* test-gemini-retry.js: which HTTP statuses the Gemini client retries and how long it waits */
import { retryDelays } from '../lib/clients/gemini-client.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-gemini-retry: ${what}`); process.exit(1); }
};

check('429 and 500 use the base pauses', retryDelays(429).join() === '3,6,12,24,40' && retryDelays(500).join() === '3,6,12,24,40');
check('503 waits longer and tries twice more', retryDelays(503).join() === '3,6,12,24,40,60,90');
check('a client error is not retried', retryDelays(400).length === 0 && retryDelays(401).length === 0 && retryDelays(undefined).length === 0);
console.log('ok test-gemini-retry');
