/* test-failover-log-noise.js: zero learned cooldowns are not emitted; the one switch line stays (lib/gateway/availability.js). */
import './own-cache.js';
import { exit } from 'std';
import { cooldownSecs, positiveCooldownModels, recordCooldownEvent } from '../lib/gateway/availability.js';
import { skipSummary } from '../lib/failover/skip-summary.js';
import { failoverNote } from '../lib/failover/failover.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-failover-log-noise: ${what}`);
    exit(1);
  }
};

/* (a) cooldownSecs */
check('undefined entry is 0', cooldownSecs(undefined) === 0);
check('no average is 0', cooldownSecs({}) === 0);
check('avg 0 is 0', cooldownSecs({ avgCooldown: 0 }) === 0);
check('a real value rounds to seconds', cooldownSecs({ avgCooldown: 15000 }) === 15);

/* (b) the gate */
const map = new Map([['a|m', { avgCooldown: 0 }], ['b|m', {}], ['c|m', { avgCooldown: 15000 }], ['d|m', { avgCooldown: 60000 }]]);
const keep = positiveCooldownModels(map);
check('only the two positive ones', keep.length === 2 && keep[0] === 'c|m' && keep[1] === 'd|m');
for(const k of keep) check(`line for ${k} has seconds > 0`, /learned cooldown [1-9]\d*s$/.test(`${k}: learned cooldown ${cooldownSecs(map.get(k))}s`));

/* (c) skipSummary unchanged */
check('skipSummary one line', skipSummary({ providers: ['x'], count: 2, ms: 60000, reason: 'r' }) === 'x: 2 models skipped for 1 min: r');

/* (d) failoverNote unchanged */
check('switch line', failoverNote({ code: 'x', retryAfter: 120 }, 'a', 'b') === 'a: limit reached, back in ~2min - switching to b');

/* (e) one line when a positive average is first learned, none after */
import { recent } from '../lib/events.js';
const lines = () => recent({ n: 100, filter: 'learned cooldown' }).length;
const n0 = lines();
recordCooldownEvent('p|m', 'failure', 1000);
recordCooldownEvent('p|m', 'success', 31000);
check('first learned emits one line', lines() === n0 + 1);
recordCooldownEvent('p|m', 'failure', 40000);
recordCooldownEvent('p|m', 'success', 70000);
check('later averages stay silent', lines() === n0 + 1);
recordCooldownEvent('q|m', 'failure', 1000);
recordCooldownEvent('q|m', 'success', 1000);
check('zero-length stays silent', lines() === n0 + 1);

console.log('test-failover-log-noise: ok');
exit(0);
