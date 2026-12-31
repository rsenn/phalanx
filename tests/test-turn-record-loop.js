/* test-turn-record-loop.js: runToolLoop writes one turns.jsonl row per loop, with a fake model, and never fails the turn on it */
import { setenv, loadFile } from 'std';
import { exec } from 'os';

const dir = `/mnt/data/tmp/phalanx-turnrec-${Date.now()}`;
exec(['mkdir', '-p', `${dir}/cache`, `${dir}/proj`]);
setenv('XDG_CACHE_HOME', `${dir}/cache`);

const { runtime } = await import('../lib/session/runtime.js');
const { UsageStats } = await import('../lib/session/usage-stats.js');
const { runToolLoop } = await import('../lib/agent/tool-loop.js');
const { readTurns, turnsPath } = await import('../lib/session/persist.js');

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-turn-record-loop: ${what}`); process.exit(1); }
};

runtime.statsRef = new UsageStats();
runtime.usageSession = 'turnrec-test';
runtime.usageProvider = 'fake';
runtime.stopRequested = false;

const replies = [
  { content: '', toolCalls: [{ id: 'c1', name: 'list_directory', args: { path: '.' } }] },
  { content: 'The directory is empty.', toolCalls: [] },
];
const client = {
  model: 'fake-model',
  baseUrl: 'http://fake:1/v1',
  abort() {},
  async chat() {
    const r = replies.shift();
    const meta = { model: 'fake-model', requested: 'fake-model', routedVia: 'fakeplatform/fake-model', ms: 120, usage: { prompt: 500, completion: 20, total: 520 } };
    runtime.statsRef.add(meta);
    return { ...r, meta };
  },
};

const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'list the files', request: 'list the files' }];
const opts = { provider: 'openai', model: 'fake-model', stream: false, quiet: true, maxRounds: 5, mode: 'auto', root: `${dir}/proj`, tools: true };
const abortRef = { current: null };
const logged = [];
const log = new Proxy({}, { get: (_, name) => text => void (name === 'toolResults' && logged.push(text)) });

const out = await runToolLoop(client, messages, opts, log, async () => true, async () => '', abortRef, null);
check('the loop answered', /empty/.test(String(out)));
check(`session.log has the call: ${logged}`, logged.length === 1 && logged[0].startsWith('list_directory({"path":"."})\n'));

const rows = readTurns({});
check(`one row (${rows.length}) in ${turnsPath()}`, rows.length === 1);
const r = rows[0];
check('who', r.session === 'turnrec-test' && r.origin === 'http://fake:1/v1' && r.v === 1);
check('rounds and tools', r.rounds === 1 && r.calls === 1 && r.tools.list_directory === 1 && r.seq.join() === 'list_directory');
check('requests and tokens', r.requests === 2 && r.tokens.prompt === 1000 && r.models.join() === 'fakeplatform/fake-model');
check('outcome', r.stop === 'ok' && r.endedInProse === true && r.edits === 0 && r.change === false && r.task === 'list the files');

/* a second loop in the same session records `sinceLastMs` */
replies.push({ content: 'Done.', toolCalls: [] });
await runToolLoop(client, [{ role: 'system', content: 's' }, { role: 'user', content: 'x', request: 'x' }], opts, log, async () => true, async () => '', abortRef, null);
const two = readTurns({});
check('two rows, the second after the first', two.length === 2 && two[1].sinceLastMs >= 0 && two[1].rounds === 0);

/* an exception is recorded and rethrown */
client.chat = async () => { throw Object.assign(new Error('interrupted'), { stopped: true }); };
let threw = false;
try { await runToolLoop(client, [{ role: 'system', content: 's' }, { role: 'user', content: 'y', request: 'y' }], opts, log, async () => true, async () => '', abortRef, null); } catch(e) { threw = true; }
const three = readTurns({});
check('interrupted: thrown and recorded', threw && three.at(-1).stop === 'interrupted');

exec(['rm', '-rf', dir]);
console.log('ok test-turn-record-loop');
