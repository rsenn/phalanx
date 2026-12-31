/**
 * proxy-pane: the lines of the proxy pane (/split proxy, Alt-8, /proxy):
 * the gateway's proxy settings, the last measurement and the time to the
 * response headers per platform, the tables in box lines.
 *
 * ```js
 * proxyPaneLines(60, settings, { probe, records })
 * // ['proxy', '', 'proxy     socks5h://10.0.0.1:9050 off', ..., '┌────────┬─…']
 * ```
 *
 *   number  width     cells of the pane
 *   object  settings  proxySettings() of proxy-probe.js, null without one
 *   object  seen      { probe, measuring, exits, records, cost }
 *
 *   returns  lines with SGR colours
 */
import { wrap } from 'terminal';
import { style } from 'terminal/style';
import { table } from './markdown.js';
import { fmtMs } from '../session/usage-stats.js';
import { proxied } from '../gateway/proxy-probe.js';
import { proxyLatency } from '../session/usage-baseline.js';
import { readUsage } from '../session/persist.js';
import { proxyInfo, signedMs } from '../gateway/state.js';
import { runtime } from '../session/runtime.js';
import { ERROR, FILE, OK, TIMES, WARN } from '../palette.js';

const head = s => `\x1b[1;38;2;45;212;191m${s}\x1b[0m`;
const dim = s => `\x1b[2m${s}\x1b[0m`;
const paint = (fg, s) => style(s, { fg });

const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/* added latency: red above a second, amber above 200 ms, else green */
const added = ms => paint(ms > 1000 ? ERROR : ms > 200 ? WARN : OK, signedMs(ms));
const time = ms => paint(TIMES, fmtMs(ms));

/* rows of cells -> box lines; `right` marks the columns aligned right */
const box = (rows, width, right = () => true) => {
  const line = r => `| ${r.map(c => String(c).replaceAll('|', '\\|')).join(' | ')} |`;
  const rule = `|${rows[0].map((_, i) => (i && right(i) ? '--:' : '---')).join('|')}|`;
  return table([line(rows[0]), rule, ...rows.slice(1).map(line)], width);
};

/* `label     value`, a long value wraps under itself */
const field = (label, value, width) => wrap(value, Math.max(10, width - 10)).map((l, i) => `${dim((i ? '' : label).padEnd(10))}${l}`);

const state = p => (p.active ? paint(OK, 'active') : p.enabled ? paint(WARN, 'enabled, not active') : paint(ERROR, 'off'));

/* the keys with a proxy of their own, one row per proxy */
function ownRows(keyProxies) {
  const by = new Map();
  for(const [platform, url] of keyProxies) (by.get(url) ?? by.set(url, []).get(url)).push(platform);

  return [['own proxy', 'platforms'], ...[...by].map(([url, ps]) => [paint(FILE, url), ps.join(', ')])];
}

export function proxyPaneLines(width, p, { probe = null, measuring = false, exits = [], records = [], cost = [] } = {}) {
  const out = [head('proxy'), ''];
  if(!p) return [...out, dim('(proxy settings need a dashboard session: /gateway login)')];

  out.push(...field('proxy', `${paint(FILE, p.url || '(none)')} ${state(p)}${p.mode && p.mode !== 'forward' ? ` (${p.mode})` : ''}`, width));
  out.push(...field('bypassed', p.bypass.length ? p.bypass.join(', ') : '(no platform, all go through it)', width));
  if(exits.length) out.push(...field('exit', exits.join(' → '), width));
  if(p.keyProxies.size) out.push(...box(ownRows(p.keyProxies), width, () => false));

  if(probe) {
    const row = (name, t) => [name, ...(t ? [t.connect, t.tls, t.ttfb, t.total].map(time) : [paint(ERROR, 'failed'), '', '', ''])];

    out.push('', head(`measured ${new Date(probe.at).toTimeString().slice(0, 8)}${measuring ? ' (measuring…)' : ''}`), ...wrap(dim(`against ${probe.url}`), width));
    out.push(...box([['', 'connect', 'tls', 'first byte', 'total'], row('direct', probe.direct), row('proxy', probe.proxy)], width));
    if(probe.overhead != null) out.push(...field('overhead', `${added(probe.overhead)} to the first byte of each request ${dim('(proxy connect is the hop to the proxy, the circuit shows in tls)')}`, width));
  } else out.push('', dim(measuring ? '(measuring…)' : '(not measured yet: /proxy probe)'));

  const groups = new Map();
  for(const r of records) if(r.platform && r.ttfbMs != null) (groups.get(r.platform) ?? groups.set(r.platform, []).get(r.platform)).push(r.ttfbMs);

  if(groups.size) {
    out.push('', head('this session'), dim('time to the response headers'));
    const rows = [...groups].map(([k, ms]) => [k, proxied(p, k) ? paint(OK, 'yes') : dim('no'), ms.length, time(median(ms)), time(Math.max(...ms))]);
    out.push(...box([['platform', 'proxy', 'reqs', 'median', 'max'], ...rows], width, i => i > 1));
  }

  if(cost.length) {
    out.push('', head('what the proxy adds'), ...wrap(dim('usage of the last 7 days, median time to the response headers'), width));
    out.push(...box([['platform', 'direct', 'proxied', 'added', 'reqs'], ...cost.map(c => [c.platform, time(c.direct), time(c.proxied), added(c.added), `${c.nDirect} / ${c.nProxied}`])], width));
  }

  return out;
}

/* the usage log is read at most twice a minute: the pane is redrawn often */
let cached = { at: 0, cost: [] };

function weekCost() {
  if(Date.now() - cached.at < 30000) return cached.cost;

  let cost = [];
  try {
    cost = proxyLatency(readUsage({ origin: runtime.gatewayRef?.enabled ? runtime.gatewayRef.origin : undefined, sinceMs: Date.now() - 7 * 86400e3 }));
  } catch(e) {}

  cached = { at: Date.now(), cost };
  return cost;
}

/* the pane's lines of this session's state */
export function proxyViewLines(width) {
  return proxyPaneLines(width, proxyInfo.settings, { ...proxyInfo, records: runtime.agent?.stats?.records ?? [], cost: weekCost() });
}
