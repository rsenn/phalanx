/* test-pane-drag.js: the split divider is dragged (a marker only, the panes keep their size until the release), moved
   with Ctrl-X < > or Alt-(Shift-)←/→, and bounded. Headless. */
import { open } from 'std';
import { ChatREPL } from '../lib/tui/chat-repl.js';
import { Tui } from '../lib/tui/tui.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-pane-drag: ${what}`);
};

const path = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-drag-${Date.now()}.out`;
const repl = new ChatREPL('m', () => {}, '/tmp', () => false, `${path}.hist`);
const tui = new Tui({ status: () => 'status', out: open(path, 'w'), mouse: false });
tui.start();
repl.tui = tui;
tui.setPane(() => ['pane']);

const cols = tui.cols;
const w0 = tui.width;
const e = (b, x, f = 'M') => repl.handleMouse(`\x1b[<${b};${x};5${f}`);

e(0, w0 + 1);
check('press on the divider: a marker, no resize', tui.overlay !== null && tui.width === w0);
e(32, w0 - 4);
check('motion: the marker moves, the panes keep their size', tui.overlay.x === w0 - 4 && tui.width === w0);
e(32, 2);
check('bounded on the left: the transcript keeps 40 columns', tui.overlay.x === 41);
e(32, cols);
check('bounded on the right: the pane keeps 30 columns', tui.overlay.x === cols - 29);
e(32, w0 - 4);
e(0, w0 - 4, 'm');
check('release: marker gone, panes drawn at the new split', tui.overlay === null && tui.width === w0 - 5);

const w1 = tui.paneWidth;
repl.handleKey('\x18');
repl.handleKey('<');
check('Ctrl-X <: the pane 2 columns wider', tui.paneWidth === w1 + 2);
repl.handleKey('\x18');
repl.handleKey('>');
check('Ctrl-X >: back', tui.paneWidth === w1);

repl.handleKey('\x1b[1;3D');
check('Alt-Left: the pane 2 columns wider', tui.paneWidth === w1 + 2);
repl.handleKey('\x1b[1;3C');
check('Alt-Right: back', tui.paneWidth === w1);

/* from the narrowest pane (30), so that 8 columns stay inside the bounds */
repl.handleKey('\x1b[1;4C');
check('Alt-Shift-Right: narrower, down to the bound', tui.paneWidth === Math.max(30, w1 - 8));
while(tui.paneWidth > 30) repl.handleKey('\x1b[1;4C');
repl.handleKey('\x1b[1;4D');
check('Alt-Shift-Left: the pane 8 columns wider', tui.paneWidth === 38);
repl.handleKey('\x1b[1;4C');
check('Alt-Shift-Right: 8 back', tui.paneWidth === 30);

tui.setPaneFrac(0.45);
check('a share', tui.paneWidth === Math.floor(cols * 0.45));
tui.setPaneFrac(0.99);
check('a share is bounded', tui.paneWidth === cols - 40);
tui.setPaneFrac(0.01);
check('a small share is bounded', tui.paneWidth === 30);

e(0, tui.width + 1);
repl.handleKey('x');
check('a key gives the drag up', tui.overlay === null);
/* the pane's scrollbar, in the last column */
const lines = Array.from({ length: 200 }, (_, i) => `line ${i}`);
tui.setPane(() => lines);
const bottom = tui.top - 1;
const at = (b, y, f = 'M') => repl.handleMouse(`\x1b[<${b};${cols};${y}${f}`);

at(0, 1);
check('press on the thumb: nothing moves', tui.paneOff === 0);
at(32, bottom);
check('dragged to the bottom: the last lines', tui.paneOff === tui.paneMax);
at(32, 1);
check('dragged back to the top', tui.paneOff === 0);
at(0, 1, 'm');
at(32, bottom);
check('released: motion does not scroll', tui.paneOff === 0);
at(0, bottom);
check('press on the track: the thumb jumps there', tui.paneOff === tui.paneMax);
at(0, bottom, 'm');
check('no divider drag from the scrollbar', tui.overlay === null);
console.log('test-pane-drag: ok');
