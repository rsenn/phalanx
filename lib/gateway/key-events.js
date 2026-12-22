/**
 * key-events: a provider key that went unhealthy, or healthy again, as a `key` event. Fed with the key list of any look
 * at the gateway (the availability load, /gateway keys), so a change is seen at the next refresh without a request of
 * its own, and said once whichever look saw it first.
 *
 *   reportKeys(keys, name => name)   // keys: [{ id, platform, label?, status, lastHealthError? }]
 */
import { emit } from '../events.js';
import { fmtNum } from '../session/usage-stats.js';

const seen = new Map(); /* key id -> its status at the last look */
const quotaStep = new Map(); /* key id -> the 80/95/100% step of its monthly caps the last look reported */
const stuck = new Map(); /* platform -> the ids said to be unreachable, as 'id,id' */
const STUCK_MS = 30 * 60e3;
/* only a failure to reach the provider counts; "validation inconclusive (HTTP 429)" says the provider answered */
const TRANSPORT = /ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|socket|proxy|connect|timed? out|aborted/i;
const INCONCLUSIVE = /inconclusive|HTTP [45]\d\d/i;
let started = false;

/** @param {object[]} keys  @param {(platform: string) => string} [nameOf]  display name of a platform */
export function reportKeys(keys, nameOf = p => p) {
  const before = started ? new Map(seen) : null;
  started = true;
  reportUnreachable(keys, nameOf);
  seen.clear();
  for(const k of keys) seen.set(k.id, k.enabled === false ? 'disabled' : (k.status ?? 'unknown'));
  if(!before) return 0;

  let n = 0;
  for(const k of keys) {
    const was = before.get(k.id);
    const is = seen.get(k.id);
    if(was === undefined || was === is) continue;
    n++;
    const label = `${nameOf(k.platform) ?? k.platform}${k.label ? ` (${k.label})` : ''} key ${k.id}`;
    if(is === 'healthy') emit('key', `${label} is healthy again`, 'good');
    else emit('key', `${label}: ${was} -> ${is}${k.lastHealthError ? ` (${String(k.lastHealthError).slice(0, 80)})` : ''}`, is === 'error' ? 'bad' : 'warn');
  }
  return n;
}

/** forgets the last look (a new gateway) */
export const resetKeys = () => ((started = false), stuck.clear(), usedBefore.clear(), serving.clear(), quotaStep.clear());

/**
 * keys whose health check cannot connect (a dead proxy, DNS, a firewall) keep the status "healthy" in the gateway, so
 * the status change above never fires. A key with a health error and no healthy check for 30 minutes is unreachable;
 * the keys of one platform are said together, once, and again when the set changes or it clears.
 *
 *   reportUnreachable(keys, nameOf, now)   // keys: lastHealthError, lastHealthyAt 'YYYY-MM-DD HH:MM:SS' (UTC)
 */
export function reportUnreachable(keys, nameOf = p => p, now = Date.now()) {
  const by = new Map();

  for(const k of keys) {
    const at = Date.parse(`${String(k.lastHealthyAt ?? '').replace(' ', 'T')}Z`);
    if(k.enabled === false || !TRANSPORT.test(k.lastHealthError ?? '') || INCONCLUSIVE.test(k.lastHealthError) || !(now - at > STUCK_MS)) continue;
    (by.get(k.platform) ?? by.set(k.platform, []).get(k.platform)).push(k);
  }

  for(const [p, list] of by) {
    const ids = list.map(k => k.id).sort((a, b) => a - b).join(',');
    if(stuck.get(p) === ids) continue;
    stuck.set(p, ids);

    const since = String(list[0].lastHealthyAt).slice(0, 16);
    emit('key', `${list.length} ${nameOf(p) ?? p} key${list.length > 1 ? 's' : ''} cannot connect since ${since} UTC (${String(list[0].lastHealthError).slice(0, 70)}): is the proxy of the key reachable from the gateway?`, 'bad');
  }

  for(const p of [...stuck.keys()]) {
    if(by.has(p)) continue;
    stuck.delete(p);
    emit('key', `the ${nameOf(p) ?? p} keys connect again`, 'good');
  }
}

const usedBefore = new Map(); /* key id -> its month requests at the last look */
const serving = new Map(); /* platform -> the key that served last */

const left = ms => (ms >= 3600e3 ? `${Math.round(ms / 3600e3)}h` : `${Math.max(1, Math.round(ms / 60e3))}min`);

/**
 * a key switchover inside a provider with several keys, said when it was a limit that caused it: the gateway moves a
 * request to the next key by itself and benches the limited one, but a response does not say which key served. The
 * key whose request count grew since the last look is the one in use; when that is another key than before and the
 * earlier one has a cooldown now, "google: key 62 -> 86 (key 62 req/day limit, back in 3h)".
 *
 *   reportKeyUse(keys, nameOf, now)   // keys: [{ id, platform, enabled, monthlyUsage: { requests }, cooldowns: [{ source, expiresAtMs }] }]
 */
export function reportKeyUse(keys, nameOf = p => p, now = Date.now()) {
  const first = usedBefore.size === 0;
  const grew = new Map();

  for(const k of keys) {
    const n = k.monthlyUsage?.requests ?? 0;
    if(!first && n > (usedBefore.get(k.id) ?? n)) (grew.get(k.platform) ?? grew.set(k.platform, []).get(k.platform)).push(k);
    usedBefore.set(k.id, n);

    /* a monthly cap crossed 80/95/100% since the last look: said once per step (and again after it rolls back under) */
    let level = 0;
    for(const [used, cap] of [[k.monthlyUsage?.requests, k.monthlyRequestCap], [k.monthlyUsage?.tokens, k.monthlyTokenCap]]) {
      if(!cap || !used) continue;
      const f = used / cap;
      if(f >= 1) level = Math.max(level, 3);
      else if(f >= 0.95) level = Math.max(level, 2);
      else if(f >= 0.8) level = Math.max(level, 1);
    }
    const was = quotaStep.get(k.id);
    if(level !== was && (was !== undefined || level !== 0)) {
      quotaStep.set(k.id, level);
      const frac = l => l === 3 ? 100 : l === 2 ? 95 : l === 1 ? 80 : 0;
      const which = k.monthlyRequestCap ? `requests (${k.monthlyUsage?.requests ?? 0}/${k.monthlyRequestCap})` : `tokens (${fmtNum(k.monthlyUsage?.tokens ?? 0)}/${fmtNum(k.monthlyTokenCap)})`;
      if(level > (was ?? 0)) emit('key', `${nameOf(k.platform) ?? k.platform}: key ${k.id} at ${frac(level)}% of the monthly ${which}`, level === 3 ? 'bad' : 'warn');
      else emit('key', `${nameOf(k.platform) ?? k.platform}: key ${k.id} back under ${frac(was)}% of the monthly ${which}`, 'good');
    }
  }

  for(const [p, list] of grew) {
    if(list.length !== 1) continue; /* several keys served since the last look: no clear one */

    const cur = list[0];
    const prevId = serving.get(p);
    serving.set(p, cur.id);
    if(prevId === undefined || prevId === cur.id) continue;

    const prev = keys.find(k => k.id === prevId);
    const cd = (prev?.cooldowns ?? []).filter(c => c.expiresAtMs > now).sort((a, b) => a.expiresAtMs - b.expiresAtMs)[0];
    if(!cd) continue; /* the gateway rotated by itself, no limit behind it */

    emit('key', `${nameOf(p) ?? p}: key ${prevId} -> ${cur.id} (key ${prevId} ${cd.source} limit, back in ${left(cd.expiresAtMs - now)})`, 'warn');
  }
}
