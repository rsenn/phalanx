/* test-unix-socket.js: the control socket and askPeer over Bun.listen/Bun.connect; runs as `qjsm` or `bun`
   tests/test-unix-socket.js */
import { existsSync } from 'node:fs';
import process from 'node:process';
import { ControlSocket } from '../lib/agent/control-socket.js';
import { askPeer, peerRunsActive } from '../lib/agent/peer.js';
import { checkUnixPath, lineReader, outbox } from '../lib/agent/unix-socket.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-unix-socket: ${what}`);
    process.exit(1);
  }
};
const wait = ms => new Promise(r => setTimeout(r, ms));
const throws = f => {
  try {
    f();
    return false;
  } catch(e) {
    return /bad Unix socket path/.test(e.message);
  }
};

const path = `${process.env.TMPDIR ?? '/tmp'}/pu${process.pid}.s`;
const long = `/tmp/${'x'.repeat(120)}`;
const lines = [];
let busy = false;
let respond = () => {};

check('107 bytes pass', !throws(() => checkUnixPath('y'.repeat(107))));
check('108 bytes are refused', throws(() => checkUnixPath('y'.repeat(108))));
check('multibyte counts in bytes', throws(() => checkUnixPath('ü'.repeat(54))));
check('start() refuses a long path', throws(() => new ControlSocket({}, () => {}, () => false, long).start()));

const cs = new ControlSocket(
  { name: 'unix-test', model: 'none' },
  l => {
    lines.push(l);
    respond(l);
  },
  () => busy,
  path,
);
cs.start();
check('socket file exists', existsSync(path));

/* a slow reader of a message far larger than the socket buffer, with a second one queued behind it */
const got = [];
const feed = lineReader(l => got.push(JSON.parse(l)));
const client = await Bun.connect({
  unix: path,
  socket: {
    data(s, chunk) {
      Bun.sleepSync(1);
      feed(chunk);
    },
  },
});
await wait(100);
check('hello', got[0]?.type === 'hello' && got[0].name === 'unix-test');

const big = 'aü€𝄞'.repeat(400000);
cs.event({ type: 'output', text: big });
cs.event({ type: 'ready' });
for(let i = 0; i < 200 && got.length < 3; i++) await wait(50);
check('the large message arrives intact', got[1]?.text === big);
check('the next one follows it', got[2]?.type === 'ready');

/* and the other direction */
const out = outbox(client);
const feedServer = setInterval(() => out.flush(), 20);
out.send(big + '\n');
for(let i = 0; i < 200 && !lines.length; i++) await wait(50);
clearInterval(feedServer);
check('a large line arrives intact', lines[0] === big);
client.end();
await wait(100);

/* askPeer: pre-steps and task in order, only the task's output is the answer */
lines.length = 0;
respond = l =>
  setTimeout(() => {
    cs.event({ type: 'output', text: `did ${l}\n` });
    cs.event({ type: 'ready' });
  }, 20);
let r = await askPeer({ sock: path }, ['/reset'], 'two\nlines');
check('askPeer ok', r.ok === true);
check('steps in order', lines.join('|') === '/reset|two lines');
check('answer is the task only', r.text === 'did two lines');

busy = true;
r = await askPeer({ sock: path }, [], 'x');
check('busy', r.ok === false && r.busy === true);
busy = false;

lines.length = 0;
respond = () => {};
const handle = {};
let p = askPeer({ sock: path }, [], 'long job', { handle });
await wait(100);
handle.cancel();
r = await p;
await wait(100);
check('cancel ends the wait', r.ok === false && /cancelled/.test(r.error));
check('cancel steers the peer', lines.join('|') === 'long job|stop');

/* a timeout or cancel before the connection is open */
p = askPeer({ sock: path }, [], 'x', { handle });
handle.cancel();
check('cancel at once', /cancelled/.test((await p).error));

/* close() from inside a line callback: what was just sent still arrives */
respond = () => {
  cs.event({ type: 'output', text: 'last words' });
  cs.close();
};
r = await askPeer({ sock: path }, [], 'bye', { timeoutMs: 3000 });
check('the server closing ends the wait', r.ok === false && /closed the connection/.test(r.error));
check('the last output arrives', r.text === 'last words');
check('socket file removed', !existsSync(path));

r = await askPeer({ sock: path }, [], 'x');
check('missing path', r.ok === false && r.error.startsWith(`cannot connect to ${path}`));
r = await askPeer({ sock: long }, [], 'x');
check('long path', r.ok === false && /bad Unix socket path/.test(r.error));
check('no runs left', peerRunsActive() === 0);

/* the deferred stop of a closed socket must not remove its successor's file */
const make = () => new ControlSocket({ name: 'again', model: 'none' }, () => {}, () => false, path);
const first = make();
first.start();
first.close();
const second = make();
second.start();
await wait(200);
check('the reopened socket file stays', existsSync(path));
const hello = [];
const again = await Bun.connect({ unix: path, socket: { data: (_, c) => hello.push(c) } });
await wait(100);
check('and answers', hello.length > 0);
again.end();
second.close();

console.log('ok test-unix-socket');
process.exit(0);
