/* context-edit and the commands that take msg:SELECTION */
import { pickMessages, withPairs, removeMessages, restoreMessages, isLatest } from '../lib/session/context-edit.js';
import { cmdClear, cmdUndo, cmdCompact } from '../lib/commands/session.js';
import { runtime } from '../lib/session/runtime.js';
import { getenv, setenv } from 'std';
import { mkdir } from 'quickjs:os';

const same = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-context-edit: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const talk = () => [
  { role: 'system', content: 's' },
  { role: 'user', content: 'one', typed: true },
  { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'ls' }, { id: 'b', name: 'cat' }] },
  { role: 'tool', name: 'ls', toolCallId: 'a', content: 'x' },
  { role: 'tool', name: 'cat', toolCallId: 'b', content: 'y' },
  { role: 'assistant', content: 'done' },
  { role: 'user', content: '!pwd', typed: true },
  { role: 'tool', name: 'run_command', toolCallId: '!-user', content: '/' },
];
const ids = msgs => msgs.map(m => m.id);

let msgs = talk();
same(withPairs(msgs, pickMessages('3', msgs).picked), [2, 3, 4], 'a result takes its call and the other results');
same(withPairs(msgs, pickMessages('7', msgs).picked), [6, 7], 'a command goes with its output');
same(withPairs(msgs, pickMessages('all', msgs).picked), [1, 2, 3, 4, 5, 6, 7], 'the system prompt stays');

const removal = removeMessages(msgs, [1, 2, 3, 4, 6, 7], { base: 2 });
same(ids(msgs), [0, 5], 'removed');
same(removal.base, 1, 'one was below the base');
same(isLatest(msgs, removal), true, 'nothing added since');
restoreMessages(msgs, removal);
same(ids(msgs), [0, 1, 2, 3, 4, 5, 6, 7], 'put back in place');

const summed = removeMessages(msgs, [2, 3, 4], { put: [{ role: 'user', content: 'summary' }] });
same(ids(msgs), [0, 1, 8, 5, 6, 7], 'a summary takes their place');
restoreMessages(msgs, summed);
same(ids(msgs), [0, 1, 2, 3, 4, 5, 6, 7], 'and leaves again');

/* the commands, with the question answered */
const dir = `/tmp/test-context-edit-${Date.now()}`;
mkdir(dir, 0o700);
setenv('XDG_CACHE_HOME', dir);
setenv('HOME', dir);

let answer = 1;
const agent = { messages: talk(), baseMessageCount: 1 };
let paged = [];
Object.assign(runtime, { agent, cacheKey: 'test', opts: { host: 'localhost', port: 1, summarizeClient: { chat: async () => ({ content: 'all was listed' }) }, summarizeModel: 'm' }, repl: { choose: async (q, o, opts) => (opts?.view?.(), answer), openPager: (title, text, o) => (paged = o.parts) }, saveSession: () => {} });

await cmdClear('/clear msg:tool/all');
same(paged.every(p => /^msg \d+ · /.test(p.label) && p.text.startsWith('[')), true, 'v shows every message in full');
same(agent.messages.length, 8, 'cancelled: nothing happens');

answer = 0;
await cmdClear('/clear msg:user/since:2p +nothing');
same(agent.messages.length, 8, 'a wrong filter removes nothing');

await cmdClear('/clear msg:3');
same(ids(agent.messages), [0, 1, 5, 6, 7], '/clear msg: removes the whole exchange');
await cmdUndo('/undo');
same(ids(agent.messages), [0, 1, 2, 3, 4, 5, 6, 7], '/undo puts it back');

await cmdCompact('/compact msg:2-4');
same(ids(agent.messages), [0, 1, 8, 5, 6, 7], '/compact msg: leaves one summary');
same(/^\[compacted\] Messages 2-4 .*all was listed/s.test(agent.messages[2].content), true, 'the summary');
await cmdUndo('/undo context');
same(agent.messages.length, 8, '/undo context');

console.log('test-context-edit: ok');
