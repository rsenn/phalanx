/* message-id: numbers and times of messages, kept through save and load */
import { stampMessages } from '../lib/session/message-id.js';
import { SessionStore } from '../lib/session/session-store.js';
import { remove } from 'quickjs:os';
import { open as fopen } from 'std';
import { cmdView } from '../lib/commands/view.js';
import { runtime } from '../lib/session/runtime.js';

const same = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-message-id: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const ids = msgs => msgs.map(m => m.id);

const msgs = stampMessages([{ role: 'system' }, { role: 'user' }, { role: 'assistant' }], { at: 100 });
same(ids(msgs), [0, 1, 2], 'numbered from 0');
same(msgs.map(m => m.at), [100, 100, 100], 'timed');

msgs.pop();
msgs.push({ role: 'user' });
stampMessages(msgs, { at: 200 });
same(ids(msgs), [0, 1, 3], 'a removed number is not given again');
same(msgs.map(m => m.at), [100, 100, 200], 'old times stay');

msgs.splice(1, 0, { role: 'user' }, { ...msgs[0] });
stampMessages(msgs);
same(new Set(ids(msgs)).size, msgs.length, 'a copy gets its own number');
same(msgs[0].id, 0, 'the original keeps it');

const path = `/tmp/test-message-id-${Date.now()}.json`;
const f = fopen(path, 'w');
f.puts(JSON.stringify({ version: 1, messages: [{ role: 'system' }, { role: 'user' }] }));
f.close();

const store = new SessionStore(path);
const loaded = store.load().messages;
same(ids(loaded), [0, 1], 'an old session is numbered on load');
same(loaded.map(m => m.at), [undefined, undefined], 'and gets no times');

loaded.push({ role: 'assistant' });
store.save(loaded, 0);
const again = store.load().messages;
same(ids(again), [0, 1, 2], 'numbers survive save and load');
same(typeof again[2].at, 'number', 'a new message is timed at save');
remove(path);

/* /view msg:N opens the message with that number */
let opened;
runtime.agent = { messages: [{ id: 0, role: 'system', content: '' }, { id: 7, role: 'user', content: 'hi' }] };
runtime.repl = { openPager: (title, text) => (opened = text) };
await cmdView('/view msg:7');
same(opened, '[7] user (2 chars)\nhi', '/view msg:7');

await cmdView('/view msg:user/since:2h ~h?');
same(opened, '[7] user (2 chars)\nhi', 'filters and patterns after msg:');

console.log('test-message-id: ok');
