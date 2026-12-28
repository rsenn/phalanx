/* test-bridge-command.js: which chat-bridge a repl starts, and its restarts. */
import { bridgeCommand, bridgeInfo, startBridge, usableBridge } from '../lib/gateway/bridge-process.js';
import { setSink } from '../lib/events.js';
import { exit, getenv, loadFile, open, setenv, unsetenv } from 'std';
import { exec, getpid, kill, setTimeout, waitpid, WNOHANG } from 'os';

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

/* one shared bridge: found, reused, replaced when it hangs or ends */
eq('a shared bridge', usableBridge(['qjsm', '/x/chat-bridge.js', '--port', '9223', 'serve']), true);
eq('a test bridge is not', usableBridge(['qjsm', '/x/chat-bridge.js', '--attach', 'serve']), false);
eq('another profile is not', usableBridge(['chat-bridge', '--profile', '/p', 'serve']), false);
eq('paid sites only when asked', usableBridge(['chat-bridge', '--allow-paid', 'serve']), false);
eq('a shell that names it is not', usableBridge(['bash', '-c', 'chat-bridge serve']), false);

setenv('HOME', tmp);
setenv('PHALANX_BRIDGE_SERVICE', `${tmp}/service`); /* not the real one */
setenv('PHALANX_BRIDGE_PGREP', `${tmp}/.*chat-bridge.*serve`);
const log = `${tmp}/starts`,
  fake = `${tmp}/chat-bridge.js`,
  f = open(fake, 'w');
f.puts(`import { open, out } from 'std';
import { getpid, setTimeout } from 'os';
import { serve, Response } from 'serve';
const listen = +scriptArgs[scriptArgs.indexOf('--listen') + 1], f = open('${log}', 'a');
const server = serve({ hostname: '127.0.0.1', port: listen, fetch: () => new Response(JSON.stringify({ source: 'chat-bridge' }), { headers: { 'content-type': 'application/json' } }) });
f.puts(getpid() + ' ' + listen + '\\n');
f.close();
out.puts('chat-bridge: http://127.0.0.1:' + server.port + '/v1\\n');
out.flush();
`);
f.close();
setenv('CHAT_BRIDGE', fake);

const starts = () => (loadFile(log) ?? '').trim().split('\n').filter(l => l).map(l => l.split(' '));
const until = async done => {
  for(let i = 0; i < 200 && !done(); i++) await new Promise(r => setTimeout(r, 50));
};
const alive = pid => kill(pid, 0) === 0 && waitpid(pid, WNOHANG)[0] !== pid;
const opts = { watchMs: 200, probeMs: 1000 };

const notes = [];
setSink(e => notes.push(e.text));

const b = await startBridge(opts);
const first = b.pid,
  port = new URL(b.url).port;
const c = await startBridge(opts);
eq('the second phalanx uses the first one', [c.pid, c.url, starts().length], [first, b.url, 1]);
c.stop();
const [info, ...more] = bridgeInfo();
eq('its pid, port and uptime', [info?.pid, info?.port, /^\d+:\d\d$/.test(info?.uptime), more.length], [first, +port, true, 0]);
eq('stop leaves the bridge running', alive(first), true);

kill(first, 9);
await until(() => starts().length == 2 && b.pid != first);
eq('started again on the same port', [starts()[1][1], new URL(b.url).port], [port, port]);
eq('the handle follows the new process', b.pid, +starts()[1][0]);

const hung = b.pid;
b.stop();
kill(hung, 19); /* SIGSTOP: listening, never answering */
const d = await startBridge(opts);
eq('a hung bridge is replaced', [d.pid != hung, alive(hung), notes.some(n => n.includes('does not answer'))], [true, false, true]);
d.stop();
kill(d.pid, 9);

/* an enabled service starts the bridge itself, phalanx waits for it */
await until(() => !alive(d.pid));
exec(['mkdir', '-p', `${tmp}/service`]);
open(`${tmp}/service/run`, 'w').close();
const before = starts().length;
setTimeout(() => exec(['qjsm', fake, '--listen', '0', 'serve'], { block: false }), 1500);
const e = await startBridge(opts);
eq('the service bridge is used, none spawned', [starts().length, e.pid], [before + 1, +starts()[before][0]]);
e.stop();
kill(e.pid, 9);

exec(['rm', '-rf', tmp]);

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
