/* test-complete-popup.js: the bounded completion box and its keys */
import { popupKey, popupLines } from '../lib/tui/complete-popup.js';
import { argLabel, completeArgs } from '../lib/tui/complete-args.js';
import { keepPanel, panels } from '../lib/session/state.js';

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
const plain = s => s?.replace(/\x1b\[[\d;]*m/g, '');
check('a panel number shows its kind and first words', plain(argLabel('/view ', `${n} `)) === `${n}  38B  main  reasoning  The user wants a copy command`);
check('a long title is cut', argLabel('/view ', String(panels.length)).includes(`${'x'.repeat(19)}…`));
check('other words and commands stay', argLabel('/view ', 'agent-1') === null && argLabel('/think ', n) === null && argLabel('/view ', '999') === null);
check('/copy completes and labels like /view', completeArgs('/copy', [], '').join() === '1,2' && argLabel('/copy ', n) === argLabel('/view ', n));

const m = keepPanel('agent-2 ◀ planner', 'do it');
const row = argLabel('/view ', String(m));
check('an agent panel names its agent once', plain(row) === `${m}   5B  agent-2  ◀ planner  do it`);
check('number and agent are coloured', row.startsWith('\x1b[') && /\x1b\[38;2;[\d;]+magent-2/.test(row));
check('a named agent is passed in', panels[keepPanel('critic ◀ planner', 'x', 'critic') - 1].who === 'critic');

const sel = popupLines(['\x1b[36m1\x1b[0m  ' + 'y'.repeat(80)], { cursor: 0 }).lines[1];
check('the selection keeps its background past a reset', sel.split('\x1b[0m').slice(1, -2).every(p => p.startsWith('\x1b[48;') || p.startsWith('\x1b[38;')));

console.log('test-complete-popup: ok');
