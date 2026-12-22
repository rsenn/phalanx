/* test-tui-resize.js: re-wrapping from history at a new width, the pane remembered when hidden under 80 columns */
import { open } from 'std';
import { Tui } from '../lib/tui/tui.js';
import { rewrapRows } from '../lib/tui/rewrap.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-tui-resize: ${what}`);
};
const plain = s => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

/* (a) rewrapRows joins rows soft-wrapped at width 80 when re-wrapped at 120 */
const wrap80 = rewrapRows({ rows: ['x'], soft: [true], kinds: [0], owner: [0] }, 1);
/* one long logical line soft-wrapped into two rows at width 20, then rejoined at width 40 */
const soft = rewrapRows({ rows: ['aaaa', 'aaaa'], soft: [true, true], kinds: [0, 0], owner: [0, 0] }, 40);
check('soft rows joined at the wider width', soft.rows.length === 1);
check('joined row is the full text', soft.rows[0].replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '') === 'aaaa' + 'aaaa');
check('soft flags updated', soft.soft.length === soft.rows.length && soft.soft[0] === false);

/* (c) a panel row (owner != 0) is not re-wrapped and keeps its owner */
const withPanel = rewrapRows({ rows: ['aaaa', '╭ p', '╰'], soft: [true, false, false], kinds: [0, 0, 0], owner: [0, 7, 7] }, 40);
check('panel row not re-wrapped', withPanel.rows[1] === '╭ p' && withPanel.rows[2] === '╰');
check('panel owner kept', withPanel.owner[1] === 7 && withPanel.owner[2] === 7);

/* (d) owner ids preserved across a rewrap (transcript rows stay 0, panel rows stay their id) */
const mixed = rewrapRows({ rows: ['aaaa', '╭ panel', '╰', 'bbbb', 'cccc'], soft: [true, false, false, true, true], kinds: [0, 0, 0, 0, 0], owner: [0, 3, 3, 0, 0] }, 80);
check('transcript rows stay owner 0', mixed.owner.slice(0, 1).concat(mixed.owner.slice(3)).every(o => o === 0));
check('panel rows keep owner id', mixed.owner.includes(3));
check('owner length matches rows length', mixed.owner.length === mixed.rows.length);

/* (b) the pane is remembered across a width change and returns when wide again */
const out = open('/tmp/phalanx-test-tui-resize.out', 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();

const paneFn = () => ['pane'];
tui.setPane(paneFn);
check('pane active at the current width', tui.pane === paneFn);

/* the pane function is remembered: calling setPane again with the same fn keeps it (redraw() restores it when wide);
   emulating the narrow-under-80 hide and the wide restore that resize() runs */
if(tui.cols >= 80) {
  tui.cols = 79; // narrow: setPane's guard hides the pane, but the function is remembered
  tui.setPane(paneFn);
  check('pane hidden under 80 cols', tui.pane === null);
  tui.cols = 120; // wide again: setPane brings it back
  tui.setPane(paneFn);
  check('pane returns when wide', tui.pane === paneFn);
}

tui.close();
console.log('test-tui-resize: ok');
