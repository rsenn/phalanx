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
const { siteOf, actionLine, linkedSession, promptText, portSocket, onEnter, retarget, connected, commandLines, resumeLine, resumeState, liveButton, modeLine, syncLine, hashPage } = globalThis.phalanxChatView;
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
eq('what is connected to the chat', connected(session, ds), { on: true, agent: 'agent-1', line: `${line} chat=${ds}`, delegate: 'bridge:deepseek' });
eq('nothing on another chat', connected(session, 'https://chat.deepseek.com/a/chat/s/0000').on, false);
eq('found by the chat id', linkedSession([{ id: '7', ...session }], ds), '7');

/* the chat view starts on the session chooser: app.js is not importable */
const app = std.loadFile(`${import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '')}../web/app.js`);
eq('the chat view opens the chooser and attaches nothing', [/if\(chatView\) openPick\(true\);/.test(app), /first && sessions\.length && !chatView\) select\(/.test(app)], [true, true]);
const chatView = std.loadFile(`${import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '')}../web/chat-view.js`);
eq('the top bar has the Resume button', /id="replaybtn"/.test(std.loadFile(`${import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '')}../web/console.html`)), true);
eq('the composition form writes into the message box', [/window\.phalanxCompose = lines =>/.test(app), /compose: lines => window\.phalanxCompose/.test(chatView), /if\(!r\.error\) compose\(r\.lines\)/.test(chatView)], [true, true, true]);
eq('an empty chooser says when there is no connection', /listed \? "no session" : NO_LIST/.test(app), true);

const script = std.loadFile(`${import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '')}../scripts/phalanx-overlay.user.js`);
eq('the userscript version is major.minor.patch', /^\/\/ @version +\d+\.\d+\.\d+$/m.test(script), true);

const { paneText } = globalThis.phalanxChatView;
const entry = { agent: 'agent-1', site: 'kimi', activity: { phase: 'planner', since: 1000, task: 'kimi: thinking', review: { files: ['a.js'] }, out: [2, 1500], in: [1, 20], last: [{ dir: 'out', text: 'go' }, { dir: 'in', text: 'done' }] } };
eq('the activity pane of a review', paneText(entry, 5000), { head: 'agent-1 · planner · kimi', review: 'reviewing 1 files: a.js', doing: 'kimi: thinking · 4 s', stats: '2 sent (1.5k chars) · 1 replies (20 chars)', last: ['→ go', '← done'] });
eq('an agent that said nothing yet', paneText({ agent: 'a', site: 'kimi', role: 'monitor' }).doing, 'idle');

const on = (id, url) => ({ id, chats: [{ agent: 'agent-1', site: 'kimi', url }] });
const two = [on('1', 'https://kimi.com/chat/ab'), on('2', 'https://kimi.com/chat/cd'), { id: '3' }];
eq('the session with an agent on the chat', linkedSession(two, 'https://www.kimi.com/chat/cd/?x=1'), '2');
eq('no link: other chat, start page, no page', ['https://kimi.com/chat/ef', 'https://kimi.com/', ''].map(u => linkedSession(two, u)), [null, null, null]);
eq('two on one chat: none', linkedSession([...two, on('4', 'https://kimi.com/chat/ab')], 'https://kimi.com/chat/ab'), null);

