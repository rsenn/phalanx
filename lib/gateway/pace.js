/**
 * pace: which limit of the routed model this session will hit first, by the rate it spends at now.
 *
 * ```js
 * paceWindows(gateway.modelQuota(last), recentRate(stats.records))
 * // [{ tag: 'rpd', f: 0.05, ttxMs: 3.2e6, hit: true }, { tag: 'mo', f: 0.27, ttxMs: null, hit: false }, ...]
 * ```
 *
 *   object  q     { rpm, rpd, tpm, month }: { used, limit } each (gateway.modelQuota)
 *   object  rate  { req, tok } spent per millisecond by this session lately, null when idle
 *
 *   returns  the windows with a limit, the ones the pace hits before they reset first (by time left), then the others
 *            by how full they are; tag is rpm | rpd | tpm | mo, f the fraction used, ttxMs the time to the limit
 */
const WINDOWS = [['rpm', 'rpm', 'req'], ['rpd', 'rpd', 'req'], ['tpm', 'tpm', 'tok'], ['mo', 'month', 'tok']];

/** ms until the window resets: minute windows slide (60 s), the day ends at 00:00 UTC, the month on the 1st */
export function windowEnd(tag, now = Date.now()) {
  if(tag === 'rpm' || tag === 'tpm') return 60e3;

  const d = new Date(now);
  return (tag === 'rpd' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)) - now;
}

/** the spend of the last `spanMs` (15 min) as { req, tok } per ms, null with fewer than 2 requests in it */
export function recentRate(records, now = Date.now(), spanMs = 15 * 60e3) {
  const rs = records.filter(r => now - r.at <= spanMs && !r.error);
  if(rs.length < 2) return null;

  const from = Math.min(...rs.map(r => r.at - (r.ms ?? 0)));
  const span = Math.max(60e3, now - from);

  return { req: rs.length / span, tok: rs.reduce((n, r) => n + (r.usage?.total ?? 0), 0) / span };
}

export function paceWindows(q, rate, now = Date.now()) {
  const out = [];

  for(const [tag, key, unit] of WINDOWS) {
    const w = q?.[key];
    if(!(w?.limit > 0)) continue;

    const per = rate?.[unit] ?? 0;
    const ttxMs = per > 0 ? Math.max(0, (w.limit - w.used) / per) : null;
    out.push({ tag, f: w.used / w.limit, used: w.used, limit: w.limit, ttxMs, hit: ttxMs != null && ttxMs < windowEnd(tag, now) });
  }

  return out.sort((a, b) => (b.hit - a.hit) || (a.hit ? a.ttxMs - b.ttxMs : b.f - a.f));
}

/** "3h", "40min", "50s" */
export const spanShort = ms => (ms >= 3600e3 ? `${Math.round(ms / 3600e3)}h` : ms >= 60e3 ? `${Math.round(ms / 60e3)}min` : `${Math.max(1, Math.round(ms / 1e3))}s`);
