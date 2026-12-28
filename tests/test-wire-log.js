/* the wire log of the raw view, and the Tui drawing it in place of the transcript */
import * as std from 'std';
import { Tui } from '../lib/tui/tui.js';
import { bodyEntry, wire, WireLogger } from '../lib/wire/wire-log.js';

const ok = (name, cond) => {
  if(!cond) {
    console.log(`FAIL ${name}`);
    std.exit(1);
  }
};
const plain = width => wire.rows(width).join('\n').replace(/\x1b\[[0-9;]*m/g, '');

const logger = new WireLogger('/dev/null', false);
logger.request('POST', 'https://x.test/v1?key=SECRET1&alt=sse', { authorization: 'Bearer SECRET2', 'x-goog-api-key': 'SECRET3', 'content-type': 'application/json' });
logger.body({ model: 'm', messages: [] });
logger.response(200, 'OK', new Map([['set-cookie', 'SECRET4'], ['server', 'nginx']]));

const out = plain(200);
ok('request line', out.includes('→ POST https://x.test/v1?key=[redacted]&alt=sse'));
ok('status line and header', out.includes('← 200 OK') && out.includes('server: nginx'));
ok('secrets redacted', !out.includes('SECRET'));
ok('one json line', out.includes('{"model":"m","messages":[]}'));

ok('xml', bodyEntry('<?xml version="1.0"?>\n<a/>').kind === 'xml');
ok('text', bodyEntry('Bad Gateway').kind === 'text');
ok('binary string is hex', bodyEntry('a\x00\x1b').text.startsWith('00000000  61 00 1b'));
ok('bytes are hex', bodyEntry(new Uint8Array([0x89, 0x50]).buffer).text.includes('89 50'));
ok('long body keeps both ends', /^x+\n\.\.\. \d+ more characters \.\.\.\ny+$/.test(bodyEntry('x'.repeat(20000) + 'y'.repeat(20000)).text));
ok('wrapped to the width', wire.rows(20).every(r => r.replace(/\x1b\[[0-9;]*m/g, '').length <= 20));

/* Ctrl-W: the wire is drawn instead of the transcript, which keeps what is written meanwhile */
const path = '/tmp/phalanx-test-wire.out',
  screen = std.open(path, 'w');
const tui = new Tui({ status: () => 'status', out: screen, mouse: false });
const since = fn => {
  screen.flush();
  const from = std.loadFile(path).length;

  fn();
  screen.flush();
  return std.loadFile(path).slice(from);
};
tui.start();
tui.write('before\n');

const shown = since(() => tui.setRaw(wire));
ok('raw view draws the wire', shown.includes('server: nginx') && shown.includes('raw view') && !shown.includes('before'));
ok('transcript writes are not painted', !since(() => tui.write('meanwhile\n')).includes('meanwhile'));

const back = since(() => tui.setRaw(null));
ok('the transcript is back, with all of it', back.includes('before') && back.includes('meanwhile'));
tui.stop?.();

console.log('test-wire-log: ok');
std.exit(0);
