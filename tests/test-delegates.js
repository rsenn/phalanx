/* test-delegates.js: the delegate memory ranks by what worked, learns from runs and votes, keeps itself on disk */
import { Delegates, DELEGATE_NOTES, discoverGateway, parseAdd } from '../lib/agent/delegates.js';
import { peerAnswer } from '../lib/agent/peer.js';
import { getenv } from 'std';
import { remove } from 'quickjs:os';
import { toolsForSubAgent, useChat } from '../lib/agent/delegate-tools.js';


const check = (what, ok) => {
  if(!ok) throw new Error(`test-delegates: ${what}`);
};

check('the delegate note mentions spawn_agent as an option', /spawn_agent/.test(DELEGATE_NOTES) && /smallest reversible hook/.test(DELEGATE_NOTES));

const path = `/tmp/test-delegates-${Date.now()}.json`;

const d = new Delegates(path);
const ids = ['a', 'b', 'c'];

check('untried models keep discovery order', d.rank('docs', ids).map(r => r.id).join() === 'a,b,c');

d.record('b', 'docs', { ok: true, ms: 4000 });
d.record('b', 'docs', { ok: true, ms: 6000 });
d.record('a', 'docs', { ok: false });
check('good runs lead, failures trail', d.rank('docs', ids).map(r => r.id).join() === 'b,c,a');
check('mean time is kept', d.stats('b', 'docs').ms === 5000);
check('another kind is separate', d.rank('build', ids).map(r => r.id).join() === 'a,b,c');

d.vote('c', 'docs', 1);
d.vote('c', 'docs', 1);
check('votes weigh more than one run', d.rank('docs', ids)[0].id === 'c');

for(let i = 0; i < 3; i++) d.record('a', 'build', { ok: false });
check('three failures in a row bench a model for the kind', !d.rank('build', ids).some(r => r.id === 'a') && d.rank('docs', ids).some(r => r.id === 'a'));

d.pin('summary', 'z');
check('a pinned model leads even when unknown', d.rank('summary', ids)[0].id === 'z');
d.ban('b');
check('a banned model is left out', !d.rank('docs', ids).some(r => r.id === 'b'));
d.add('m', ['repetitive']);
check('added and pinned by hand', d.rank('repetitive', ids)[0].id === 'm' && d.rank('docs', ids).some(r => r.id === 'm'));

const again = new Delegates(path);
check('the memory survives a restart', again.stats('b', 'docs').ok === 2 && again.data.pinned.summary === 'z' && again.data.banned.includes('b'));

check('add takes a chat for a web model', JSON.stringify(parseAdd(['bridge:qwen', 'chat=new', 'docs', 'x'])) === '{"model":"bridge:qwen","chat":"new","kinds":["docs"]}');
check('chat= is refused elsewhere and empty', !!parseAdd(['gemini:x', 'chat=new']).error && !!parseAdd(['bridge:qwen', 'chat=']).error && !!parseAdd([]).error);

d.add('bridge:qwen', [], 'https://chat.qwen.ai/c/1');
check('the chat of a delegate is kept', new Delegates(path).chatOf('bridge:qwen') === 'https://chat.qwen.ai/c/1');
d.add('bridge:qwen');
check('add without chat= unbinds it', d.chatOf('bridge:qwen') === undefined);
d.add('bridge:qwen', [], 'new');
d.remove('bridge:qwen');
check('remove forgets the chat', d.chatOf('bridge:qwen') === undefined);

/* a chat with replies refuses a conversation that has none of them */
const sent = [];
const web = { chat: async messages => {
  sent.push(messages);
  if(!messages.some(m => m.role === 'assistant')) throw Object.assign(new Error('ahead'), { code: 'chat_ahead', body: JSON.stringify({ error: { turns: [{ role: 'assistant', content: 'earlier' }] } }) });
  return { content: 'done' };
} };
await useChat(web, 'https://chat.qwen.ai/c/1', {}, 'proj');
await web.chat([{ role: 'system', content: 'rules' }, { role: 'user', content: 'task' }]);
check('the request names the chat', web.extraHeaders['x-chat-bridge-chat'] === 'https://chat.qwen.ai/c/1');
check('behind the last reply the rules go with the task', JSON.stringify(sent[1].map(m => [m.role, m.content])) === '[["assistant","earlier"],["user","rules\\n\\ntask"]]');

const other = { chat: async () => ({ content: 'ok' }) };
await useChat(other, 'new', {}, 'proj');
await other.chat([{ role: 'user', content: 'a' }]);
check('chat=new starts one chat, not one per request', other.extraHeaders['x-chat-bridge-chat'] === undefined && other.extraHeaders['x-session-name'] === 'proj-delegate');

/* discovery without a dashboard: the gateway's order of ready models, minus the excluded */
const gateway = { dashboard: false, models: async () => [{ id: 'auto', execution_status: 'ready' }, { id: 'x', execution_status: 'ready' }, { id: 'y', execution_status: 'exhausted' }, { id: 'p', execution_status: 'ready' }] };
check('discovery skips auto, exhausted and excluded', (await discoverGateway(gateway, null, { exclude: ['p'] })).join() === 'x');

check('a peer answer loses spinner, echo, mark and timing lines', peerAnswer('[remote]> x\nsifting the ooze...   \n≋≈☼ PONG\n\n\nPlundered in 3.2s - auto -> kilo/x (A), 3.2s\n') === 'PONG');

/* a sub-agent that may write can, also without a kind of its own */
check('kind other writes', ['edit_file', 'run_command'].every(n => toolsForSubAgent('other', false).includes(n)));
check('other read-only does not', !toolsForSubAgent('other', true).includes('edit_file'));
check('summary stays read-only', !toolsForSubAgent('summary', false).includes('edit_file'));

remove(path);
console.log('test-delegates ok');
