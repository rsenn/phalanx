/* test-quota-trend.js: the rate and the days left from quota.jsonl rows */
import { quotaTrend, quotaStale, trendLine } from '../lib/gateway/quota-trend.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-quota-trend: ${what}`); process.exit(1); }
};
const H = 3600e3;
const now = 100 * 86400e3;
const row = (hoursAgo, used, extra = {}) => ({ at: now - hoursAgo * H, month: '2026-12', budget: { totalUsed: used, totalBudget: 1000 }, byPlatform: [{ platform: 'a', tokens: used / 2 }, { platform: 'b', tokens: used / 4 }], ...extra });

check('too few rows', quotaTrend([row(1, 10)], { now }) === null && quotaTrend([], { now }) === null);

const t = quotaTrend([row(48, 100), row(24, 200), row(0, 300)], { now });
check('rate: 200 in 2 days', Math.round(t.perDay) === 100 && t.hours === 48);
check('days left: 700 / 100', Math.round(t.daysLeft) === 7);
check('platforms, biggest first', t.byPlatform[0].platform === 'a' && Math.round(t.byPlatform[0].perDay) === 50 && Math.round(t.byPlatform[1].perDay) === 25);

check('window drops old rows', Math.round(quotaTrend([row(200, 0), row(48, 100), row(0, 300)], { now, hours: 72 }).perDay) === 100);
check('an earlier month is ignored', quotaTrend([row(30, 5, { month: '2026-11' }), row(0, 300)], { now }) === null);
check('a counter that goes down restarts the window', Math.round(quotaTrend([row(60, 900), row(48, 10), row(24, 60), row(0, 110)], { now }).perDay) === 50);
check('nothing used: infinite days', quotaTrend([row(24, 100), row(0, 100)], { now }).daysLeft === Infinity);

check('stale', quotaStale(null) && quotaStale({ at: now - 2 * H }, now) && !quotaStale({ at: now - 60e3 }, now));
check('trendLine', trendLine(t) === 'month: 100 tokens/day over 48h; at this rate the budget lasts 7 days\n  a 50/day, b 25/day' && trendLine(null) === '');
check('trendLine units', /^month: 14\.2M tokens\/day/.test(trendLine({ perDay: 14.2e6, daysLeft: Infinity, hours: 3, byPlatform: [] })) && /nothing was used/.test(trendLine({ perDay: 0, daysLeft: Infinity, hours: 3, byPlatform: [] })));
console.log('ok test-quota-trend');
