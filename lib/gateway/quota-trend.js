/**
 * quota-trend: how fast the gateway's month budget is used, from the history of quota.jsonl.
 *
 * ```js
 * const t = quotaTrend(readQuotaLog({ origin }), { now: Date.now() });
 * // { perDay: 14.2e6, daysLeft: 120, ranOutBefore: false, hours: 36, byPlatform: [{ platform, perDay }] }
 * ```
 *
 *   object[]  rows   quota.jsonl lines, oldest first: { at, month, budget: { totalUsed, totalBudget }, byPlatform }
 *   number    now    epoch ms (default Date.now())
 *   number    hours  window of the fit, hours (default 72)
 *
 *   returns  null when fewer than two rows of the current month fall in the window, else
 *            { perDay, daysLeft, hours, byPlatform } - perDay tokens used per day over the window,
 *            daysLeft = what is left of the budget / perDay (Infinity when nothing was used)
 *
 * Rows of an earlier month are ignored (the counter starts again); a counter that goes down inside the month
 * (a manual reset) restarts the window at that row.
 */
export function quotaTrend(rows, { now = Date.now(), hours = 72 } = {}) {
  const month = rows.at(-1)?.month;
  const from = now - hours * 3600e3;
  let list = rows.filter(r => r.month === month && r.at >= from && r.budget?.totalUsed != null);

  for(let i = list.length - 1; i > 0; i--)
    if(list[i].budget.totalUsed < list[i - 1].budget.totalUsed) {
      list = list.slice(i);
      break;
    }

  if(list.length < 2) return null;

  const first = list[0];
  const last = list.at(-1);
  const days = (last.at - first.at) / 86400e3;
  if(!(days >= 1 / 24)) return null; /* under an hour a rate is noise */

  const perDay = (last.budget.totalUsed - first.budget.totalUsed) / days;
  const left = Math.max(0, (last.budget.totalBudget ?? 0) - last.budget.totalUsed);
  const before = new Map((first.byPlatform ?? []).map(p => [p.platform, p.tokens ?? 0]));
  const byPlatform = (last.byPlatform ?? [])
    .map(p => ({ platform: p.platform, perDay: Math.max(0, (p.tokens ?? 0) - (before.get(p.platform) ?? 0)) / days }))
    .filter(p => p.perDay > 0)
    .sort((a, b) => b.perDay - a.perDay);

  return { perDay, daysLeft: perDay > 0 ? left / perDay : Infinity, hours: Math.round((last.at - first.at) / 3600e3), byPlatform };
}

/** whether a snapshot taken at `snapshotAt` is older than `maxMs` (default 1 h): a preloaded quota that the status bar should mark stale */
export function quotaStale(snapshotAt, now = Date.now(), maxMs = 3600e3) {
  return !snapshotAt || now - snapshotAt > maxMs;
}

/**
 * trendLine: the trend as one or two lines for /gateway forecast, '' when there is none.
 *
 *   trendLine(t)   // 'month: 14.2M tokens/day over 48h; at this rate the budget lasts 120 days\n  a 7.0M/day, b 3.0M/day'
 */
export function trendLine(t, top = 3) {
  if(!t) return '';

  const n = x => (x >= 1e9 ? `${(x / 1e9).toFixed(1)}G` : x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : String(Math.round(x)));
  const last = t.daysLeft === Infinity ? 'nothing was used' : `at this rate the budget lasts ${Math.round(t.daysLeft)} days`;
  const who = t.byPlatform.slice(0, top).map(p => `${p.platform} ${n(p.perDay)}/day`).join(', ');

  return `month: ${n(t.perDay)} tokens/day over ${t.hours}h; ${last}${who ? `\n  ${who}` : ''}`;
}
