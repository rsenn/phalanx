/* web/server.js: a line for a real session reaches its socket after attach,
 * and without attach it is refused instead of going to the gateway.
 */
import * as os from 'os';
import * as std from 'std';

const tmp = `/tmp/phalanx-web-attach-${os.getpid()}`;
const sockPath = `${tmp}/phalanx/s.sock`;
const port = 18000 + (os.getpid() % 1000);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
const ok = (cond, what) => { if(!cond) { fails++; console.log('FAIL', what); } };

os.mkdir(tmp);
os.mkdir(`${tmp}/phalanx`);

const got = [];
const session = Bun.listen({ unix: sockPath, socket: { data(_s, b) { got.push(new TextDecoder().decode(b)); } } });
const f = std.open(`${tmp}/phalanx/s.json`, 'w');
f.puts(JSON.stringify({ pid: os.getpid(), name: 'fake', sock: sockPath }));
f.close();

/* the gateway URL points nowhere, so a request to it would answer with "web ask" */
const env = { ...std.getenviron(), XDG_RUNTIME_DIR: tmp, FREELLMAPI_URL: 'http://127.0.0.1:1/v1' };
const pid = os.exec(['qjsm', 'web/server.js', '--no-auth', '-p', String(port)], { block: false, env });

async function open() {
  for(let i = 0; i < 50; i++) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const out = [];
    const up = await new Promise(r => { ws.onopen = () => r(true); ws.onerror = () => r(false); });

    if(up) {
      ws.onmessage = e => out.push(String(e.data));
      return { ws, out };
    }
    await sleep(100);
  }
  throw new Error('server did not come up');
}

try {
  const { ws, out } = await open();
  const send = m => ws.send(JSON.stringify({ session_id: String(os.getpid()), ...m }));

  send({ type: 'input', data: 'hello\n' });
  await sleep(500);
  ok(out.some(m => m.includes('not attached')), 'refused without attach');
  ok(!out.some(m => m.includes('web ask')), 'no gateway request');

  send({ type: 'attach' });
  await sleep(500);
  send({ type: 'input', data: '/model auto\n' });
  await sleep(500);
  ok(got.join('') == '/model auto\n', `line reaches the session: ${JSON.stringify(got)}`);
  ws.close();
} finally {
  os.kill(pid, os.SIGTERM);
  os.waitpid(pid, 0);
  session.stop(true);
  os.remove(sockPath);
  os.remove(`${tmp}/phalanx/s.json`);
  os.remove(`${tmp}/phalanx`);
  os.remove(tmp);
}

console.log(fails ? `${fails} failed` : 'ok');
std.exit(fails ? 1 : 0);
