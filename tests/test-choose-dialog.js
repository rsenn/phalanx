/* test-choose-dialog.js: the keys, the filter and the scroll window of the choose() dialog */
import { dialogKey, pickAnswer, scrollWindow, visibleOptions } from '../lib/tui/choose-dialog.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-choose-dialog: ${what}`);
};

const dialog = (options, extra = {}) => ({ options, plain: options.map(o => o.toLowerCase()), filter: '', filterable: false, sel: 0, ...extra });

check('a number picks that option', pickAnswer('2', 3) === 1);
check('y picks the first, anything else the last', pickAnswer('y', 3) === 0 && pickAnswer('Yes', 3) === 0 && pickAnswer('n', 3) === 2 && pickAnswer('9', 3) === 2 && pickAnswer(undefined, 3) === 2);

let d = dialog(['Yes', 'Always', 'No']);
check('down moves, wraps', dialogKey(d, '\x1b[B') === null && d.sel === 1 && (dialogKey(d, 'j'), dialogKey(d, 'j'), d.sel === 0));
check('up wraps to the end', (dialogKey(d, 'k'), d.sel === 2));
check('Enter finishes the selection', dialogKey(d, '\r').finish === 2);
check('a digit finishes', dialogKey(d, '2').finish === 1);
check('Esc Esc and Ctrl-C take the last', dialogKey(d, '\x1b\x1b').finish === 2 && dialogKey(d, '\x03').finish === 2);
check('v asks for the view only when there is one', dialogKey(d, 'v') === null && dialogKey({ ...d, view: () => {} }, 'v').view === true);

d = dialog(['alpha one', 'beta two', 'alpha three', 'none'], { filterable: true });
dialogKey(d, 'a');
dialogKey(d, 'l');
check('typing filters, the last option stays', JSON.stringify(visibleOptions(d)) === '[0,2,3]');
check('j is text while filtering', (dialogKey(d, 'j'), d.filter === 'alj' && JSON.stringify(visibleOptions(d)) === '[3]'));
dialogKey(d, '\x7f');
check('Backspace removes a char', d.filter === 'al');
check('the first Esc Esc clears, the second ends', dialogKey(d, '\x1b\x1b') === null && d.filter === '' && dialogKey(d, '\x1b\x1b').finish === 3);
dialogKey(d, 'beta');
check('Enter picks the visible one, mapped to its index', dialogKey(d, '\r').finish === 1);

d = dialog(Array.from({ length: 40 }, (_, i) => `o${i}`));
let rows = scrollWindow(d, 40, 30);
check('the window is half the rows minus 4 high', rows === 11 && d.top === 0);
d.sel = 39;
rows = scrollWindow(d, 40, 30);
check('the window follows the selection', d.top === 29 && d.sel === 39);
dialogKey(d, '\x1b[H');
scrollWindow(d, 40, 30);
check('Home returns to the top', d.sel === 0 && d.top === 0);

{
  /* 40 rows: the input region holds 20 lines, so 16 options show; the selection never leaves them */
  const long = { options: Array.from({ length: 60 }, (_, i) => `m${i}`), plain: [], filter: '', filterable: false, sel: 0 };
  let rows = scrollWindow(long, 60, 40);
  check('window fits half the terminal', rows === 16);
  for(let i = 0; i < 20; i++) (dialogKey(long, '\x1b[B', 40), (rows = scrollWindow(long, 60, 40)));
  check('selection below the last row scrolls', long.sel === 20 && long.top === 5 && long.sel < long.top + rows);
}

{
  /* two markable models, then 'build' and 'none' */
  const m = dialog(['alpha one', 'beta two', 'build', 'none'], { filterable: true, markable: 2, marked: new Set() });
  dialogKey(m, '\t');
  dialogKey(m, ' ');
  check('Tab and Space mark and step on', [...m.marked].join() === '0,1' && m.sel === 2);
  dialogKey(m, '\x1b[2~');
  check('the other rows cannot be marked', m.marked.size === 2 && m.sel === 2);
  dialogKey(m, '\x1b[H');
  dialogKey(m, '\x1b[2~');
  check('a second mark takes it back', [...m.marked].join() === '1');
  dialogKey(m, 'a');
  dialogKey(m, ' ');
  check('Space is text while a filter is typed', m.filter === 'a ' && m.marked.size === 1);
  const pinned = dialogKey(m, '\x14');
  check('Ctrl-T pins', pinned.pin === true && pinned.finish === 0);
  m.marked.clear();
  m.filter = '';
  m.sel = 3;
  check('Ctrl-T on the way-out row does nothing', dialogKey(m, '\x14') === null);
}

console.log('test-choose-dialog: ok');
