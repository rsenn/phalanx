/* test-status-pid-socket.js: /status names the process id and the listening control socket */
import { cmdStatus } from '../lib/commands/view.js';
import { runtime } from '../lib/session/runtime.js';
import { getpid } from 'quickjs:os';
import { setenv } from 'std';

setenv('PHALANX_BRIDGE_PGREP', 'no-such-chat-bridge.*serve'); /* not the real one */

const check = (what, ok) => {
  if(!ok) throw new Error(`test-status-pid-socket: ${what}`);
};

const totals = { requests: 0, total: 0, prompt: 0, completion: 0 };
Object.assign(runtime, {
  agent: { stats: { totals: () => totals, last: () => null }, messages: [], baseMessageCount: 0, log: { path: '/x.log' } },
  endpoint: 'http://e',
  gateway: null,
  opts: { provider: 'p', model: 'm', root: '.', name: 'sess-1' },
  startedAt: Date.now(),
});

const run = async () => {
  const lines = [];
  const log = console.log;
  console.log = s => lines.push(String(s));
  try { await cmdStatus('/status'); } finally { console.log = log; }
  return lines.join('\n');
};

runtime.control = { path: '/run/user/1000/o1.s' };
let out = await run();
check('no bridge', out.includes('bridge:   not running'));
check('pid line', out.includes(`pid:      ${getpid()}`));
check('socket line', out.includes('socket:   /run/user/1000/o1.s (session sess-1) - listening'));

runtime.control = null;
out = await run();
check('no socket', out.includes('socket:   (no control socket)'));
console.log('ok');
