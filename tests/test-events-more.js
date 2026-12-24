/* test-events-more.js: the G1 rest events - learned cooldowns, rating moves, key quota, dedup, always-visible kinds */
import './own-cache.js';
import { emit, setSink, eventCount, recent, eventsText, showAlways } from '../lib/events.js';
import { Ratings } from '../lib/gateway/rating.js';
import { reportKeyUse, resetKeys } from '../lib/gateway/key-events.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-events-more: ${what}`);
};

/* (a) emit pushes to the buffer and calls the sink */
let seen = [];
setSink(ev => seen.push(ev));
const n0 = eventCount();
emit('failover', 'gpt-5.6: learned cooldown 5 min (429 at the gateway)', 'warn');
check('emit raised the counter', eventCount() === n0 + 1);
check('the sink got the event', seen.length === 1 && seen[0].kind === 'failover' && seen[0].text.includes('learned cooldown'));
check('the event is in recent()', recent({ n: 5 }).some(e => e.text.includes('learned cooldown')));

/* (b) a rating move of 10+ emits, a move under 10 does not */
const R = new Ratings(`http://events-more-${Date.now()}`); /* fresh origin per run: saved ratings do not leak in */
check('no rating events yet', recent({ filter: 'rating' }).length === 0);
R.recordResult('t-10', { ok: true, ms: 1000 }); /* seed: fast, latency bonus */
const b0 = R.rating('t-10');
R.recordResult('t-10', { ok: true, ms: 100000 }); /* the latency average turns slow: a 10+ drop */
const a0 = R.rating('t-10');
check('the move was 10+ points', Math.abs(a0 - b0) >= 10);
check('a 10+ move emits a rating event', recent({ filter: 'rating' }).some(e => e.text.includes('t-10: rating')));
const m = recent({ filter: 'rating' }).length;
const b1 = R.rating('t-10');
R.recordResult('t-10', { ok: true, ms: 100 }); /* the adj bump and reliability are under 10 points */
const a1 = R.rating('t-10');
check('the move was under 10 points', Math.abs(a1 - b1) < 10);
check('a <10 move does not emit', recent({ filter: 'rating' }).length === m);

/* (c) emit itself keeps every call; the key threshold dedup is in key-events (c-extra) */
const n1 = eventCount();
emit('key', 'test key k1: monthly quota at 80%', 'warn');
check('emit raised the counter for a key event', eventCount() === n1 + 1);
emit('key', 'test key k1: monthly quota at 95%', 'warn');
check('a new text raises it again', eventCount() === n1 + 2);

/* (d) showAlways: the new always-visible kinds and levels only */
check('failover always', showAlways({ kind: 'failover', level: 'warn' }));
check('key always', showAlways({ kind: 'key', level: 'good' }));
check('gateway good only', showAlways({ kind: 'gateway', level: 'good' }) && !showAlways({ kind: 'gateway', level: 'warn' }));
check('standby non-info only', showAlways({ kind: 'standby', level: 'warn' }) && !showAlways({ kind: 'standby', level: 'info' }));
check('rating is not always-visible', !showAlways({ kind: 'rating', level: 'info' }));
check('quota is always', showAlways({ kind: 'quota', level: 'info' }));

/* (e) eventsText carries the new event text */
check('eventsText lists the key quota text', eventsText({ n: 50, filter: 'quota at 80%' }).includes('test key k1: monthly quota at 80%'));

/* (c-extra) the key quota threshold: 80% and 95% steps fire, the second look of the same step does not */
resetKeys();
const seenKeys = [];
const keys = p => { setSink(ev => ev.kind === 'key' ? seenKeys.push(ev) : null); };
keys();
reportKeyUse([{ id: 'k9', platform: 'openrouter', monthlyUsage: { requests: 850, tokens: 0 }, monthlyRequestCap: 1000 }]);
check('80% crossed emits once', seenKeys.length === 1 && seenKeys[0].text.includes('80% of the monthly requests'));
reportKeyUse([{ id: 'k9', platform: 'openrouter', monthlyUsage: { requests: 850, tokens: 0 }, monthlyRequestCap: 1000 }]);
check('the same step is not repeated', seenKeys.length === 1);
reportKeyUse([{ id: 'k9', platform: 'openrouter', monthlyUsage: { requests: 960, tokens: 0 }, monthlyRequestCap: 1000 }]);
check('95% crossed emits', seenKeys.length === 2 && seenKeys[1].text.includes('95% of the monthly requests'));
reportKeyUse([{ id: 'k9', platform: 'openrouter', monthlyUsage: { requests: 100, tokens: 0 }, monthlyRequestCap: 1000 }]);
check('a rollback under 80% says good', seenKeys.length === 3 && seenKeys[2].level === 'good' && seenKeys[2].text.includes('back under 95%'));

console.log('test-events-more: ok');
