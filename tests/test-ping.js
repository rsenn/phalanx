/* test-ping.js: a {"type":"ping"} line on the control socket is answered with ping_ack, shown to the session
   (onPing), sent to the other clients, and never taken for a prompt */
import process from 'node:process';
import { ControlSocket, pingOf } from '../lib/agent/control-socket.js';
import { lineReader, outbox } from '../lib/agent/unix-socket.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`test-ping: ${what}`);
    process.exit(1);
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

const client = async () => {
  const got = [];
  const feed = lineReader(l => got.push(JSON.parse(l)));
  const s = await Bun.connect({ unix: path, socket: { data: (_, chunk) => feed(chunk) } });

  return { s: outbox(s), got };
};

const a = await client();
const b = await client();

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
    process.exit(0);
  }, 300);
}, 300);
