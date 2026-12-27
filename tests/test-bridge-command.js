/* test-bridge-command.js: which chat-bridge a repl starts. */
import { bridgeCommand } from '../lib/gateway/bridge-process.js';
import { exit, getenv, open, setenv, unsetenv } from 'std';
import { exec, getpid } from 'os';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};

/* a qjs-lws checkout next to the repl's directory */
const tmp = `${getenv('TMPDIR') || '/tmp'}/phalanx-bridge-${getpid()}`,
  bridge = 'qjs-lws/examples/chat-bridge';
exec(['mkdir', '-p', `${tmp}/phalanx`, `${tmp}/${bridge}`]);
open(`${tmp}/${bridge}/chat-bridge.js`, 'w').close();

unsetenv('CHAT_BRIDGE');
eq('sibling checkout', bridgeCommand(`${tmp}/phalanx/repl.js`), ['qjsm', `${tmp}/phalanx/../${bridge}/chat-bridge.js`]);
setenv('CHAT_BRIDGE', '/x/b.js');
eq('CHAT_BRIDGE wins', bridgeCommand(`${tmp}/phalanx/repl.js`), ['qjsm', '/x/b.js']);
exec(['rm', '-rf', tmp]);

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
