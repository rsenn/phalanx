/* test-pager-select.js: marking rows in a full-screen list (needs a tty: run under script/pty; skipped without one) */
import * as std from 'std';
import { isatty } from 'quickjs:os';
import { Pager } from '../lib/tui/pager.js';

const check = (what, ok) => {
  if(!ok) {
    std.err.puts(`test-pager-select: ${what}\n`);
    std.exit(1);
  }
};

/* ---- F11: numeric and regex filters + marks (synthetic keys, no tty needed) ---- */
const selNum = (rows) => ({ ids: rows.map((_, i) => String(i)), columns: ['Row'], cell: r => String(rows[r]), actions: { '\r': ['use', 'use'] }, onAction: () => {} });
const newNum = (rows) => new Pager({ title: 'n', text: ['head', ...rows.map((r, i) => `row ${i} ${r}`)].join('\n'), out: std.out, select: selNum(rows) }).open();

/* (a) numeric filter >10 keeps only rows >10 */
const pn = newNum([2, 15, 20, 7]);
pn.key('\x1b[C'); for(const ch of '>10') pn.key(ch); pn.key('\n');
check('numeric >10 keeps only >10', pn.visible.join() === '1,2' && pn.isOpen);
pn.close();
/* numeric =7 keeps 7 (fresh pager so the previous filter is gone) */
const pe = newNum([2, 15, 20, 7]);
pe.key('\x1b[C'); for(const ch of '=7') pe.key(ch); pe.key('\n');
check('numeric =7 keeps 7', pe.visible.join() === '3');
pe.close();

/* (b) regex /^2/ matches rows 20,22; invalid regex falls back to literal */
const pr = newNum([0, 20, 22, 5]);
pr.key('\x1b[C'); for(const ch of '/^2/') pr.key(ch); pr.key('\n');
check('regex /^2/ matches 20,22', pr.visible.join() === '1,2');
pr.close();
/* invalid regex falls back to literal (no crash, valid visible array) */
const pi = newNum([0, 20, 22, 5]);
pi.key('\x1b[C'); for(const ch of '/[/') pi.key(ch); pi.key('\n');
check('invalid regex does not crash', pi.isOpen && Array.isArray(pi.visible));
pi.close();
/* a click on a column header focuses its filter */
const pc = new Pager({ title: 'c', text: ['Name      Size', 'aaa       1', 'bbb       2'].join('\n'), out: std.out, select: { ids: ['a', 'b'], columns: ['Name', 'Size'], actions: {}, onAction: () => {} } }).open();
/* drawn behind a 5-cell gutter: Name starts at column 6, Size at column 16 */
pc.mouse('\x1b[<0;12;2M');
check('click past the first title, before the second', pc.focus === 0);
pc.mouse('\x1b[<0;16;2M');
check('click on the second title', pc.focus === 1);
pc.mouse('\x1b[<0;7;2M');
check('click on the first', pc.focus === 0);
pc.mouse('\x1b[<0;3;4M');
check('a click on a row leaves the header', pc.focus === null && pc.cursor === 1);
pc.close();
console.log('test-pager-select: synthetic filters ok');

if(!isatty(std.out.fileno())) {
  console.log('test-pager-select: skipped (no tty)');
  std.exit(0);
}

const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
const text = ['head', ...ids.map(i => `row ${i}`)].join('\n');
let got = null;
const p = new Pager({ title: 't', text, out: std.out, select: { ids, actions: { '\r': ['use', 'use'], e: ['explore', 'explore'] }, onAction: (n, l) => (got = [n, l]) } }).open();

p.key(' ');                  /* toggle a */
p.key('\x1b[B'); p.key('\x1b[B');   /* cursor on c */
p.key('\x1b[1;2B');          /* range c..d */
p.key('\x1b[1;2B');          /* range c..e */
check('cursor and range', p.cursor === 4 && [...p.marked].sort().join() === '0,2,3,4');
p.key('\x1b[1;2A');          /* shrinks back to c..d */
check('range shrinks', [...p.marked].sort().join() === '0,2,3');
p.key('\x1b[B');             /* a plain move ends the range, keeps the marks */
check('plain move keeps marks', p.cursor === 4 && p.marked.size === 3 && p.anchor === null);
p.key(' ');
check('space toggles', p.marked.has(4));
p.key(' ');
check('space toggles back', !p.marked.has(4));
p.key('c');
check('clear', p.marked.size === 0);
p.key('a');
check('all', p.marked.size === 6);
p.key('c');
p.key('G'); p.key('\r');     /* nothing marked: the row under the cursor */
check('enter acts on the cursor row when nothing is marked', got?.[0] === 'use' && got[1].join() === 'f' && !p.isOpen);

/* column filters: left/right focus a header, typing filters, marks survive hidden rows */
const cols = ['Model', 'Status'];
const data = [['alpha', 'READY'], ['beta', 'BUSY'], ['gamma', 'READY'], ['delta', 'BUSY']];
const fids = data.map(r => r[0]);
let got2 = null;
const build = ({ rows, focus, filters }) => ['head', ...rows.map(r => `${data[r][0]} ${data[r][1]}`)].join('\n') + `\n`.repeat(0);
const q = new Pager({ title: 'f', text: build({ rows: data.map((_, i) => i) }), out: std.out, select: { ids: fids, columns: cols, cell: (r, c) => data[r][c], build, actions: { '\r': ['use', 'use'] }, onAction: (n, l) => (got2 = [n, l]) } }).open();

