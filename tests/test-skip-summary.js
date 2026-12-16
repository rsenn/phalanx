/* test-skip-summary.js: skipSummary composes the one event line for a batch of skipped models (lib/failover/skip-summary.js). */
import { exit } from 'std';
import { skipSummary } from '../lib/failover/skip-summary.js';

const check = (what, got, want) => {
  if (got !== want) {
    console.log(`test-skip-summary: ${what}: got ${JSON.stringify(got)}`);
    exit(1);
  }
};

check('the documented example', skipSummary({ providers: ['electronhub'], count: 34, ms: 90000, reason: 'every key ran out', keys: 3, back: 'in 2m' }), 'electronhub: 34 models skipped for 2 min: every key ran out (3 keys), back in 2m');
check('one model, no keys, no back', skipSummary({ providers: ['x'], count: 1, ms: 5000, reason: 'timeout' }), 'x: 1 model skipped for 1 min: timeout');
check('three providers shown, the rest counted', skipSummary({ providers: ['a', 'b', 'c', 'd', 'e'], count: 2, ms: 60000, reason: 'exhausted', keys: 0, back: '' }), 'a, b, c +2 more: 2 models skipped for 1 min: exhausted');
check('no providers: the word "providers"', skipSummary({ count: 5, ms: 120000, reason: 'gone' }), 'providers: 5 models skipped for 2 min: gone');
check('no back: no trailing comma', skipSummary({ providers: ['x'], count: 2, ms: 60000, reason: 'r', back: '' }), 'x: 2 models skipped for 1 min: r');
check('defaults: all zeros read as an empty batch', skipSummary({}), 'providers: 0 models skipped for 1 min: ');

console.log('test-skip-summary: ok');
exit(0);
