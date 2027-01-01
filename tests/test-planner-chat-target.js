/* test-planner-chat-target.js: chat= values, lookup by title, taking over a chat with replies. */
import { chatKind, chatTarget, chatTransport, findChat, lastReplyOf, openReplyOf } from '../lib/planner/chat-target.js';
import { exit } from 'std';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};
const thrown = async f => {
  try {
    await f();
    return null;
  } catch(e) {
    return e.message;
  }
};

eq(
  'kinds',
  [undefined, 'resume', 'new', 'https://chat.deepseek.com/a/chat/s/1f', 'cb-0a1b2c', 'conv_9', 'f08646a0-8292', 'Phalanx harness', 'refactoring'].map(chatKind),
  ['none', 'none', 'none', 'ref', 'ref', 'ref', 'ref', 'title', 'title'],
);

const A = 'https://chat.deepseek.com/a/chat/s/aaa1',
  B = 'https://chat.deepseek.com/a/chat/s/bbb2';
const sources = (recorded, tabs) => async url => (url.includes('/v1/chats') ? { data: recorded } : tabs);
const where = get => ({ site: 'deepseek', bridgeUrl: 'http://b/v1', cdpUrl: 'http://c', get });
const tab = (url, title) => ({ type: 'page', url, title });

eq('open tab, site suffix', await findChat('phalanx  Harness', where(sources([], [tab(A, 'Phalanx harness - DeepSeek')]))), A);
eq('record and tab of one chat', await findChat('x', where(sources([{ url: A, title: 'x' }], [tab(A, 'x')]))), A);
eq('another site is not it', (await thrown(() => findChat('x', where(sources([], [tab('https://gemini.google.com/app/1', 'x')]))))).startsWith('no chat titled'), true);
eq('two chats', (await thrown(() => findChat('x', where(sources([{ url: A, title: 'x' }], [tab(B, 'x')]))))).startsWith('2 chats are titled'), true);
/* a browser for each login; their ports are only known on this machine */
const browsersAt = byUrl => async url => (url.includes('/v1/chats') ? { data: [] } : (byUrl[url.replace('/json/list', '')] ?? null));
const local = (byUrl, cdpUrl = 'http://127.0.0.1:9223') => ({ ...where(browsersAt(byUrl)), cdpUrl, running: () => [9223, 9224] });
const second = { 'http://127.0.0.1:9224': [tab(A, 'x')] };

eq("another browser's tab", await findChat('x', local(second)), A);
eq('a remote bridge is asked alone', (await thrown(() => findChat('x', local(second, 'http://10.0.0.2:9223')))).startsWith('no chat titled'), true);
eq('titled in two browsers', (await thrown(() => findChat('x', local({ ...second, 'http://127.0.0.1:9223': [tab(B, 'x')] })))).startsWith('2 chats are titled'), true);
eq('a ref is not looked up', await chatTarget(B, where(() => eq('looked up', true, false))), { header: B });

const ahead = { code: 'chat_ahead', body: JSON.stringify({ error: { turns: [{ role: 'assistant', content: 'old' }, { role: 'user', content: 'later' }] } }) };
eq('last reply', [lastReplyOf(ahead), lastReplyOf({ code: 'chat_mismatch' })], ['old', null]);

const fake = () => {
  const sent = [];
  return {
    sent,
    async chat(messages) {
      sent.push(messages.map(m => m.content));
      if(messages.length === 1) throw Object.assign(new Error('ahead'), ahead);
      return { content: 'ok' };
    },
  };
};
const user = content => ({ role: 'user', content });

let c = fake(),
  send = chatTransport(c, { existing: true });
await send([user('one')]);
await send([user('one'), { role: 'assistant', content: 'ok' }, user('two')]);
eq('the seed stays ahead of the history', c.sent, [['one'], ['old', 'one'], ['old', 'one', 'ok', 'two']]);