eq('site', [siteOf(chat), siteOf('https://www.kimi.ai/chat/x'), siteOf('https://example.org'), siteOf('nonsense')], ['gemini', 'kimi', null, null]);
const HOME = ['chat.deepseek.com', 'chat.qwen.ai', 'gemini.google.com', 'www.kimi.ai', 'chat.mistral.ai', 'chatgpt.com', 'grok.com', 'openrouter.ai', 'duck.ai', 'deepai.org'];
eq('every bridge has a host', HOME.map(h => `bridge:${siteOf(`https://${h}/c/1`)}`), BRIDGES);

const q = 'https://chat.qwen.ai/c/1';
eq('the agent and review lines', [actionLine('agent', chat).line, actionLine('review', 'https://chat.qwen.ai/').line], [`/agent bridge:${siteOf(chat)} chat=${chat}`, '/review bridge:qwen chat=new']);
eq('the harness takes the agent line', parseAgent(actionLine('agent', chat).line.slice('/agent'.length)).errors ?? [], []);
eq('no site, no line', Object.keys(actionLine('agent', 'https://example.org')), ['error']);
eq('another chat keeps the edited options', retarget('/agent bridge:kimi turns=7 chat=https://kimi.com/chat/abc', actionLine('agent', 'https://chatgpt.com/c/1').line), '/agent bridge:chatgpt turns=7 chat=https://chatgpt.com/c/1');

let entered = 0;
const onKey = onEnter(() => entered++);
eq('a typed key is not cancelled, Enter runs the form', [onKey({ key: 'a' }), onKey({ key: 'Enter', preventDefault() {} }), entered], [undefined, undefined, 1]);

/* what the chosen command's form writes */
const was0 = { on: true, agent: 'agent-2', line: '/agent bridge:qwen chat=https://chat.qwen.ai/c/1', delegate: '' };
const none = connected(null, q);
const lines = (cmd, typed = {}, was = none, on = true) => commandLines(was, on, cmd, { chat: q, ...typed }).lines;
eq('agent opens the chat', lines('agent'), [`/agent bridge:qwen chat=${q}`]);
eq('brief and handoff open a named agent first', [lines('brief'), lines('handoff', { handoff: '/handoff size=4000' })[1]], [[`/agent bridge:qwen chat=${q} name=web-qwen`, '/brief explore to=web-qwen'], '/handoff size=4000 to=web-qwen']);
eq('a name set in the agent form is the id', lines('brief', { draft: `/agent bridge:qwen name=bob chat=${q}` })[1], '/brief explore to=bob');
eq('monitor names the chat\'s agent', [lines('monitor', { monitor: '/monitor agent-1 auto' })[1], lines('monitor', { draft: was0.line, monitor: '/monitor agent-1 off' }, was0)], ['/monitor web-qwen auto', ['/monitor agent-2 off']]);
eq('without an agent the chat reviews by itself', lines('review', { review: '/review agent-1 history=3' }), [`/review bridge:qwen chat=${q} history=3`]);
const was = { on: true, agent: 'agent-2', line: `/agent bridge:qwen chat=${q}`, delegate: 'bridge:qwen' };
eq('a connected agent is not opened again', [lines('agent', { draft: was.line }, was), lines('brief', { draft: was.line }, was), lines('review', { draft: was.line, review: '/review agent-1 mode=auto' }, was)], [[], ['/brief explore to=agent-2'], ['/review agent-2 mode=auto']]);
eq('an edited agent line goes first', lines('brief', { draft: `${was.line} monitor=on` }, was), [`${was.line} monitor=on`, '/brief explore to=agent-2']);
eq('off closes what is connected', [lines('agent', {}, was, false), lines('agent', {}, none, false)], [['/agent close agent-2', '/delegate remove bridge:qwen'], []]);
eq('a bad address writes nothing', Object.keys(commandLines(none, true, 'agent', { chat: 'x' })), ['error']);
eq('mode switches', [modeLine('agent-1', 'tools', 'clipboard'), modeLine('agent-1', 'tools', 'emulated'), modeLine('agent-1', 'style', 'terse'), modeLine('agent-1', 'write', 'heredoc')], ['/agent set agent-1 tools=recon', '/agent set agent-1 tools=emulated', '/agent set agent-1 style=terse', '/agent set agent-1 write=heredoc']);
eq('sync line', [syncLine('a', undefined), syncLine('a', 0), syncLine('a', 4)], ['a: never synced', 'a: in sync', 'a: 4 messages behind']);
eq(
  'the lamp is lit while replies take effect, the press switches live=',
  [{ agent: 'agent-1' }, { agent: 'agent-1', activity: { acting: true } }, { agent: 'agent-1', live: true }].map(e => liveButton(e)),
  [
    { lit: false, text: 'replies take effect: off', line: '/agent set agent-1 live=on' },
    { lit: true, text: 'replies take effect: running', line: '/agent set agent-1 live=on' },
    { lit: true, text: 'replies take effect: forced', line: '/agent set agent-1 live=off' },
  ],
);
const behind = { processed: 5, unprocessed: 2 },
  idle = resumeState({ agent: 'agent-1' }, behind),
  acting = resumeState({ agent: 'agent-1', activity: { acting: true } }, behind);
eq('Resume counts the unprocessed replies', [idle.counts, idle.text, idle.lit, idle.disabled], ['5 processed, 2 unprocessed messages', 'Resume (2)', true, false]);
eq('no second run of replies being handled', [acting.counts, acting.text, acting.lit, acting.disabled], ['5 processed, 2 being handled', 'Resume', false, true]);
eq('Resume runs the unprocessed replies, else the last', [resumeLine('agent-1', 3), resumeLine('agent-1', 0), resumeLine('agent-1', undefined)], ['/agent replay agent-1 3', '/agent replay agent-1 1', '/agent replay agent-1 1']);
eq('the emulated prompt shows a call the harness reads', parseReply(promptText(['emulated'])).kind, 'calls');
eq('prompts join, unknown ones are left out', [promptText([]), promptText(['emulated', 'clipboard', 'x']).split('xclip').length], ['', 2]);

const pop = globalThis.phalanxPopCommands('https://x.test/phalanx/pop.html');
const mark = decodeURIComponent(pop.bookmarklet.slice('javascript:'.length));
/* throws on a syntax error */
new Function(mark);
new Function(pop.short);
eq('both open the chat view of that console', [mark.endsWith('("https://x.test/phalanx/console.html?view=chat")'), pop.short.startsWith("open('https://x.test/phalanx/console.html?view=chat&t='")], [true, true]);
eq('the address in the fragment is a chat or nothing', [hashPage(`#${encodeURIComponent(chat)}`), hashPage('#https://example.org/'), hashPage('#%'), hashPage('')], [chat, '', '', '']);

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
