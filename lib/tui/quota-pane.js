/**
 * quota-pane: the lines of the quota pane (/split quota, Alt-5): the month
 * budget, then a card per model with a meter per limit window.
 *
 * ```js
 * quotaPaneLines(width, gateway.quotaData())
 * // ['quota', 'month  ███····· 8% 166.9M/2.2G', '', 'google/gemini-3.5-flash', '  month    ██···· 15% 2.7k/18k', ...]
 * ```
 *
 *   number  width  cells of the pane
 *   object  data   gateway.quotaData(): { total: {used, budget}|null, rows: [{ id, rpm, rpd, tpm, month }] }
 *   string  current  platform/model in use: its card goes first
 *
 *   returns  lines with SGR colours; a hint when there is no data
 */
import { meter, quotaMark } from '../look.js';
import { fmtNum } from '../session/usage-stats.js';

const dim = s => `\x1b[2m${s}\x1b[0m`;
const clip = (s, n) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);
const LABEL = 8;

/* one window: "month    ███····  15% 2.7k/18k"; a window without a limit shows the use only */
function windowLine(label, w, width) {
  const bar = Math.max(6, Math.min(24, width - LABEL - 22));
  const p = w.limit > 0 ? w.used / w.limit : null;
  const text = p == null ? fmtNum(w.used) : `${Math.round(100 * p)}% ${dim(`${fmtNum(w.used)}/${fmtNum(w.limit)}`)}`;

  return `  ${dim(label.padEnd(LABEL))}${p == null ? ' '.repeat(bar) : meter(Math.min(1, p), bar)} ${text}`;
}

/* the tightest window of a card: { pct, what }, null when no window has a limit */
export function tightestOf(r) {
  const w = [['month', r.month], ['tok/min', r.tpm], ['req/min', r.rpm], ['req/day', r.rpd]].filter(([, x]) => x?.limit > 0).map(([what, x]) => ({ what, pct: Math.round((100 * x.used) / x.limit) }));

  return w.sort((a, b) => b.pct - a.pct)[0] ?? null;
}

export function quotaPaneLines(width, data, current = null) {
  const head = '\x1b[1mquota\x1b[0m';

  if(!data) return [head, '', dim('(no gateway quota: needs a gateway with a dashboard session)')];

  const out = [head];

  if(data.total) out.push(windowLine('month', { used: data.total.used, limit: data.total.budget }, width), dim('  budgeted tokens used'));

  /* the model in use first, then the fullest: what runs out first is on top */
  const rows = [...data.rows].sort((a, b) => (b.id === current) - (a.id === current) || (tightestOf(b)?.pct ?? -1) - (tightestOf(a)?.pct ?? -1));

  for(const r of rows) {
    const wins = [['month', r.month], ['tok/min', r.tpm], ['req/min', r.rpm], ['req/day', r.rpd]].filter(([, w]) => w);

    const t = tightestOf(r);

    out.push('', `\x1b[1m${clip(r.id, width - 12)}\x1b[0m${r.id === current ? dim(' in use') : ''} ${quotaMark(t)}`.trimEnd());
    if(wins.length) for(const [label, w] of wins) out.push(windowLine(label, w, width));
    else out.push(dim('  no limits'));
  }

  return out;
}
