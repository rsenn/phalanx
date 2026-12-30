/* test-facts.js: sessions share probes, ratings and claims through one log; compaction drops only obsolete lines */
import { setenv, getenv, loadFile } from 'std';

setenv('XDG_CACHE_HOME', `${getenv('TMPDIR') || '/tmp'}/test-facts-${Date.now()}`);
const { appendFact, compactFacts, factsPath, FactLog } = await import('../lib/session/facts.js');
const { Ratings, foldFacts } = await import('../lib/gateway/rating.js');
const { Exploration, explorationPath } = await import('../lib/gateway/exploration.js');
const { mkdir } = await import('quickjs:os');
const { cacheDir } = await import('../lib/session/session-cache.js');

const check = (what, ok) => {
  if(!ok) throw new Error(`test-facts: ${what}`);
};
mkdir(getenv('XDG_CACHE_HOME'));
mkdir(cacheDir());
const now = Date.now();
const lines = () => loadFile(factsPath()).split('\n').filter(Boolean).map(l => JSON.parse(l));

/* two instances stand for two sessions */
const a = new Ratings('http://g'),
  b = new Ratings('http://g');
a.get('m');
b.get('m');
a.recordResult('m', { ok: true, ms: 1000 });
b.recordResult('m', { ok: true, ms: 1000 });
b.recordResult('m', { ok: false, error: '429 rate limit' });
check('neither session drops the other result', new Ratings('http://g').get('m').ok === 2 && new Ratings('http://g').get('m').fail === 0);

appendFact({ t: 'probe', key: 'http://g|p', entry: { ok: false, at: now - 1000, error: 'old' } });
appendFact({ t: 'claim', key: 'http://g|c', until: now + 60e3, pid: 1 });
appendFact({ t: 'claim', key: 'http://g|gone', until: now - 1, pid: 1 });
appendFact({ t: 'probe', key: 'http://g|p', entry: { ok: true, v: 3, at: now, error: 'n€w' } });

const ex = new Exploration('http://g');
check('the newest probe wins, non-ASCII survives', ex.get('p').ok && ex.get('p').error === 'n€w');
check('a model another session is probing is not probed', ex.run(['c'], () => check('no client', false)) === 1 && !ex.pending.has('c'));

let seen = [];
let resets = 0;
const reader = new FactLog(
  f => seen.push(f),
  () => (resets++, (seen = []))
);
reader.sync(true);

check('compaction drops something', compactFacts(foldFacts, { everyMs: 0 }));
const kept = lines();
check('a header, the newest probe, the live claim, the summed rating', kept.length === 4 && kept[0].t === 'gen' && kept.filter(f => f.t === 'probe').length === 1 && kept.filter(f => f.t === 'claim').length === 1 && kept.find(f => f.t === 'rec').rec.ok === 2);
check('nothing obsolete: the file is left alone', !compactFacts(foldFacts, { everyMs: 0 }));

reader.sync(true);
check('a reader starts over', resets === 1 && seen.filter(f => f.t === 'probe').length === 1);
a.recordResult('m', { ok: true, ms: 1000 });
check('counts go on from the compacted log', b.get('m') && new Ratings('http://g').get('m').ok === 3);
check('live state is not written', (ex.setLive({ p: { at: now, reachable: true } }), ex.get('p').live && !loadFile(factsPath()).includes('reachable')));
check('nothing writes the old file', loadFile(explorationPath()) === null);

console.log('test-facts: ok');
