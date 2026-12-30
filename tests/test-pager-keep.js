/* test-pager-keep.js: y and s in the pager hand over the whole text without escapes, h toggles colours. */
import { exit, open as fopen, loadFile, out } from 'std';
import { remove } from 'quickjs:os';
import { Pager } from '../lib/tui/pager.js';
import { saveText } from '../lib/attach/clipboard.js';

let failed = 0;
const ok = (what, cond) => {
  if(!cond) {
    failed++;
    console.log(`FAIL ${what}`);
  }
};

const got = [],
  dev = fopen('/dev/null', 'w'),
  pager = new Pager({
    title: '#2 a/b',
    text: '\x1b[31mone\x1b[0m\ntwo\n',
    out: dev,
    keep: { copy: t => (got.push(['copy', t]), 'copied'), save: t => (got.push(['save', t]), 'saved') },
  }).open();

ok('y keeps the pager open', pager.key('y') === true);
ok('footer says so', pager.said === 'copied');
pager.key('j');
ok('the next key clears it', pager.said === '');
pager.key('s');
ok('both get the plain text', JSON.stringify(got) === JSON.stringify([['copy', 'one\ntwo'], ['save', 'one\ntwo']]));
pager.key('q');

const path = saveText('/tmp', '#2 a/b', 'x\n');
ok('file name from the title', /^\/tmp\/[\d-]+-2-a-b\.txt$/.test(path));
ok('file holds the text', loadFile(path) === 'x\n');
remove(path);

/* h: off and on again, the drawn text read from a file */
const drawn = `/tmp/pager-keep-${Date.now()}.out`,
  screen = fopen(drawn, 'w+'),
  p = new Pager({ title: 'x', text: '{"a": 1}', out: screen }).open(),
  frame = key => {
    const from = loadFile(drawn).length;
    if(key) p.key(key);
    screen.flush();
    return loadFile(drawn).slice(from);
  },
  coloured = s => !s.includes('{"a": 1}');

ok('highlighted at first', coloured(frame()));
ok('h turns it off', !coloured(frame('h')) && p.said === 'highlighting off');
ok('h turns it on', coloured(frame('h')));
p.key('q');
remove(drawn);

/* parts: a line between them, the status names the one at the top */
const out2 = `/tmp/pager-parts-${Date.now()}.out`,
  scr = fopen(out2, 'w+'),
  body = n => Array.from({ length: 60 }, (_, i) => `${n}${i}`).join('\n'),
  m = new Pager({ title: 'remove', parts: [{ label: 'msg 1 · user', text: body('a') }, { label: 'msg 2 · tool', text: body('b') }], out: scr }).open(),
  seen = key => {
    const from = loadFile(out2).length;
    m.key(key);
    scr.flush();
    return loadFile(out2).slice(from);
  };

ok('the first part is named', seen('g').includes('msg 1 · user · 1/2 · '));
ok('the last one at the end', seen('G').includes('msg 2 · tool · 2/2 · '));
let boundary = false;
m.key('g');
for(let i = 0; i < 6; i++) boundary ||= seen(' ').includes('───');
ok('a line between them', boundary);
m.key('q');
remove(out2);

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
