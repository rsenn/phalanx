/**
 * command-views.js - unified view formatters for /gateway, /model, and /usage.
 * Answers the three core user questions:
 *   1. /gateway -> "can I keep going?"
 *   2. /model   -> "when does it come back?"
 *   3. /usage   -> "which key regains quota in the next days?"
 */

import { listItems } from './designator.js';
import { untilText, backText, kindsText } from './availability.js';
import { fmtNum } from '../session/usage-stats.js';
import { windowEnd } from './pace.js';

/** the exact day reset (UTC 00:00) for an rpd window, as an absolute `HH:MM UTC` alongside the relative time */
export function formatDayReset(tag, now = Date.now()) {
  if(tag !== 'rpd') return null; /* minute and month windows don't have a fixed 00:00 UTC reset to show */
  const at = now + windowEnd('rpd', now);
  const d = new Date(at);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `resets at ${hh}:${mm} UTC (${Math.round((now + windowEnd('rpd', now) - now) / 36e5)}h left)`;
}

/** Formats response for "can I keep going" (/gateway) */
export function formatGatewayCanIKeepGoing(gateway, av, currentRoute) {
  if(!gateway?.enabled) return 'no quota-forecast: the gateway is not answering /v1/quota-forecast';

  const lines = [];
  const remaining = gateway.remaining ?? '?';
  const limit = gateway.limit ?? '?';
  const pct = gateway.remaining != null && gateway.limit ? Math.round(100 * (1 - gateway.remaining / gateway.limit)) : '?';

  lines.push(`route: ${currentRoute || 'auto'}`);
  lines.push(`capacity: ${remaining} / ${limit} requests remaining (${pct}% used)`);

  if(gateway.forecast) {
    lines.push(`forecast: ${gateway.forecast}`);
  }

  return lines.join('\n');
}

/** Formats response for "when does it come back" (/model) */
export function formatModelWhenDoesItComeBack(av, modelFilter) {
  if(!av) return 'unknown model: no availability data from gateway';

  const entries = [];
  for(const [id, entry] of av.byModel.entries()) {
    if(modelFilter && !listItems(modelFilter.toLowerCase()).some(f => id.toLowerCase().includes(f))) continue;
    if(entry.until != null || entry.blocked || entry.permanent) {
      entries.push({
        id,
        back: backText(entry),
        kinds: kindsText(entry),
        until: entry.until
      });
    }
  }

  if(!entries.length) {
    if(modelFilter) return `unknown model: ${modelFilter} is not a route of the gateway or has no active rate limits`;
    return 'all models are ready (no rate limits or cooldowns active)';
  }

  entries.sort((a, b) => (a.until ?? Infinity) - (b.until ?? Infinity));

  const lines = ['model                    resets                    reason', '------------------------------------------------------------'];
  for(const e of entries) {
    lines.push(`${e.id.padEnd(24)} ${e.back.padEnd(25)} ${e.kinds}`);
    const exact = formatDayReset('rpd');
    if(exact && e.kinds.includes('rpd')) lines.push(`                           ${exact}`);
  }
  return lines.join('\n');
}

/** Formats response for "which key regains quota in the next days" (/usage) */
export function formatUsageWhichKeyRegainsQuota(keyData, mode = 'day') {
  if(!keyData || !keyData.keys || !keyData.keys.length) {
    return 'no key data: the dashboard session has no per-key usage';
  }

  const lines = [`key usage & resets (${mode} view):`, ''];
  const keys = keyData.keys;

  for(const k of keys) {
    const name = k.name || k.id;
    const reqUsed = k.monthlyUsage?.requests ?? 0;
    const reqCap = k.monthlyRequestCap ? fmtNum(k.monthlyRequestCap) : 'unlimited';
    const tokUsed = k.monthlyUsage?.tokens ?? 0;
    const tokCap = k.monthlyTokenCap ? fmtNum(k.monthlyTokenCap) : 'unlimited';

    lines.push(`key: ${name} (${k.platform})`);
    lines.push(`  requests: ${fmtNum(reqUsed)} / ${reqCap}`);
    lines.push(`  tokens:   ${fmtNum(tokUsed)} / ${tokCap}`);
    if(k.cooldowns && k.cooldowns.length) {
      lines.push(`  active cooldowns: ${k.cooldowns.length}`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd();
}
