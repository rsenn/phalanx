/* test-ping.js: a {"type":"ping"} line on the control socket is answered with ping_ack, shown to the session
   (onPing), sent to the other clients, and never taken for a prompt */
import { exit } from 'std';
import { setReadHandler, setTimeout } from 'quickjs:os';
import { TextDecoder, TextEncoder } from 'textcode';
import { AF_UNIX, SOCK_STREAM, Socket } from 'sockets';
import { ControlSocket, pingOf, unixAddr } from '../lib/agent/control-socket.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`test-ping: ${what}`);
    exit(1);
  }
};

check('pingOf object', JSON.stringify(pingOf('{"type":"ping","payload":{"a":1}}')) === '{"payload":{"a":1}}');
check('pingOf string', pingOf('{"type":"ping","payload":"x"}').payload === 'x');
check('pingOf other type', pingOf('{"type":"ask_reply"}') === null);
check('pingOf text', pingOf('ping') === null && pingOf('{bad') === null);

const path = `${process.env.TMPDIR ?? '/tmp'}/pt${Date.now() % 100000}.s`;
const lines = [];
const shown = [];
const cs = new ControlSocket({ name: 'ping-test' }, l => lines.push(l), () => false, path);

cs.onPing = (payload, at) => shown.push(payload);
cs.start();

const client = () => {
  const s = new Socket(AF_UNIX, SOCK_STREAM);
  const got = [];
  const dec = new TextDecoder();
  let buf = '';

  s.connect(unixAddr(path));
  setReadHandler(s.fd, () => {
    const b = new ArrayBuffer(65536);
    const n = s.recv(b);
    if(n <= 0) return;
    buf += dec.decode(new Uint8Array(b, 0, n), { stream: true });
    let nl;
    while((nl = buf.indexOf('\n')) !== -1) {
      got.push(JSON.parse(buf.slice(0, nl)));
      buf = buf.slice(nl + 1);
    }
  });

  return { s, got };
};

const a = client();
const b = client();

setTimeout(() => {
  a.s.send(JSON.stringify({ type: 'ping', payload: { n: 7, s: 'hi' } }) + '\n');

  setTimeout(() => {
    const ack = a.got.find(e => e.type === 'ping_ack');

    check('ack to the sender', ack && ack.ok && ack.payload.n === 7);
    check('sender gets no ping event', !a.got.some(e => e.type === 'ping'));
    check('other client gets the ping', b.got.some(e => e.type === 'ping' && e.payload.s === 'hi'));
    check('session shows it', shown.length === 1 && shown[0].n === 7);
    check('not a prompt', lines.length === 0);
    const hello = a.got.find(e => e.type === 'hello');
    check('hello says how long the session was quiet', hello && Number.isFinite(hello.idleMs) && hello.idleMs >= 0 && hello.idleMs < 5000);
    cs.close();
    console.log('ok');
    exit(0);
  }, 300);
}, 300);
