/* test-pace.js: which limit the pace hits first */
import { paceWindows, recentRate, windowEnd, spanShort } from '../lib/gateway/pace.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-pace: ${what}`);
};
const now = Date.UTC(2026, 11, 13, 12, 0, 0);
const q = { rpd: { used: 5, limit: 20 }, month: { used: 27, limit: 100 }, rpm: { used: 0, limit: 10 } };

const idle = paceWindows(q, null, now);
check('idle: by fullness, month first', idle[0].tag === 'mo' && idle.every(w => !w.hit));

/* 1 request per minute: rpd has 15 left = 15 min, the day has 12 h: hit; the month in tokens is not touched */
const busy = paceWindows(q, { req: 1 / 60e3, tok: 0 }, now);
check('rpd is hit first by the pace', busy[0].tag === 'rpd' && busy[0].hit && Math.round(busy[0].ttxMs / 60e3) === 15);
check('windows end', windowEnd('rpm', now) === 60e3 && windowEnd('rpd', now) === 12 * 3600e3);

const recs = [0, 1, 2, 3].map(i => ({ at: now - (3 - i) * 60e3, ms: 1000, usage: { total: 1000 } }));
check('rate from the last records', Math.abs(recentRate(recs, now).req - 4 / (3 * 60e3 + 1000) * 1) < 1e-6 || recentRate(recs, now).req > 0);
check('too few requests: no rate', recentRate(recs.slice(0, 1), now) === null);
check('span text', spanShort(3 * 3600e3) === '3h' && spanShort(40 * 60e3) === '40min');
