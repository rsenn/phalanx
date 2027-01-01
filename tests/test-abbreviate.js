/* test-abbreviate.js: long text cut to half the screen */
import { abbreviate } from '../lib/tui/abbreviate.js';
import { remotePanel } from '../lib/look.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-abbreviate: ${what}`);
};
const scr = { cols: 100, rows: 40 };

check('short text unchanged', abbreviate('hello\nworld', scr) === 'hello\nworld');

const many = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n');
const a = abbreviate(many, scr);
check('many lines: 20 kept, rest counted', a.split('\n').length === 21 && a.startsWith('line 0\n') && /\.\.\. 30 more lines, \d+ more chars \(verbose shows all\)$/.test(a));

const long = 'x'.repeat(5210);
const b = abbreviate(long, scr);
check('one long line: head kept, chars counted', b.length < 2000 && /\.\.\. \d+ more chars/.test(b) && Number(b.match(/(\d+) more chars/)[1]) === 5210 - b.split('\n')[0].length);

check('wrapped rows count', abbreviate(Array.from({ length: 12 }, () => 'y'.repeat(180)).join('\n'), scr).includes('more line'));
const box = remotePanel('one\ntwo', 40).replace(/\x1b\[[0-9;]*m/g, '').split('\n');
check('a remote line is a box of its own', box[0].startsWith('╭─ ⇄ remote ') && box[1].includes('one') && box[2].includes('two') && box.at(-1).startsWith('╰'));
console.log('test-abbreviate: ok');
