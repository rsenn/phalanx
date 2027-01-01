/* test-phalanx-overlay.js: the pure parts of scripts/phalanx-overlay.user.js
 * and web/chat-view.js. */
import * as std from 'std';
import { exit } from 'std';
import '../scripts/phalanx-overlay.user.js';
import '../web/chat-view.js';
import '../web/pop.js';
import { BRIDGES, parseAgent } from '../lib/planner/agent-options.js';
import { parseReply } from '../lib/planner/protocol.js';
import { isPublic } from '../web/auth.js';

const { makeRelay, makeBridge, framingRefused } = globalThis.phalanxOverlay;
const { siteOf, actionLine, formSession, linkedSession, promptText, portSocket, onEnter, draftLine, retarget, sendLine, draftKind, linkLines, connected, applyLines, hashPage } = globalThis.phalanxChatView;
let failed = 0;
function eq(name, got, want) {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
}

const chat = 'https://gemini.google.com/app/7c97e1b5b94b1153';

/* the agent switch */
const ds = 'https://chat.deepseek.com/a/chat/s/be7c',
  line = '/agent bridge:deepseek name=agent-1',
  session = { chats: [{ agent: 'agent-1', site: 'deepseek', url: '', chat: 'be7c', monitor: false, line }], delegates: { 'bridge:deepseek': ds, 'bridge:qwen': 'https://chat.qwen.ai/c/1' } };
const was = connected(session, ds);
eq('what is connected to the chat', was, { ticked: ['agent', 'delegate'], agent: 'agent-1', line: `${line} chat=${ds}`, delegate: 'bridge:deepseek' });
eq('nothing on another chat', connected(session, 'https://chat.deepseek.com/a/chat/s/0000').ticked, []);
eq('found by the chat id', linkedSession([{ id: '7', ...session }], ds), '7');
const sent = (ticked, draft = was.line) => applyLines(was, ticked, { chat: ds, draft }).lines;
eq('unchanged: nothing is sent', sent(['agent', 'delegate']), []);
eq('off closes both', sent([], ''), ['/agent close agent-1', '/delegate remove bridge:deepseek']);
eq('an unticked executor is removed, the agent stays', sent(['agent']), ['/delegate remove bridge:deepseek']);
eq('a supervisor is added to the agent', sent(['agent', 'delegate', 'monitor']), [`${was.line} monitor=on`]);
eq('and taken off again', applyLines({ ...was, line: `${was.line} monitor=on` }, ['agent', 'delegate'], { chat: ds, draft: `${was.line} monitor=on` }).lines, [was.line]);

/* the chat view starts on the session chooser: app.js is not importable */
const app = std.loadFile(`${import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '')}../web/app.js`);
eq('the chat view opens the chooser and attaches nothing', [/if\(chatView\) openPick\(true\);/.test(app), /first && sessions\.length && !chatView\) select\(/.test(app)], [true, true]);
eq('an empty chooser says when there is no connection', /listed \? "no session" : NO_LIST/.test(app), true);

const script = std.loadFile(`${import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '')}../scripts/phalanx-overlay.user.js`);
eq('the userscript version is major.minor.patch', /^\/\/ @version +\d+\.\d+\.\d+$/m.test(script), true);

const on = (id, url) => ({ id, chats: [{ agent: 'agent-1', site: 'kimi', url }] });
const two = [on('1', 'https://kimi.com/chat/ab'), on('2', 'https://kimi.com/chat/cd'), { id: '3' }];
eq('the session with an agent on the chat', linkedSession(two, 'https://www.kimi.com/chat/cd/?x=1'), '2');
eq('no link: other chat, start page, no page', ['https://kimi.com/chat/ef', 'https://kimi.com/', ''].map(u => linkedSession(two, u)), [null, null, null]);
eq('two on one chat: none', linkedSession([...two, on('4', 'https://kimi.com/chat/ab')], 'https://kimi.com/chat/ab'), null);

