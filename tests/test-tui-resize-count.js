/* test-tui-resize-count.js: one resize should give exactly one redraw */
import { open } from 'std';
import { Tui } from '../lib/tui/tui.js';
import { setTimeout } from 'quickjs:os';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-tui-resize-count: ${what}`);
};

const out = open('/tmp/phalanx-test-tui-resize-count.out', 'w');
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

/* first resize - manually set cols/rows then call resize */
redrawCount = 0;
tui.cols = 80;
tui.rows = 40;
tui.resize();
check('first resize gives exactly one redraw', redrawCount === 1);

/* wait for the settle timer - should NOT trigger another redraw since size didn't change */
await new Promise(r => setTimeout(r, 300));
check('after timer, no additional redraw (size unchanged)', redrawCount === 1);

/* now test actual size change */
redrawCount = 0;
tui.cols = 100;
tui.rows = 50;
tui.resize();
check('size change gives one redraw', redrawCount === 1);

await new Promise(r => setTimeout(r, 300));
check('after timer with size change, no second redraw', redrawCount === 1);

tui.close();
console.log('test-tui-resize-count: ok');