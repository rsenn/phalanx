/* test-emulated-round.js: a whole tool round with the calls written as text: asked, run, answered */
import { setenv } from 'std';
import { exec } from 'os';

const dir = `/mnt/data/tmp/phalanx-emulated-${Date.now()}`;
exec(['mkdir', '-p', `${dir}/cache`, `${dir}/proj`]);
setenv('XDG_CACHE_HOME', `${dir}/cache`);

const { runtime } = await import('../lib/session/runtime.js');
const { UsageStats } = await import('../lib/session/usage-stats.js');
const { runToolLoop } = await import('../lib/agent/tool-loop.js');
const { readTurns } = await import('../lib/session/persist.js');
const { panels } = await import('../lib/session/state.js');
const { piped } = await import('../lib/ansi.js');

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-emulated-round: ${what}`); process.exit(1); }
};

runtime.statsRef = new UsageStats();
runtime.usageSession = 'emulated-test';
runtime.usageProvider = 'fake';
runtime.stopRequested = false;

let replies = [];
let requests = 0;
const sent = [];
const client = {
  model: 'fake-model',
  baseUrl: 'http://fake:1/v1',
  abort() {},
  async chat(messages, o = {}) {
    sent.push({ messages: structuredClone(messages), tools: o.tools });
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

/* the model writes the call as text, gets the result as text, then answers */
replies = [{ content: 'I look.\n<tool_call>{"name": "run_command", "arguments": {"command": "echo emulated-$((6*7))"}}</tool_call>', toolCalls: [] }, { content: 'It printed emulated-42.', toolCalls: [] }];
const out = await run('run the echo and tell me the output', { ...opts, tools: 'emulated' });

check('two requests', requests === 2);
check('no `tools` field is sent', sent.every(s => !s.tools?.length));
check('the system prompt teaches the protocol and names the tool', /<tool_call>/.test(sent[0].messages[0].content) && /- run_command\(command: string/.test(sent[0].messages[0].content));
const back = sent[1].messages;
check('no tool roles or call fields on the wire', back.every(m => m.role !== 'tool' && !m.toolCalls));
check('the call is in the history as text', back.some(m => m.role === 'assistant' && /<tool_call>\{"name":"run_command"/.test(m.content)));
check('the command ran and its output went back', back.some(m => m.role === 'user' && /<tool_response name="run_command">[^]*emulated-42/.test(m.content)));
check('the answer is returned', /emulated-42/.test(String(out)));

/* only call markers, no call: not the end of the turn, the model is asked again */
sent.length = requests = 0;
replies = [{ content: '<\uff5cDSML\uff5ctool_calls>\n'.repeat(50), toolCalls: [] }, { content: '<tool_call>{"name": "run_command", "arguments": {"command": "echo again"}}</tool_call>', toolCalls: [] }, { content: 'It printed again.', toolCalls: [] }];
const redone = await run('run the echo', { ...opts, tools: 'emulated' });
check('asked again after an unreadable call', requests === 3 && /again/.test(String(redone)));
check('the garbage is not sent back', !JSON.stringify(sent[1].messages).includes('DSML'));
check('the model is told', /could not be read/.test(sent[1].messages.at(-1).content));

/* a reply shown to the user gets a /view number, a yield summary too; a
   piped run keeps none, so without a terminal these two are not checked */
panels.length = 0;
replies = [{ content: 'Plain answer.', toolCalls: [] }];
await run('say it', { ...opts, quiet: false });
check('the reply is kept for /view', piped || panels.some(p => p.title === 'reply fake-model' && p.text === 'Plain answer.'));

panels.length = 0;
replies = [{ content: '', toolCalls: [{ id: 'y1', name: 'yield_control', args: { summary: 'All done.', suggested_next_prompt: 'commit' } }] }];
await run('do it', { ...opts, quiet: false });
check('the yield summary is kept for /view', piped || panels.some(p => p.title === 'summary fake-model' && p.text.startsWith('All done.')));

console.log('test-emulated-round: ok');
process.exit(0);