q.key(' ');                                  /* mark alpha */
q.key('\x1b[C');                             /* focus Model */
check('right focuses the first column', q.focus === 0);
q.key('\x1b[C');                             /* Status */
q.key('b'); q.key('u');                      /* q, j, k, a, c are text here */
check('typing filters, letters that are keys are text', q.filters.get(1) === 'bu' && q.visible.join() === '1,3' && q.isOpen);
q.key('\x7f'); q.key('\x7f');
check('backspace removes the filter', q.filters.size === 0 && q.visible.length === 4);
q.key('r'); q.key('e');                      /* READY */
check('case-insensitive substring match', q.visible.join() === '0,2');
q.key('\x1b[D'); q.key('g');                 /* Model: g */
check('filters on two columns are ANDed', q.visible.join() === '2');
q.key('\x15');                               /* Ctrl-U clears Model */
check('ctrl-u clears the focused filter', !q.filters.has(0) && q.visible.join() === '0,2');
q.key('\x1b[B');                             /* back to the rows */
check('down leaves the header, the filter stays', q.focus === null && q.visible.join() === '0,2');
q.key('\x1b[B'); q.key(' ');                 /* cursor on gamma, mark it */
check('marks use the original rows', [...q.marked].sort().join() === '0,2');
q.key('\x1b\x1b');                           /* clears the filters, does not close */
check('esc esc in the rows clears the filters first', q.isOpen && q.filters.size === 0 && q.visible.length === 4);
q.key('\r');
check('marked rows are the result', got2?.[1].join() === 'alpha,gamma' && !q.isOpen);

/* shift+down while a filter has the focus leaves the header and marks a range of the filtered rows */
const q2 = new Pager({ title: 'f', text: build({ rows: data.map((_, i) => i) }), out: std.out, select: { ids: fids, columns: cols, cell: (r, c) => data[r][c], build, actions: { '\r': ['use', 'use'] }, onAction: () => {} } }).open();
q2.key('\x1b[C'); q2.key('\x1b[C');
for(const ch of 'ready') q2.key(ch);
check('filtered to READY', q2.visible.join() === '0,2' && q2.focus === 1);
q2.key('\x1b[1;2B');
check('shift+down in the filter leaves it and marks the range', q2.focus === null && [...q2.marked].sort().join() === '0,2' && q2.cursor === 1);
q2.close();

/* more ways to mark: shift+PgDn, Ctrl+A (also in a filter), the mouse (press, shift+press, ctrl+press, drag) */
const sel3 = (extra = {}) => ({ ids, columns: ['Row'], cell: r => `row ${ids[r]}`, build: ({ rows }) => ['head', ...rows.map(r => `row ${ids[r]}`)].join('\n'), actions: { '\r': ['use', 'use'] }, onAction: () => {}, ...extra });
const q3 = new Pager({ title: 'm', text: text, out: std.out, select: sel3() }).open();
q3.key('\x1b[6;2~');
check('shift+PgDn extends the range by a page', q3.marked.size === 6);
q3.key('c');
q3.key('g');
q3.key('\x1b[1;2F');
check('shift+End marks to the end', [...q3.marked].sort().join() === '0,1,2,3,4,5');
q3.key('c');
q3.key('\x01');
check('ctrl+A marks every visible row', q3.marked.size === 6);
q3.key('c');
q3.mouse('\x1b[<0;10;4M');                  /* press on row b (screen row 4) */
check('a press moves the cursor to the row', q3.cursor === 1 && q3.marked.size === 0);
q3.mouse('\x1b[<32;10;6M');                 /* drag to row d */
check('a drag marks the range from the pressed row', [...q3.marked].sort().join() === '1,2,3' && q3.cursor === 3);
q3.mouse('\x1b[<0;10;6m');                  /* release */
q3.mouse('\x1b[<4;10;8M');                  /* shift+press on row f */
check('shift+press extends the range', [...q3.marked].sort().join() === '1,2,3,4,5');
q3.mouse('\x1b[<16;10;3M');                 /* ctrl+press on row a */
check('ctrl+press toggles the row', q3.marked.has(0) && q3.cursor === 0 && q3.marked.size === 6);
q3.mouse('\x1b[<16;10;3M');
check('ctrl+press again unmarks it', !q3.marked.has(0) && q3.marked.size === 5);
q3.mouse('\x1b[<0;10;20M');                 /* below the rows */
check('a press outside the rows does nothing', q3.cursor === 0 && q3.marked.size === 5);
check('the wheel still scrolls the list (3 rows down)', (q3.mouse('\x1b[<65;10;5M'), q3.cursor === 3));
q3.close();

const q4 = new Pager({ title: 'm', text: text, out: std.out, select: sel3() }).open();
q4.key('\x1b[C');
for(const ch of 'row ') q4.key(ch);
q4.key('d');
check('filtered to row d', q4.visible.join() === '3' && q4.focus === 0);
q4.key('\x01');
check('ctrl+A in a filter leaves it and marks the visible rows only', q4.focus === null && [...q4.marked].join() === '3');
q4.close();
std.out.puts('test-pager-select: ok\n');
