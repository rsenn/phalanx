import { chatBacklog, chatRef } from '../web/backlog.js';
import { exit } from 'std';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) == JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
};
const url = 'https://chat.deepseek.com/a/chat/s/be7c';
const turn = (seq, role, complete = true) => ({ seq, role, complete });
const asked = [];
const pages = { c_0: { data: [turn(1, 'assistant'), turn(2, 'user'), turn(3, 'assistant')], cursor: 'c_3', has_more: true }, c_3: { data: [turn(5, 'assistant'), turn(7, 'assistant', false)], cursor: 'c_7', has_more: false } };
const get = async u => (asked.push(u), pages[u.split('after=')[1]]);
const cursors = text => ({ get, read: path => (path.endsWith('cursors.json') ? text : '{"port":1234}') });

eq('a chat address', chatRef(url + '/?x=1'), { site: 'deepseek', id: 'be7c' });
eq('another address', chatRef('https://example.org/a'), null);
eq('split at the cursor, cut ones left out', await chatBacklog(url, cursors('{"deepseek/be7c":"c_3"}')), { chat: url, processed: 2, unprocessed: 1 });
eq('the port of the running bridge', asked[0].startsWith('http://127.0.0.1:1234/v1/conversations/be7c/watch?model=deepseek&'), true);
eq('no cursor, no counts', await chatBacklog(url, cursors('{}')), null);
eq('no bridge, no counts', await chatBacklog(url, { ...cursors('{"deepseek/be7c":"c_3"}'), get: async () => null }), null);

console.log(failed ? `test-web-backlog: ${failed} failed` : 'test-web-backlog: ok');
exit(failed ? 1 : 0);
