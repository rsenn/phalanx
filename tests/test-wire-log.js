/* the wire log of the raw view, and the Tui drawing it in place of the transcript */
import * as std from 'std';
import { Tui } from '../lib/tui/tui.js';
import { bodyEntry, indentJson, splitRecords, toggleRawView, wire, wrapCommas, WireLogger } from '../lib/wire/wire-log.js';

const ok = (name, cond) => {
  if(!cond) {
    console.log(`FAIL ${name}`);
    std.exit(1);
  }
};
const plain = width => wire.rows(width).join('\n').replace(/\x1b\[[0-9;]*m/g, '');

const logger = new WireLogger('/dev/null', false);
logger.request('POST', 'https://x.test/v1/chat/completions?key=SECRET1&alt=sse', { authorization: 'Bearer SECRET2', 'x-goog-api-key': 'SECRET3', 'content-type': 'application/json' });
logger.body({ model: 'm', messages: [] });
logger.response(200, 'OK', new Map([['set-cookie', 'SECRET4'], ['server', 'nginx']]));

const out = plain(200);
ok('request line', out.includes('→ POST https://x.test/v1/chat/completions?key=[redacted]&alt=sse'));
ok('status line and header', out.includes('← 200 OK') && out.includes('server: nginx'));
ok('secrets redacted', !out.includes('SECRET'));
ok('one json line', out.includes('{"model":"m","messages":[]}'));

ok('xml', bodyEntry('<?xml version="1.0"?>\n<a/>').kind === 'xml');
ok('text', bodyEntry('Bad Gateway').kind === 'text');
ok('binary string is hex', bodyEntry('a\x00\x1b').text.startsWith('00000000  61 00 1b'));
ok('bytes are hex', bodyEntry(new Uint8Array([0x89, 0x50]).buffer).text.includes('89 50'));
ok('long body keeps both ends', /^x+\n\.\.\. \d+ more characters \.\.\.\ny+$/.test(bodyEntry('x'.repeat(20000) + 'y'.repeat(20000)).text));
ok('wrapped to the width', wire.rows(20).every(r => r.replace(/\x1b\[[0-9;]*m/g, '').length <= 20));

/* side traffic is hidden, also when it starts while a chat answer streams */
const poll = logger.request('GET', 'http://x.test:3001/api/models', {});
logger.request('POST', 'https://x.test/v1/chat/completions', {});
const late = logger.request('GET', 'http://x.test:3001/v1/usage', {});
logger.body({ delta: 'CHATCHUNK' });
poll.body({ table: 'ADMINTABLE' });
late.body({ used: 'USAGEROW' });
ok('only the chat is shown', plain(200).includes('CHATCHUNK') && plain(200).includes('/chat/completions') && !/api\/models|ADMINTABLE|v1\/usage|USAGEROW/.test(plain(200)));
wire.all = true;
ok('all shows the rest', plain(200).includes('ADMINTABLE') && plain(200).includes('USAGEROW'));
wire.all = false;
ok('gemini chat url counts as chat', (logger.request('POST', 'https://x.test/v1beta/models/g:streamGenerateContent?alt=sse', {}), plain(200).includes(':streamGenerateContent')));

const before = wire.entries.filter(e => !e.side).length;
for(let i = 0; i < 100; i++) poll.body('z'.repeat(20000));
ok('side traffic is dropped first', wire.entries.filter(e => !e.side).length === before);

const strip = rows => rows.map(r => r.replace(/\x1b\[[0-9;]*m/g, ''));
ok('indented json', indentJson('{"a":[1,{}],"b":"x, {y}"}') === '{\n  "a": [\n    1,\n    {}\n  ],\n  "b": "x, {y}"\n}');
const cutText = indentJson(bodyEntry(JSON.stringify({ a: 'x'.repeat(20000), b: 1 })).text);
ok('cut json keeps its mark and indents after the cut string', /\n\.\.\. \d+ more characters \.\.\.\nx+",\n +"b": 1\n/.test(cutText));
ok('verbose indents', strip(wire.rows(200, true)).includes('  "model": "m",'));
ok('not verbose: one line', strip(wire.rows(200, false)).includes('{"model":"m","messages":[]}'));
ok('a wrapped value stays under its line', strip(wire.rows(8, true)).every(r => r.length <= 8));

ok('a record per line', splitRecords('[{"a":"},{"},{"a":2}]') === '[{"a":"},{"},\n{"a":2}]');
const dense = wrapCommas('{"modelId":"glm-5.3","remainingMs":53003227},', 30, s => s);
ok('wraps after a comma, indented', dense.join('|') === '{"modelId":"glm-5.3",|  "remainingMs":53003227},');
ok('a wide value is still cut to the width', wrapCommas(`{"k":"${'x'.repeat(50)}"}`, 20, s => s).every(r => r.length <= 20));

/* Alt-W and Alt-C: one row per line, and no colours */
const colored = wire.rows(20);
wire.wrap = false;
const cutRows = strip(wire.rows(20));
ok('no wrap: a row per line, cut to the width', cutRows.length < colored.length && cutRows.every(r => r.length <= 20) && cutRows.some(r => r.endsWith('…')));
wire.color = false;
ok('no colours', wire.rows(20).every(r => !r.includes('\x1b')) && wire.rows(20).join('\n') === cutRows.join('\n'));
wire.wrap = wire.color = true;
ok('both back on', wire.rows(20).join('\n') === colored.join('\n'));

const fake = { active: true, rawSource: null, drawn: 0, setRaw(s) { this.rawSource = s; this.drawn++; } };
toggleRawView(fake, 'wrap');
ok('outside the raw view the key does nothing', wire.wrap && !fake.drawn);
toggleRawView(fake);
toggleRawView(fake, 'color');
ok('in the raw view it toggles and draws again', !wire.color && fake.drawn === 2);
wire.color = true;
wire.onChange = null;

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
