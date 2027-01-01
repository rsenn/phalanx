/* test-tui-resize-double.js: verify double-redraw fix - resize only redraws when size changes */
import { open } from 'std';
import { Tui } from '../lib/tui/tui.js';
import { setTimeout } from 'quickjs:os';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-tui-resize-double: ${what}`);
};

const out = open('/tmp/phalanx-test-tui-resize-double.out', 'w');
let redrawCount = 0;

const tui = new Tui({
  status: () => 'status',
  out,
  mouse: false,
  onResize: () => { redrawCount++; }
});

tui.start();

/* add some history */
for(let i = 0; i < 100; i++) {
  tui.write(`line ${i}\n`);
}

/* First resize: set a new size then call resize */
redrawCount = 0;
tui.cols = 80;
tui.rows = 40;
tui.resize();
check('resize with size change gives one redraw', redrawCount === 1);

/* Second resize without size change (what the timer does) - should NOT redraw */
redrawCount = 0;
tui.resize();
check('resize without size change gives NO redraw (fixed)', redrawCount === 0);

/* Third resize with size change */
redrawCount = 0;
tui.cols = 100;
tui.rows = 50;
tui.resize();
check('resize with new size change gives one redraw', redrawCount === 1);

/* Fourth resize without size change */
redrawCount = 0;
tui.resize();
check('resize without size change again gives NO redraw', redrawCount === 0);

tui.close();
console.log('test-tui-resize-double: ok (fix verified: resize only redraws when size actually changes)');