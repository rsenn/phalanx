/* test-persist.js: usage rows, quota snapshots and cooldowns survive in the cache directory */
import { setenv, loadFile } from 'std';
import { readProvider, updateProvider, providerPath } from '../lib/session/provider-files.js';
import { usageRow, appendUsage, readUsage, saveQuota, readQuotaLog, trimLogs, usagePath, appendEvent, readEvents } from '../lib/session/persist.js';
import { recordCooldownEvent, getLearnedCooldown, recordLocalFailure, saveCooldowns, loadCooldowns } from '../lib/gateway/availability.js';
import { UsageStats } from '../lib/session/usage-stats.js';
import { remove, stat } from 'quickjs:os';

const dir = `/tmp/phalanx-test-persist-${Date.now()}`;
setenv('XDG_CACHE_HOME', dir);
const check = (what, ok) => {
  if(!ok) throw new Error(`test-persist: ${what}`);
};

const now = Date.now();
const rec = (o = {}) => ({ at: now, model: 'kimi', routedVia: 'kilo/kimi', platform: 'kilo', usage: { prompt: 10, completion: 5, total: 15 }, ms: 1200, messages: ['SECRET'], ...o });

check('row keeps no messages', !('messages' in usageRow('o', 's', rec())) && usageRow('o', 's', rec()).usage.total === 15);
check('kind: the delegate kind of a sub-agent row, absent otherwise', usageRow('o', 's', rec({ kind: 'docs' }), 'sub-agent').kind === 'docs' && !('kind' in JSON.parse(JSON.stringify(usageRow('o', 's', rec({}))))));
check('proxied: kept as true and as false, absent when unknown', usageRow('o', 's', rec({ proxied: true })).proxied === true && usageRow('o', 's', rec({ proxied: false })).proxied === false && !('proxied' in JSON.parse(JSON.stringify(usageRow('o', 's', rec({}))))));
check('attempt: the first try is not written, a retry is', !('attempt' in JSON.parse(JSON.stringify(usageRow('o', 's', rec({ attempt: 0 }))))) && usageRow('o', 's', rec({ attempt: 2 })).attempt === 2);
check('error is one short line', usageRow('o', 's', rec({ error: new Error('boom\nsecond line') })).error === 'boom');

appendUsage('http://a', 'sess', rec());
appendUsage('http://a', 'sess', rec({ at: now - 10 * 86400e3 }));
appendUsage('http://b', 'sess', rec());
check('rows are read back by origin', readUsage({ origin: 'http://a' }).length === 2);
check('and by age', readUsage({ origin: 'http://a', sinceMs: now - 86400e3 }).length === 1);

const past = new UsageStats();
past.records = readUsage({ origin: 'http://a' });
check('they feed the /usage summary', past.summary('last 7 days').startsWith('last 7 days: 2 requests'));

appendUsage('http://a', 'sess', rec({ at: now - 200 * 86400e3 }));
trimLogs(now);
check('old rows are trimmed', readUsage({}).every(r => r.at > now - 91 * 86400e3));

saveQuota('http://a', { usage: { tokens: 5, month: '2026-11' }, budget: { totalUsed: 1, totalBudget: 2 } });
saveQuota('http://a', { usage: { tokens: 6, month: '2026-11' } });
check('one history line per 15 minutes', readQuotaLog({ origin: 'http://a' }).length === 1 && readQuotaLog({ origin: 'http://a' })[0].tokens === 5);
check('no snapshot is stored', !readProvider('freellm', 'http://a').quota);

loadCooldowns('freellm', 'http://a');
recordCooldownEvent('kilo/x', 'failure', now - 60000);
recordCooldownEvent('kilo/x', 'success', now);
recordLocalFailure('some-model', { status: 429 }, now);
saveCooldowns();
check('learned cooldown kept', getLearnedCooldown('kilo/x') === 60000);
loadCooldowns('freellm', 'http://a');
check('cooldowns load without error and keep the value', getLearnedCooldown('kilo/x') === 60000);

/* N6: a write merges into what is on disk; an instance only overrides the models it changed itself */
loadCooldowns('freellm', 'http://a');
/* another writer adds a learned model and a shadow block while we hold ours */
updateProvider('freellm', 'http://a', { cooldowns: {
  learned: { ...readProvider('freellm', 'http://a').cooldowns?.learned, 'writer-model': { lastFailure: now - 90000, avgCooldown: 90000 } },
  shadow: { ...(readProvider('freellm', 'http://a').cooldowns?.shadow ?? {}), 'writer-shadow': { until: now + 600000, reason: 'from the other writer' } },
} });
/* we change a third model, then save */
recordCooldownEvent('kilo/y', 'failure', now - 30000);
recordCooldownEvent('kilo/y', 'success', now);
saveCooldowns();
const merged = readProvider('freellm', 'http://a').cooldowns ?? {};
check('our learned model is in the file', merged.learned?.['kilo/y']?.avgCooldown === 30000);
check('the other writer\'s learned model is kept', merged.learned?.['writer-model']?.avgCooldown === 90000);
check('the other writer\'s shadow block is kept', merged.shadow?.['writer-shadow']?.until === now + 600000);
check('our earlier learned model is kept', merged.learned?.['kilo/x']?.avgCooldown === 60000);
remove(usagePath());
/* events of the kept kinds outlive the session */
{
  const at = Date.now();
  check('a failover event is kept', appendEvent({ at, kind: 'failover', level: 'warn', text: 'a -> b' }) === true);
  check('a quota event is kept', appendEvent({ at, kind: 'quota', level: 'warn', text: 'budget 80%' }) === true);
  check('an exploration event is not', appendEvent({ at, kind: 'explore', level: 'info', text: 'x is usable' }) === false);
  const rows = readEvents({ sinceMs: at - 1000 });
  const mine = rows.filter(r => r.text === 'a -> b' || r.text === 'budget 80%');
  check('read back in order', mine.length === 2 && mine[0].kind === 'failover' && mine[1].text === 'budget 80%');
  check('an old event is trimmed at startup', appendEvent({ at: at - 40 * 86400e3, kind: 'proxy', level: 'info', text: 'old' }) && (trimLogs(at), readEvents().every(r => r.text !== 'old')));
}

console.log('test-persist: ok');

/* provider files: per URL, private, an undefined value removes a key */
updateProvider('freellm', 'http://a', { token: 't\u00f6k', models: [{ id: 'm' }] });
updateProvider('freellm', 'http://b', { token: 'other' });
check('grouped by URL', readProvider('freellm', 'http://a').token === 't\u00f6k' && readProvider('freellm', 'http://b').token === 'other');
check('the other keys stay', readProvider('freellm', 'http://a').models.length === 1);
updateProvider('freellm', 'http://a', { token: undefined });
check('undefined removes', !('token' in JSON.parse(loadFile(providerPath('freellm')))['http://a']));
check('mode 0600', (stat(providerPath('freellm'))[0].mode & 0o777) === 0o600);
check('one file per provider', !readProvider('bridge', 'http://a').models);
console.log('test-persist: provider files ok');
