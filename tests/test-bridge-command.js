/* test-bridge-command.js: which chat-bridge a repl starts, and its restarts. */
import { bridgeCommand, startBridge } from '../lib/gateway/bridge-process.js';
import { setSink } from '../lib/events.js';
import { exit, getenv, loadFile, open, setenv, unsetenv } from 'std';
import { exec, getpid, kill, setTimeout } from 'os';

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

/* a bridge that exits is started again on the port it had */
const log = `${tmp}/starts`,
  fake = open(`${tmp}/fake.js`, 'w');
fake.puts(`import { open, out } from 'std';
import { getpid, setTimeout } from 'os';
const listen = scriptArgs[scriptArgs.indexOf('--listen') + 1], f = open('${log}', 'a');
f.puts(getpid() + ' ' + listen + '\\n');
f.close();
out.puts('chat-bridge: http://127.0.0.1:' + (+listen || 4321) + '/v1\\n');
out.flush();
setTimeout(() => {}, 60000);
`);
fake.close();
setenv('CHAT_BRIDGE', `${tmp}/fake.js`);

const starts = () => (loadFile(log) ?? '').trim().split('\n').map(l => l.split(' '));
const until = async done => {
  for(let i = 0; i < 100 && !done(); i++) await new Promise(r => setTimeout(r, 50));
};
const alive = pid => kill(pid, 0) === 0;

const notes = [];
setSink(e => notes.push(e.text));

const b = await startBridge({});
const first = b.pid;
kill(first, 9);
await until(() => starts().length == 2);
eq('the note says how it ended', notes[0].startsWith('chat-bridge ended (signal 9)'), true);
eq('started again on the same port', [starts()[1][1], b.url], ['4321', 'http://127.0.0.1:4321/v1']);
eq('the handle follows the new process', [b.pid != first, b.pid], [true, +starts()[1][0]]);

const second = b.pid;
b.stop();
await until(() => false);
eq('stop ends it for good', [alive(second), starts().length], [false, 2]);

const c = await startBridge({});
for(let n = 3; n <= 7; n++) {
  if(c.pid) kill(c.pid, 9);
  await until(() => starts().length > n);
}
eq('a bridge that keeps exiting is left down', [starts().length, c.pid], [6, 0]);
c.stop();
exec(['rm', '-rf', tmp]);

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
