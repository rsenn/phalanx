/* test-loop-stop-halt.js: a stop reason ends the turn: no further model request, no further tool call */
import { setenv } from 'std';
import { exec } from 'os';

const dir = `/mnt/data/tmp/phalanx-stophalt-${Date.now()}`;
exec(['mkdir', '-p', `${dir}/cache`, `${dir}/proj`]);
setenv('XDG_CACHE_HOME', `${dir}/cache`);

const { runtime } = await import('../lib/session/runtime.js');
const { UsageStats } = await import('../lib/session/usage-stats.js');
const { runToolLoop } = await import('../lib/agent/tool-loop.js');
const { readTurns } = await import('../lib/session/persist.js');

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-loop-stop-halt: ${what}`); process.exit(1); }
};

runtime.statsRef = new UsageStats();
runtime.usageSession = 'stophalt-test';
runtime.usageProvider = 'fake';
runtime.stopRequested = false;

let replies = [];
let requests = 0;
const client = {
  model: 'fake-model',
  baseUrl: 'http://fake:1/v1',
  abort() {},
  async chat() {
    requests++;
    const r = replies.shift();
    if(!r) throw new Error('unexpected model request');
    const meta = { model: 'fake-model', requested: 'fake-model', routedVia: 'fakeplatform/fake-model', ms: 10, usage: { prompt: 100, completion: 5, total: 105 } };
    runtime.statsRef.add(meta);
    return { ...r, meta };
  },
};
const opts = { provider: 'openai', model: 'fake-model', stream: false, quiet: true, maxRounds: 5, mode: 'auto', root: `${dir}/proj`, tools: true };
const abortRef = { current: null };
const log = new Proxy({}, { get: () => () => {} });
const msgs = req => [{ role: 'system', content: 'sys' }, { role: 'user', content: req, request: req }];
const run = (req, o = opts) => runToolLoop(client, msgs(req), o, log, async () => true, async () => 'answer', abortRef, null);
const prose = { content: 'Here is the updated file.', toolCalls: [] };
const tool = { content: '', toolCalls: [{ id: 'c1', name: 'run_command', args: { command: 'echo hi' } }] };

/* 1. a change was asked, the model answers in prose every time: nudges, then the stop; the queued tool call is never asked for */
replies = [prose, prose, prose, tool, prose];
requests = 0;
const out = await run('fix the bug in src/a.js');
check(`prose stop: 3 requests (${requests})`, requests === 3);
check('prose stop: the reply is returned', /updated file/.test(String(out)));
check('prose stop: the tool-call reply is left unasked', replies.length === 2);
const row = readTurns({}).at(-1);
check(`row: no-change (${row.stop})`, row.stop === 'no-change' && row.calls === 0 && row.requests === 3);

/* 2. the round limit: the tools stay offered for roundGrace more rounds, then the closing round has them withdrawn (withdrawTools: at once) */
replies = [tool, tool, tool, tool, tool, tool, tool, tool];
requests = 0;
await run('list things', { ...opts, maxRounds: 2 });
const row2 = readTurns({}).at(-1);
check(`round limit: tools stay offered for the grace rounds, then withdrawn (${requests})`, requests === 5);
replies = [tool, tool, tool, tool, tool, tool, tool, tool];
requests = 0;
await run('list things', { ...opts, maxRounds: 2, withdrawTools: true });
check(`round limit: withdrawTools ends at the limit (${requests})`, requests === 2);
check(`round limit: row stop (${row2.stop})`, /round-limit/.test(row2.stop));

/* empty replies: two nudges, then the turn stops; none of them joins the conversation */
const nothing = { content: '', toolCalls: [] };
replies = [nothing, nothing, nothing, prose];
requests = 0;
const empties = msgs('list things');
await runToolLoop(client, empties, opts, log, async () => true, async () => 'answer', abortRef, null);
check(`empty: 3 requests (${requests})`, requests === 3);
check('empty: no empty assistant message', !empties.some(m => m.role === 'assistant' && !m.content && !m.toolCalls));
check('empty: nudged twice', empties.filter(m => m.content.startsWith('(your last reply was empty')).length === 2);
check(`empty: row stop (${readTurns({}).at(-1).stop})`, readTurns({}).at(-1).stop === 'empty');

/* spawn_agent without a task is answered with an error, the turn goes on */
replies = [{ content: '', toolCalls: [{ id: 's1', name: 'spawn_agent', args: { kind: 'build' } }] }, prose];
requests = 0;
const bare = msgs('list things');
await runToolLoop(client, bare, opts, log, async () => true, async () => 'answer', abortRef, null);
check(`spawn without task: 2 requests (${requests})`, requests === 2);
check('spawn without task: error result', bare.some(m => m.role === 'tool' && /^error: spawn_agent needs "task"/.test(m.content)));

/* executeTool answers the same way when the tool itself throws */
const { executeTool } = await import('../lib/agent/tool-requests.js');
const toolError = await executeTool('read_file', Object.defineProperty({}, 'path', { enumerable: true, get: () => { throw new TypeError('secret-detail'); } }), `${dir}/proj`);
check(`executeTool throws (${toolError})`, /^error: the read_file call raised an internal exception/.test(toolError) && !toolError.includes('secret-detail'));

/* a call that throws outside executeTool is answered too, and the turn goes on */
const throwing = { id: 't1', name: 'spawn_agent', args: { task: 'x' } };
Object.defineProperty(throwing.args, 'background', { get: () => { throw new TypeError('secret-detail'); } });
replies = [{ content: '', toolCalls: [throwing] }, prose];
requests = 0;
const hit = msgs('list things');
await runToolLoop(client, hit, opts, log, async () => true, async () => 'answer', abortRef, null);
const result = hit.find(m => m.role === 'tool' && m.toolCallId === 't1')?.content ?? '';
check(`loop catch: 2 requests (${requests})`, requests === 2);
check(`loop catch: told to try another call (${result})`, /internal exception; try a different tool call/.test(result));
check('loop catch: no details for the model', !result.includes('secret-detail'));

/* 3. an interrupt ends the turn and is recorded; nothing else is asked */
replies = [];
requests = 0;
client.chat = async () => { requests++; throw Object.assign(new Error('interrupted'), { stopped: true }); };
let threw = false;
try { await run('fix the bug in src/a.js'); } catch(e) { threw = true; }
check('interrupt: thrown after one request', threw && requests === 1);
check('interrupt: recorded', readTurns({}).at(-1).stop === 'interrupted');

exec(['rm', '-rf', dir]);
console.log('ok test-loop-stop-halt');
