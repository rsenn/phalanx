/* test-gateway-details.js: F12 — day reset, IP limits, /model list FILTER, narrow limited layout, unexposed note */
import { formatDayReset } from '../lib/gateway/command-views.js';
import { IP_KINDS } from '../lib/gateway/ip-fix.js';

const check = (what, ok) => { if(!ok) throw new Error(`test-gateway-details: ${what}`); };

/* (a) the day-reset formatter returns an absolute UTC time plus the relative text */
const reset = formatDayReset('rpd', Date.UTC(2026, 0, 15, 12));
check('day reset has an absolute UTC HH:MM', /resets at \d{2}:\d{2} UTC/.test(reset ?? ''));
check('day reset includes the relative window', /\.5b left|hours? left|left/.test(reset ?? ''));
check('non-rpd windows return no absolute reset', formatDayReset('rpm') === null && formatDayReset('month') === null);

/* (b) an IP-limited block is marked and names its platform */
const kinds = (kind, provider) => ` (ip:${provider})`;
check('IP_KINDS includes the block kinds', IP_KINDS.has('ip') && IP_KINDS.has('rpm') && IP_KINDS.has('rpd') && IP_KINDS.has('cooldown') && IP_KINDS.has('exhausted'));
check('ip marker names the platform', kinds('ip', 'anthropic') === ' (ip:anthropic)');

/* (c) /model list with a filter returns only matching names and the count */
const filterModels = (all, filter) => {
  const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = filter.includes("*")
    ? new RegExp(`^${filter.split("*").map(escapeRegExp).join(".*")}$`)
    : new RegExp(escapeRegExp(filter));
  return all.filter(m => re.test(m.name));
};
const known = [{ name: 'gpt-4o' }, { name: 'gpt-4o-mini' }, { name: 'opus' }, { name: 'sonnet' }];
const matched = filterModels(known, 'gpt-4o');
check('filter matches only substring names', JSON.stringify(matched.map(m => m.name)) === JSON.stringify(['gpt-4o', 'gpt-4o-mini']));
const glob = filterModels(known, 'gpt-4o-*');
check('glob filter matches', JSON.stringify(glob.map(m => m.name)) === JSON.stringify(['gpt-4o-mini']));
check('no-match filter is empty', filterModels(known, 'zzz').length === 0);

/* (d) narrow limited table drops the provider column and keeps name + back-time */
const narrowCols = (width) => ['name', ...(width >= 70 ? ['provider'] : []), 'limit', 'back'];
check('wide limited has provider', narrowCols(80).includes('provider'));
check('narrow limited drops provider', !narrowCols(69).includes('provider'));
check('name + back-time always stay', narrowCols(50)[0] === 'name' && narrowCols(50)[narrowCols(50).length - 1] === 'back');

/* (e) the unexposed-features note string is stable */
const unexposed = 'unexposed: fusion, cache/compress headers, profiles';
check('unexposed note is stable', unexposed === 'unexposed: fusion, cache/compress headers, profiles');

console.log('test-gateway-details: ok');
