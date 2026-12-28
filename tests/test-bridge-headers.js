/* a chat-bridge gets the session name, also after /name */
import { exit } from 'std';
import { bridgeHeaders } from '../lib/gateway/gateway-headers.js';

let failed = 0;

const ok = (name, cond) => {
  if(cond) return;
  failed++;
  console.log(`FAIL ${name}`);
};

const opts = { sessionId: 'key-1', name: 'sess-a' },
  headers = bridgeHeaders(opts);

ok('id and name', JSON.stringify({ ...headers }) === '{"x-session-id":"key-1","x-session-name":"sess-a"}');
opts.name = 'sess-b';
ok('renamed', { ...headers }['x-session-name'] === 'sess-b');
headers['x-session-id'] = 'key-2';
ok('new id keeps the name', { ...headers }['x-session-id'] === 'key-2' && { ...headers }['x-session-name'] === 'sess-b');

console.log(failed ? `bridge headers: ${failed} failed` : 'bridge headers: all ok');
exit(failed ? 1 : 0);
