/* test-pager-keep.js: y and s in the pager hand over the whole text without escapes. */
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

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
