/**
 * gateway-report: which providers of a freellmapi gateway answer and still
 * have models that are not exhausted - the probe printed at startup and by
 * `/gateway status`.
 *
 * ```js
 * const r = await gatewayReport(gateway, availability);
 * console.log(reportText(r, tui.width));
 * ```
 */

import { stripAnsi } from 'terminal';
import { piped } from '../ansi.js';
import { untilText, loadAvailability } from './availability.js';
import { note } from '../look.js';
import { emit } from '../events.js';
import { runtime } from '../session/runtime.js';
import { Model } from '../data/model.js';

/** glyph and colour per provider state */
const STATE = { ok: ['●', '38;2;74;222;128'], limited: ['◐', '38;2;251;191;36'], spent: ['⊘', '38;2;251;146;60'], invalid: ['✗', '31'], unknown: ['○', '90'] };

/** G1: last reported status per provider platform, to emit only on a transition */
const prevProviderStatus = new Map();

/** emit a single provider-status transition (healthy <-> rate_limited/invalid), once per transition */
function noteProviderStatus(platform, st) {
  const prev = prevProviderStatus.get(platform);
  if(prev === st) return;
  prevProviderStatus.set(platform, st);
  const active = st === 'rate_limited' || st === 'invalid';
  if(prev === 'healthy' && active) return void emit('gateway', `${platform}: provider rate limited or invalid`, 'warn');
  if(prev && prev !== 'healthy' && st === 'healthy') return void emit('gateway', `${platform}: provider healthy again`, 'good');
}

/**
 * Asks the gateway for its providers (health, keys) and, with availability
 * data, counts per provider the model rows that can serve a request now.
 *
 * @param {object} gateway  a Gateway (lib/gateway/freellm.js)
 * @param {object|null} availability  loadAvailability() result, null without a dashboard session
 * @param {object|null} backoffState  {since, tries, until} or null
 * @returns {Promise<{counts: object, rows: object[], detailed: boolean, backoff: object|null}>}
 */
export async function gatewayReport(gateway, availability = null, backoffState = null) {
  const { providers = [], counts = {} } = await gateway.providers();
  const ready = new Map();
  const total = new Map();
  const now = Date.now();

  /* byRow is keyed "platform/modelId"; a row with no block can serve */
  for(const [k, blocks] of availability?.byRow ?? []) {
    const p = Model.fromRoute(k).provider;
    total.set(p, (total.get(p) ?? 0) + 1);
    if(!blocks.length) ready.set(p, (ready.get(p) ?? 0) + 1);
  }

  const rows = providers
    .filter(p => p.keys > 0 || p.status !== 'unknown')
    .map(p => {
      const t = total.get(p.platform) ?? 0;
      const r = ready.get(p.platform) ?? 0;
      const state = p.status === 'healthy' ? (availability && t === 0 ? 'unknown' : availability && r === 0 ? 'spent' : 'ok') : p.status === 'rate_limited' ? 'limited' : p.status === 'invalid' ? 'invalid' : 'unknown';
      if(p.platform && p.status) noteProviderStatus(p.platform, p.status); /* G1: emit provider transitions */
      const resume = p.resume_at ? untilText(Date.parse(p.resume_at), now) : '';
      return { platform: p.platform, name: p.platform, status: p.status, state, keys: p.keys, ready: r, total: t, resume, error: p.last_error ?? '' };
    });

  return { counts, rows, detailed: !!availability, backoff: backoffState };
}

/** words wrapped to `cols` visible columns, joined by two spaces */
function flow(words, cols, indent) {
  const lines = [];
  let line = '';
  for(const w of words) {
    const wl = stripAnsi(w).length;
    if(line && stripAnsi(line).length + 2 + wl > cols - indent) lines.push(line), (line = w);
    else line = line ? `${line}  ${w}` : w;
  }
  if(line) lines.push(line);
  return lines.join(`\n${' '.repeat(indent)}`);
}

/**
 * the report as text: a headline with the counts, then one coloured entry per
 * provider (● healthy, ◐ rate limited, ⊘ healthy but every model exhausted,
 * ✗ invalid key, ○ unknown), with ready/total model rows when known.
 *
 * @param {{counts: object, rows: object[], detailed: boolean}} report
 * @param {number} [cols]  width to wrap at, 0 for none
 */
export function reportText(report, cols = 100) {
  const { counts, rows, detailed } = report;
  const paint = (state, s) => (piped ? s : `\x1b[${STATE[state][1]}m${s}\x1b[39m`);
  const glyph = state => paint(state, STATE[state][0]);

  const ok = rows.filter(r => r.state === 'ok');
  const usable = ok.reduce((n, r) => n + r.ready, 0);
  const head = [
    paint('ok', `${counts.healthy ?? ok.length} healthy`),
    counts.rate_limited ? paint('limited', `${counts.rate_limited} rate limited`) : '',
    counts.invalid ? paint('invalid', `${counts.invalid} invalid`) : '',
    detailed && rows.some(r => r.state === 'spent') ? paint('spent', `${rows.filter(r => r.state === 'spent').length} exhausted`) : '',
    report.backoff ? `gateway not answering since ${new Date(report.backoff.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${report.backoff.tries} tries), next try ${new Date(report.backoff.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '',
  ].filter(Boolean);

  const entry = r => {
    const n = detailed && r.total ? ` ${r.ready}/${r.total}` : '';
    const extra = r.state === 'limited' && r.resume ? ` ${r.resume}` : r.state === 'invalid' ? ' bad key' : '';
    return `${glyph(r.state)} ${r.state === 'unknown' ? paint('unknown', r.name) : r.name}${paint(r.state === 'ok' ? 'unknown' : r.state, n + extra)}`;
  };

  const order = ['ok', 'spent', 'limited', 'invalid', 'unknown'];
  const sorted = [...rows].sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state) || b.ready - a.ready || a.name.localeCompare(b.name));
  const title = piped ? 'gateway providers' : `\x1b[1;38;2;45;212;191m⛁ gateway providers\x1b[0m`;
  const tail = detailed ? `${usable} model rows can serve now` : 'no dashboard session (/gateway login): model rows are not counted, only the monthly totals are known (/gateway usage); without the per-model limits and daily windows a failing provider is skipped from the error\'s attempt trail alone';

  return [`${title}  ${head.join(' · ')}`, `  ${flow(sorted.map(entry), cols || 100, 2)}`, piped ? `  ${tail}` : `  \x1b[2m${tail}\x1b[0m`].join('\n');
}

/* which providers of the gateway answer and still have models left (lib/gateway/gateway-report.js); refresh reloads the limits first */
export async function probeGateway(refresh) {
  const { autoExitBackoff, gateway, tui } = runtime;
  if(gateway.isBridge) return note("a chat-bridge reports its sites: /gateway providers, /gateway limited");
  if(refresh && gateway.hasLimits) runtime.availability = await loadAvailability(gateway).catch(() => runtime.availability);
  return reportText(await gatewayReport(gateway, gateway.hasLimits ? runtime.availability : null, autoExitBackoff.state()), tui?.active ? tui.width - 6 : 100);
}
