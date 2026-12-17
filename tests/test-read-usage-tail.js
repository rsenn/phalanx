/* test-read-usage-tail.js: readUsage reads a big usage.jsonl from where sinceMs begins, and gives the rows a full read would */
import * as os from 'quickjs:os';
import * as std from 'std';

const dir = `${std.getenv('TMPDIR') || '/tmp'}/phalanx-test-usage-${Date.now()}`;
os.mkdir(dir, 0o700);
os.mkdir(`${dir}/phalanx`, 0o700);
std.setenv('XDG_CACHE_HOME', dir);

const { readUsage } = await import('../lib/session/persist.js');

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-read-usage-tail: ${what}`);
    std.exit(1);
  }
};

/* 30000 rows, one every 3 s (a day is 28800 s), the last 40 seconds out of order, one broken line, one row without `at` */
const now = Date.now();
const rows = [];
for(let i = 0; i < 30000; i++) rows.push({ at: now - (30000 - i) * 3000, origin: i % 2 ? 'a' : 'b', model: `m${i % 7}`, usage: { prompt: i } });
for(let i = 29980; i < 29990; i++) [rows[i], rows[i + 5]] = [rows[i + 5], rows[i]];

const lines = rows.map(r => JSON.stringify(r));
lines.splice(15000, 0, '{"at":123,"broken');
lines.splice(20000, 0, JSON.stringify({ model: 'no-at' }));
const f = std.open(`${dir}/phalanx/usage.jsonl`, 'w');
f.puts(lines.join('\n') + '\n');
f.close();

const naive = since => rows.filter(r => r.at >= since).map(r => r.at).sort((x, y) => x - y).join();
const got = (since, o) => readUsage({ sinceMs: since, origin: o }).map(r => r.at).sort((x, y) => x - y).join();

for(const [name, since] of [['1 h', now - 3600e3], ['24 h', now - 86400e3], ['2 min', now - 120e3], ['all', 1], ['future', now + 1000]]) check(`${name}: the same rows as a full read`, got(since) === naive(since));

check('an origin filter still applies', got(now - 3600e3, 'a') === rows.filter(r => r.at >= now - 3600e3 && r.origin === 'a').map(r => r.at).sort((x, y) => x - y).join());
check('a row without `at` is dropped when sinceMs is set', !readUsage({ sinceMs: now - 86400e3 }).some(r => r.model === 'no-at'));

/* a second call is served from memory, and a grown file is read again */
const t0 = Date.now();
readUsage({ sinceMs: now - 86400e3 });
check('a repeat call is fast', Date.now() - t0 < 100);

const g = std.open(`${dir}/phalanx/usage.jsonl`, 'a');
g.puts(JSON.stringify({ at: now + 500, origin: 'a', model: 'late' }) + '\n');
g.close();
check('a grown file shows its new row', readUsage({ sinceMs: now - 3600e3 }).some(r => r.model === 'late'));

os.exec(['rm', '-rf', dir]);
console.log('test-read-usage-tail: ok');
