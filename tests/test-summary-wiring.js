/* test-summary-wiring.js: /compact and /handoff model=PROVIDER:X reach that provider, and /brief's
 * builder writes with a client it is given. A fake endpoint, no model
 */
import './own-cache.js';
import { serve, Response } from 'serve';
import { exit, setenv, open } from 'std';
import { mkdir } from 'os';
import { cmdCompact, cmdHandoff } from '../lib/commands/session.js';
import { setHandoffHook, handoffNow } from '../lib/failover/handoff.js';
import { briefFrom } from '../lib/project/brief-from.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-summary-wiring: ${what} ${JSON.stringify(got) ?? ''}`);
};
const dir = `/tmp/test-summary-wiring-${Date.now()}`;
mkdir(dir, 0o700);
setenv('XDG_CACHE_HOME', dir);
setenv('HOME', dir);

const asked = [];
const server = serve({
  port: 0,
  async fetch(req) {
    asked.push((await req.json()).model);
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'the fake provider wrote this' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });
  },
});
const opts = { provider: 'openai', label: 'freellm', baseUrl: `http://127.0.0.1:${server.port}/v1`, apiKey: 'k', model: 'chat', numCtx: 8192 };
const talk = () => [
  { role: 'system', content: 's' },
  { role: 'user', content: 'list the files' },
  { role: 'assistant', content: 'a.c b.c' },
  { role: 'user', content: 'thanks' },
  { role: 'assistant', content: 'ok' },
];
const agent = { messages: talk(), baseMessageCount: 1, compactedAt: new Map(), abortRef: {}, log: [] };
Object.assign(runtime, { agent, cacheKey: 'test', opts, repl: { choose: async () => 0 }, saveSession() {} });

await cmdCompact('/compact msg:1 model=freellm:summer');
check('/compact asks the named provider', asked.includes('summer'), asked);
check('/compact puts its summary in', agent.messages.some(m => /written by freellm:summer.*\n\nthe fake provider wrote this/s.test(m.content)), agent.messages);

asked.length = 0;
agent.messages = talk();
/* a long result, so there is something to take notes of */
agent.messages.splice(2, 0, { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'read_file', arguments: { path: 'a.c' } }] }, { role: 'tool', toolName: 'read_file', toolCallId: 't1', content: 'int x; /* data */\n'.repeat(200) });
const doc = await handoffNow(agent.messages, 'model=freellm:noter keep the files', { send: true });
check('/handoff asks the named provider', asked.length && asked.every(m => m === 'noter'), asked);
check('/handoff returns a document', !!doc?.length, doc);

const f = open(`${dir}/README.md`, 'w');
f.puts('# x\n\ntext\n');
f.close();
const list = open(`${dir}/docs.txt`, 'w');
list.puts(`${dir}/README.md\n`);
list.close();
let destroyed = false;
const client = { model: 'given', chatStream: async () => ({ content: 'short' }), abort() {}, destroy: () => (destroyed = true) };
const x = await briefFrom(`${dir}/docs.txt`, { size: 4000, model: 'given', cwd: dir, client });
check('the brief builder takes a client and leaves it open', /condensed by given/.test(x?.brief ?? '') && !destroyed, x);

server.stop(true);
console.log('test-summary-wiring: ok');
exit(0);
