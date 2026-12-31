/* test-phalanx-overlay.js: the pure parts of scripts/phalanx-overlay.user.js. */
import * as std from 'std';
import { exit } from 'std';
import '../scripts/phalanx-overlay.user.js';
import { BRIDGES, parseAgent, words } from '../lib/planner/agent-options.js';

const { siteOf, agentLine, addEntry, plain, makeLink, makeRelay, relaySocket } = globalThis.phalanxOverlay;
let failed = 0;
function eq(name, got, want) {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
}

const chat = 'https://gemini.google.com/app/7c97e1b5b94b1153';

eq('site', [siteOf(chat), siteOf('https://www.kimi.ai/chat/x'), siteOf('https://example.org'), siteOf('nonsense')], ['gemini', 'kimi', null, null]);
const HOME = ['chat.deepseek.com', 'chat.qwen.ai', 'gemini.google.com', 'www.kimi.ai', 'chat.mistral.ai', 'chatgpt.com', 'openrouter.ai', 'duck.ai', 'deepai.org'];
eq('every bridge has a host', HOME.map(h => `bridge:${siteOf(`https://${h}/c/1`)}`), BRIDGES);

const { line } = agentLine(chat);
const parsed = parseAgent(line.slice('/agent '.length));
eq('the harness takes the line', [words(line)[1], parsed.ok, parsed.errors ?? []], ['bridge:gemini', true, []]);
eq('one chat=', agentLine(chat, 'chat=old turns=5').line, `/agent bridge:gemini turns=5 chat=${chat}`);
eq('a goal makes it /planner', agentLine(chat, 'turns=5', 'read\n a.txt').line, `/planner bridge:gemini turns=5 chat=${chat} read a.txt`);
eq('a start page is a new chat', ['https://gemini.google.com/app', 'https://chat.qwen.ai/'].map(u => agentLine(u, '').line), ['/agent bridge:gemini chat=new', '/agent bridge:qwen chat=new']);
eq('no site, no line', Object.keys(agentLine('https://example.org')), ['error']);

/* a socket that records what is sent */
const socks = [];
class Fake {
  constructor() {
    this.readyState = 1;
    this.sent = [];
    socks.push(this);
  }
  send(s) {
    this.sent.push(JSON.parse(s));
  }
  say(m) {
    this.onmessage({ data: JSON.stringify(m) });
  }
}
eq('terminal text is stripped', plain('\x1b[32mok\x1b[0m\r\n\x1eAST {}\nnext'), 'ok\nnext');
eq('answer pieces join', ['he', 'llo'].reduce((e, t) => addEntry(e, 'answer', t), []), [{ kind: 'answer', text: 'hello' }]);

const log = [],
  seen = [];
let time = 0;
const link = makeLink({ Socket: Fake, url: 'ws://x', log: t => log.push(t), later: f => f(), show: (k, t) => seen.push([k, t]), now: () => time });

link.connect();
socks[0].onopen();
socks[0].say({ type: 'sessions_list', data: [{ id: '1', name: 'a' }] });
eq('input needs an attach', link.input('hi'), false);
link.attach('1');
link.input('/agent x');
socks[0].say({ type: 'event', session_id: '1', data: { type: 'accepted' } });
eq('sent', socks[0].sent.slice(0, 3), [{ type: 'list' }, { type: 'attach', session_id: '1' }, { type: 'input', session_id: '1', data: '/agent x\n' }]);
eq('accepted is shown', seen.at(-1), ['note', 'accepted']);

const ev = data => socks[0].say({ type: 'event', session_id: '1', data }),
  out = data => socks[0].say({ type: 'output', session_id: '1', data });

ev({ type: 'activity', phase: 'answer', text: 'yes' });
eq('the answer is shown, the session busy', [seen.at(-1), link.busy], [['answer', 'yes'], true]);
ev({ type: 'activity', phase: 'idle' });
eq('idle', link.busy, false);
ev({ type: 'activity', phase: 'panel', id: 'r1', title: 'agent-1', text: 'hi' });
eq('a panel is shown and is no turn', [seen.at(-1), link.busy], [['panel', '▤ agent-1\nhi'], false]);
const before = seen.length;
ev({ type: 'activity', phase: 'panel', vonly: true, title: 'headers' });
eq('a verbose-only panel is left out', seen.length, before);
eq('a redrawn panel replaces itself', ['a', 'b'].reduce((e, t) => addEntry(e, 'panel', t, 'r1'), []), [{ kind: 'panel', text: 'b', id: 'r1' }]);

out('the list');
eq('a command shows its output', seen.at(-1), ['output', 'the list']);
time = 10000;
out('later noise');
eq('only for a while', seen.at(-1), ['output', 'the list']);

ev({ type: 'ask_open', promptId: 'p1', kind: 'approval', title: 'run ls?', options: ['Yes', 'No'] });
eq('an ask waits', [...link.asks.keys()], ['p1']);
link.answer('p1', { choice: 1 });
eq('its answer', socks[0].sent.at(-1), { type: 'ask_reply', session_id: '1', promptId: 'p1', choice: 1 });
ev({ type: 'ask_resolved', promptId: 'p1', by: 'web' });
eq('and is gone', link.asks.size, 0);
socks[0].say({ type: 'event', session_id: '9', data: { type: 'ask_open', promptId: 'p2' } });
eq('another session is not ours', link.asks.size, 0);

socks[0].onclose();
socks[1].onopen();
eq('attached again after a reconnect', socks[1].sent, [{ type: 'list' }, { type: 'attach', session_id: '1' }]);
socks[1].say({ type: 'sessions_list', data: [{ id: '2', name: 'a' }] });
eq('a restarted session is followed', [link.attached.id, socks[1].sent.at(-1)], ['2', { type: 'attach', session_id: '2' }]);
socks[1].say({ type: 'session_moved', session_id: '2', to: '3', list: [{ id: '3', name: 'a' }] });
eq('a moved session is followed', link.attached.id, '3');

/* a reloaded page: the panel asks for the session it had, once listed */
const fresh = makeLink({ Socket: Fake, url: 'ws://x', log: () => {} });
fresh.want = 'b';
fresh.connect();
socks.at(-1).onopen();
socks.at(-1).say({ type: 'sessions_list', data: [{ id: '4', name: 'a' }] });
eq('not another session', fresh.attached, null);
socks.at(-1).say({ type: 'sessions_list', data: [{ id: '5', name: 'b' }] });
eq('the wanted one is attached', socks.at(-1).sent.at(-1), { type: 'attach', session_id: '5' });

/* relay and chat tab over a shared storage: a write reaches the others only */
const listeners = [],
  queue = [];
/* delivered later, as Tampermonkey does */
const flush = () => {
  while(queue.length) queue.shift()();
};
const tab = () => {
  const gm = { set: (key, v) => listeners.filter(l => l.gm !== gm && l.key === key).forEach(l => queue.push(() => l.fn(v))), listen: (key, fn) => listeners.push({ gm, key, fn }) };
  return gm;
};
let clock = 0,
  tick;
socks.length = 0;
makeRelay({ gm: tab(), Socket: Fake, url: 'ws://x', later: () => {} });
socks[0].onopen();
const RelaySocket = relaySocket({ gm: tab(), now: () => clock, every: f => (tick = f), stop: () => {} });
const got = [],
  far = makeLink({ Socket: RelaySocket, url: '', log: () => {}, later: () => {}, show: (k, t) => got.push([k, t]) });
far.connect();
flush();
eq('the relay answers the ping', far.state, 'open');
eq('list reaches the server', socks[0].sent, [{ type: 'list' }]);
socks[0].say({ type: 'sessions_list', data: [{ id: '1', name: 'a' }] });
flush();
far.attach('1');
far.input('hi');
flush();
eq('attach and input pass', socks[0].sent.slice(1), [{ type: 'attach', session_id: '1' }, { type: 'input', session_id: '1', data: 'hi\n' }]);
socks[0].say({ type: 'event', session_id: '1', data: { type: 'activity', phase: 'answer', text: 'ho' } });
flush();
eq('the answer comes back', got.at(-1), ['answer', 'ho']);
socks[0].say({ type: 'event', session_id: '1', data: { type: 'ask_open', promptId: 'q', title: 't', options: [] } });
flush();
far.attach('1'); /* as after a reload of the chat page */
eq('attach drops what the tab knew', far.asks.size, 0);
flush();
eq('and the relay repeats the open question', [...far.asks.keys()], ['q']);
new RelaySocket().send(JSON.stringify({ type: 'shutdown' }));
flush();
eq('other types are not passed on', socks[0].sent.some(m => m.type === 'shutdown'), false);

/* no relay: the socket closes after a while */
listeners.length = 0;
const Lonely = relaySocket({ gm: tab(), now: () => clock, every: f => (tick = f), stop: () => {} });
const lonely = new Lonely();
let closed = false;
lonely.onclose = () => (closed = true);
clock += 5000;
tick();
eq('not given up at once', closed, false);
clock += 6000;
tick();
eq('no relay, closed', closed, true);

/* Tampermonkey takes an update only from these headers */
const header = std.loadFile('scripts/phalanx-overlay.user.js').split('==/UserScript==')[0];
eq('update URLs', (header.match(/@(update|download)URL +https:\/\/raw\.githubusercontent\.com\/rsenn\/phalanx\/.*\.user\.js$/gm) ?? []).length, 2);

console.log(failed ? `${failed} failed` : 'phalanx-overlay: all ok');
exit(failed ? 1 : 0);
