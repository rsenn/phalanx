/* test-fuzzy-repeat-done.js: a grep spelled differently is refused as a repeat; --done-tool ends the turn */
import { setenv } from 'std';
import { exec } from 'os';

const dir = `/mnt/data/tmp/phalanx-fuzzy-${Date.now()}`;
exec(['mkdir', '-p', `${dir}/cache`, `${dir}/proj`]);
setenv('XDG_CACHE_HOME', `${dir}/cache`);

const { runtime } = await import('../lib/session/runtime.js');
const { UsageStats } = await import('../lib/session/usage-stats.js');
const { runToolLoop } = await import('../lib/agent/tool-loop.js');
const { readTurns } = await import('../lib/session/persist.js');

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-fuzzy-repeat-done: ${what}`); process.exit(1); }
};

runtime.statsRef = new UsageStats();
runtime.usageSession = 'fuzzy-test';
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

const grep = (id, path, extra = {}) => ({ content: '', toolCalls: [{ id, name: 'grep', args: { pattern: 'foo', path, ...extra } }] });

/* 1. the second grep is the first one spelled differently: not run, the model is told why */
replies = [grep('a', 'lib/'), grep('b', './lib', { context: 2 }), prose];
requests = 0;
const m = msgs('where is foo?');
await runToolLoop(client, m, opts, log, async () => true, async () => 'answer', abortRef, null);
const results = m.filter(x => x.role === 'tool');
check(`two grep results (${results.length})`, results.length === 2);
check('the first ran', !/^error: this grep asks/.test(results[0].content));
check('the second is refused as a repeat', /^error: this grep asks what your previous grep asked/.test(results[1].content));

/* 2. another pattern is not a repeat */
replies = [grep('a', 'lib/'), { content: '', toolCalls: [{ id: 'b', name: 'grep', args: { pattern: 'bar', path: 'lib/' } }] }, prose];
const m2 = msgs('where is foo?');
await runToolLoop(client, m2, opts, log, async () => true, async () => 'answer', abortRef, null);
check('another pattern runs', !m2.filter(x => x.role === 'tool').some(x => /^error: this grep asks/.test(x.content)));

/* 3. --done-tool: a done call ends the turn with its summary; without it the tool is not offered */
let offered = [];
const cl = { ...client, async chat(msgs_, o) { offered = (o?.tools ?? []).map(t => t.name); return client.chat(msgs_, o); } };
replies = [{ content: '', toolCalls: [{ id: 'd', name: 'done', args: { summary: 'all finished' } }] }];
const out = await runToolLoop(cl, msgs('do it'), { ...opts, doneTool: true }, log, async () => true, async () => 'answer', abortRef, null);
check('done tool offered', offered.includes('done'));
check(`done ends the turn with the summary (${out})`, /all finished/.test(String(out)));
replies = [prose];
await runToolLoop(cl, msgs('do it'), opts, log, async () => true, async () => 'answer', abortRef, null);
check('done tool not offered by default', !offered.includes('done'));

console.log('ok test-fuzzy-repeat-done');
process.exit(0);