c = fake();
eq('a chat of its own is not taken over', await thrown(() => chatTransport(c)([user('one')])), 'ahead');

c = { chat: async () => Promise.reject(Object.assign(new Error('typed into'), ahead)) };
eq('a later chat_ahead stops', await thrown(() => chatTransport(c, { existing: true })([user('one'), user('two'), user('three')])), 'typed into');

/* turns typed by hand into the chat of a running conversation */
const history = [user('one'), { role: 'assistant', content: 'mine' }, user('two')];
const typedInto = () => {
  const sent = [];
  return {
    sent,
    async chat(messages) {
      sent.push(messages.map(m => m.content));
      if(sent.length === 1) throw Object.assign(new Error('typed into'), ahead);
      return { content: 'ok' };
    },
  };
};

c = typedInto();
await chatTransport(c)(history);
eq('goes on after the chat\'s last reply', c.sent, [['one', 'mine', 'two'], ['one', 'old', 'two']]);

c = typedInto();
eq('unless told not to', await thrown(() => chatTransport(c, { goOn: async () => false })(history)), 'typed into');

/* an unanswered reply in the chat: the user is asked to resume */
const asking = '```json\n{"calls": [{"tool": "read_file", "path": "a"}]}\n```';
const open = { code: 'chat_ahead', body: JSON.stringify({ error: { turns: [{ role: 'assistant', content: asking }] } }) };
const pending = () => {
  const sent = [];
  return {
    sent,
    async chat(messages) {
      sent.push(messages.map(m => m.content));
      if(sent.length === 1) throw Object.assign(new Error('typed into'), open);
      return { content: 'ok' };
    },
  };
};

eq('open only when nothing follows it', [openReplyOf(open), openReplyOf(ahead)], [asking, null]);

c = pending();
send = chatTransport(c, { resume: async () => true });
let err = await send(history, { resumable: true }).catch(e => e);
eq('resume: nothing goes out, the reply is handed over', [err.code, err.reply === asking, c.sent.length], ['chat_unanswered', true, 1]);
await send(history, { resumable: true });
eq('the next send goes on after it', c.sent[1], ['one', asking, 'two']);

c = pending();
await chatTransport(c, { resume: async () => false, goOn: async () => eq('asked twice', true, false) })(history, { resumable: true });
eq('declined: the message goes after it', c.sent[1], ['one', asking, 'two']);

c = pending();
err = await thrown(() => chatTransport(c, { resume: async () => eq('asked outside a run', true, false), goOn: async () => false })(history));
eq('outside a run it is not resumed', err, 'typed into');

/* chat=new: the header goes with the requests up to the first reply */
const headers = [],
  notes = [],
  bridged = context => ({
    extraHeaders: { 'x-session-name': 's' },
    lastMeta: null,
    async chat() {
      headers.push(this.extraHeaders['x-chat-bridge-chat'] ?? null);
      if(headers.length === 1) throw new Error('signed out');
      this.lastMeta = { headers: { 'x-chat-bridge-context': context } };
      return { content: 'ok' };
    },
  });

send = chatTransport(bridged('replayed'), { fresh: true, log: t => notes.push(t) });
await thrown(() => send([user('one')]));
await send([user('one')]);
await send([user('one'), user('two')]);
eq('new until the first reply, not after', headers, ['new', 'new', null]);

headers.length = 1;
send = chatTransport(bridged('continued'), { log: t => notes.push(t) });
await send([user('one')]);
eq('resume sends no chat header', headers[1], null);
eq('the first reply says which chat', notes, ['started a new chat', "resumed this session's chat"]);

const prompted = [];
send = chatTransport({ chat: async m => (prompted.push(m), { content: 'ok' }) }, { system: () => 'be brief' });
const turn = [user('one')];
await send(turn);
eq('the system prompt goes ahead, the turns keep without it', [prompted[0].map(m => `${m.role}:${m.content}`), turn.length], [['system:be brief', 'user:one'], 1]);

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
