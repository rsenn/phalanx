/* test-complete-popup.js: the bounded completion box and its keys */
import { popupKey, popupLines } from '../lib/tui/complete-popup.js';
import { argLabel, completeArgs } from '../lib/tui/complete-args.js';
import { panels } from '../lib/session/state.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-complete-popup: ${what}`);
};

const items = Array.from({ length: 50 }, (_, i) => `name-${i}/`);
const a = popupLines(items, { cursor: 0 });
check('bounded to 10 rows plus borders', a.height === 12 && a.lines.length === 12);
check('width bounded', a.width <= 60);

const b = popupLines(items, { cursor: 25, first: 0 });
check('the cursor row is in view', b.first <= 25 && 25 < b.first + 10);
check('shows the count', b.lines[0].includes('26/50'));

check('Tab moves on', popupKey('\t', 0, 50).cursor === 1);
check('Tab wraps', popupKey('\t', 49, 50).cursor === 0);
check('Shift-Tab wraps back', popupKey('\x1b[Z', 0, 50).cursor === 49);
check('Enter takes', popupKey('\r', 3, 50).action === 'take');
check('Esc closes', popupKey('\x1b', 3, 50).action === 'close');
check('a letter passes', popupKey('x', 3, 50).action === 'pass');

const one = popupLines(['only'], { cursor: 0 });
check('one item, three lines', one.height === 3);

check('no kept panel, no number', completeArgs('/copy', [], '').length === 0 && completeArgs('/view', [], '').length === 0);

panels.push({ title: 'reasoning', text: 'The user wants\n a \x1b[1mcopy\x1b[0m command' }, { title: 'x'.repeat(30), text: '' });
const n = String(panels.length - 1);
check('a panel number shows its kind and first words', argLabel('/view ', `${n} `).trim() === `${n}  reasoning  The user wants a copy command`);
check('a long title is cut', argLabel('/view ', String(panels.length)).includes(`${'x'.repeat(19)}…`));
check('other words and commands stay', argLabel('/view ', 'agent-1') === null && argLabel('/think ', n) === null && argLabel('/view ', '999') === null);
check('/copy completes and labels like /view', completeArgs('/copy', [], '').join() === '1,2' && argLabel('/copy ', n) === argLabel('/view ', n));

console.log('test-complete-popup: ok');