eq('site', [siteOf(chat), siteOf('https://www.kimi.ai/chat/x'), siteOf('https://example.org'), siteOf('nonsense')], ['gemini', 'kimi', null, null]);
const HOME = ['chat.deepseek.com', 'chat.qwen.ai', 'gemini.google.com', 'www.kimi.ai', 'chat.mistral.ai', 'chatgpt.com', 'openrouter.ai', 'duck.ai', 'deepai.org'];
eq('every bridge has a host', HOME.map(h => `bridge:${siteOf(`https://${h}/c/1`)}`), BRIDGES);

for(const [action, cmd] of [['planner', '/planner '], ['monitor', '/agent ']]) {
  const { line } = actionLine(action, chat, 'read\n a.txt');
  /* /planner's goal follows the options */
  const parsed = parseAgent(line.slice(cmd.length).replace(/ read a\.txt$/, ''));
  eq(`the harness takes the ${action} line`, [line.startsWith(cmd), parsed.ok, parsed.errors ?? []], [true, true, []]);
}
eq('the goal ends the planner line', actionLine('planner', chat, 'do x').line.endsWith(`chat=${chat} do x`), true);
eq('a start page is a new chat', actionLine('monitor', 'https://chat.qwen.ai/').line.endsWith(' chat=new'), true);
eq('the session asks the chat', actionLine('agent', chat).line, `/agent bridge:${siteOf(chat)} chat=${chat}`);
eq('a delegate writes into the chat', actionLine('delegate', chat).line, `/delegate add bridge:${siteOf(chat)} chat=${chat}`);
eq('the ticked jobs follow it', [sendLine('delegate', '/delegate add bridge:qwen', '', ['docs', 'build']).line, sendLine('delegate', '/delegate add bridge:qwen').line], ['/delegate add bridge:qwen docs build', '/delegate add bridge:qwen']);
eq('the chat reviews', actionLine('review', 'https://chat.qwen.ai/').line, '/review bridge:qwen chat=new');
const pair = [{ id: 1 }, { id: 2 }];
eq('the form takes the tapped session, then the shown one', [formSession(pair, '2', 1), formSession(pair, 9, 1), formSession(pair, null, null), formSession([pair[1]], null, null)], ['2', 1, null, 2]);
let entered = 0;
const onKey = onEnter(() => entered++);
eq('a typed key is not cancelled, Enter runs the form', [onKey({ key: 'a' }), onKey({ key: 'Enter', preventDefault() {} }), entered], [undefined, undefined, 1]);
const planned = draftLine('planner', 'https://kimi.com/chat/abc').line;
eq('a planner is edited as /agent, without its goal', [planned.startsWith('/agent bridge:kimi '), planned.endsWith(' chat=https://kimi.com/chat/abc')], [true, true]);
eq('and sent as /planner with it', [sendLine('planner', planned, ' fix  it ').line, sendLine('planner', planned, '').error, sendLine('agent', '/agent bridge:kimi', 'x').line], [`/planner${planned.slice(6)} fix it`, 'enter a goal', '/agent bridge:kimi']);
eq('another chat keeps the edited options', retarget('/agent bridge:kimi turns=7 chat=https://kimi.com/chat/abc', draftLine('agent', 'https://chatgpt.com/c/1').line), '/agent bridge:chatgpt turns=7 chat=https://chatgpt.com/c/1');
const pop = globalThis.phalanxPopCommands('https://x.test/phalanx/pop.html');
const mark = decodeURIComponent(pop.bookmarklet.slice('javascript:'.length));
/* throws on a syntax error */
new Function(mark);
new Function(pop.short);
eq('both open the chat view of that console', [mark.endsWith('("https://x.test/phalanx/console.html?view=chat")'), pop.short.startsWith("open('https://x.test/phalanx/console.html?view=chat&t='")], [true, true]);
eq('the address in the fragment is a chat or nothing', [hashPage(`#${encodeURIComponent(chat)}`), hashPage('#https://example.org/'), hashPage('#%'), hashPage('')], [chat, '', '', '']);
eq('no site, no goal, no line', [actionLine('monitor', 'https://example.org'), actionLine('planner', chat, ' ')].map(Object.keys), [['error'], ['error']]);

/* the ticked boxes of the link dialog */
const q = 'https://chat.qwen.ai/c/1';
eq('nothing ticked only opens', linkLines([], { chat: '' }), { lines: [] });
eq('agent and delegate', linkLines(['agent', 'delegate'], { chat: q, kinds: ['docs'] }).lines, [`/agent bridge:qwen chat=${q}`, `/delegate add bridge:qwen chat=${q} docs`]);
eq('a handover names the agent and sends to it', linkLines(['handoff-out', 'brief-out'], { chat: q }).lines, [`/agent bridge:qwen chat=${q} name=web-qwen`, '/brief explore to=web-qwen', '/handoff size=12000 to=web-qwen']);
eq('one from the chat is asked for with spawn_agent', linkLines(['handoff-in'], { chat: q }).lines[1].startsWith('Ask the agent web-qwen with spawn_agent (model="web-qwen") for a handover'), true);
eq('a name set in the form is the id', linkLines(['brief-out'], { chat: q, draft: `/agent bridge:qwen name=bob chat=${q}` }).lines[1], '/brief explore to=bob');
eq('plans and monitors in one agent, then reviews', linkLines(['planner', 'monitor', 'review'], { chat: q, goal: 'g' }).lines.map(l => [l.split(' ')[0], / monitor=on/.test(l)]), [['/planner', true], ['/review', false]]);
eq('a review alone opens its own', linkLines(['review'], { chat: q }).lines, [`/review bridge:qwen chat=${q}`]);
eq('which form is shown', [draftKind([]), draftKind(['delegate']), draftKind(['brief-in']), draftKind(['agent', 'monitor'])], [null, null, 'agent', 'monitor']);
eq('a bad address sends nothing', Object.keys(linkLines(['delegate'], { chat: 'x' })), ['error']);
eq('the emulated prompt shows a call the harness reads', parseReply(promptText(['emulated'])).kind, 'calls');
eq('prompts join, unknown ones are left out', [promptText([]), promptText(['emulated', 'clipboard', 'x']).split('xclip').length], ['', 2]);

/* a view in one tab, the relay in another: a write reaches the others only,
 * delivered later, as Tampermonkey does */
const listeners = [],
  queue = [];
const flush = async () => {
  for(let i = 0; i < 20; i++) {
    await null;
    while(queue.length) queue.shift()();
  }
};
const tab = () => {
  const gm = { set: (key, v) => listeners.filter(l => l.gm !== gm && l.key === key).forEach(l => queue.push(() => l.fn(v))), listen: (key, fn) => listeners.push({ gm, key, fn }) };
  return gm;
};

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
  close() {
    this.readyState = 3;
  }
}
let clock = 0,
  sweep;
makeRelay({ gm: tab(), Socket: Fake, url: 'ws://x', now: () => clock, every: f => (sweep = f) });

/* the MessageChannel between the view and the userscript */
const inserted = [],
  late = [];
let hear;
const viewPort = { postMessage: m => queue.push(() => hear(m)) };
const scriptPort = { postMessage: m => queue.push(() => viewPort.onmessage({ data: m })) };
hear = makeBridge({ gm: tab(), cid: 'a', port: scriptPort, insert: t => inserted.push(t), later: f => late.push(f), cancel: () => {} });

const Socket = portSocket(Promise.resolve(viewPort));
const view = new Socket(),
  got = [];
view.onopen = () => got.push('open');
view.onmessage = e => got.push(e.data);
view.onclose = () => got.push('closed');
await flush();
socks[0].onopen();
await flush();
eq('the view gets its own socket', [socks.length, view.readyState, got], [1, 1, ['open']]);

view.send(JSON.stringify({ type: 'list' }));
view.send(JSON.stringify({ type: 'shutdown' }));
await flush();
eq('only known types pass', socks[0].sent, [{ type: 'list' }]);
socks[0].onmessage({ data: '{"type":"sessions_list","data":[]}' });
await flush();
eq('frames come back as they are', got.at(-1), '{"type":"sessions_list","data":[]}');

viewPort.postMessage({ insert: 'hello' });
await flush();
eq('text for the chat box', inserted, ['hello']);

clock += 400000;
sweep();
eq('an idle view is closed', socks[0].readyState, 3);
view.send('{"type":"list"}');
await flush();
eq('and told so on its next frame', [got.at(-1), view.readyState], ['closed', 3]);

/* no console tab: the view is told after a while */
listeners.length = 0;
const lonely = new Socket();
let closed = false;
lonely.onclose = () => (closed = true);
await flush();
late.at(-1)();
await flush();
eq('no relay, closed', closed, true);

/* a chat page's policy that forbids the frame */
const violation = (effectiveDirective, blockedURI, disposition = 'enforce') => framingRefused({ effectiveDirective, blockedURI, disposition });
const viewURL = 'https://transistorisiert.ch/phalanx/console.html';
eq('the frame is refused', [violation('frame-src', viewURL), violation('default-src', 'https://transistorisiert.ch')], [true, true]);
eq('not ours, not a frame, report only', [violation('frame-src', 'https://ads.example/x'), violation('connect-src', viewURL), violation('frame-src', viewURL, 'report')], [false, false, false]);

/* what the frame loads without the login cookie */
eq('the view is public', ['/console.html', '/app.js', '/chat-view.js', '/style.css', '/lib/planner/agent-options.js'].map(isPublic), [true, true, true, true, true]);
eq('the data is not', ['/', '/ws', '/server.js', '/upload', '/pictures', '/quota.json', '/web-token'].map(isPublic), [false, false, false, false, false, false, false]);

/* Tampermonkey takes an update only from these headers */
const header = std.loadFile('scripts/phalanx-overlay.user.js').split('==/UserScript==')[0];
eq('update URLs', (header.match(/@(update|download)URL +https:\/\/raw\.githubusercontent\.com\/rsenn\/phalanx\/.*\.user\.js$/gm) ?? []).length, 2);

/* only a view tied to a chat page gets "Disconnect" for the chooser */
eq('popped views', ['?view=chat&embed', '?view=chat&t=1798768000000', '?view=chat', '', '?t=1'].map(globalThis.phalanxChatView.isPopped), [true, true, false, false, false]);

console.log(failed ? `${failed} failed` : 'phalanx-overlay: all ok');
exit(failed ? 1 : 0);
