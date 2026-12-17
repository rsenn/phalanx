/* test-scroll-modifiers.js: wheel and PgUp/PgDn with Ctrl (finer) and Alt (coarser); Ctrl-X PgUp scrolls the pane. Headless. */
import { open } from 'std';
import { ChatREPL } from '../lib/tui/chat-repl.js';
import { Tui } from '../lib/tui/tui.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-scroll-modifiers: ${what}`);
};

const path = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-scroll-${Date.now()}.out`;
const repl = new ChatREPL('m', () => {}, '/tmp', () => false, `${path}.hist`);
const tui = new Tui({ status: () => 'status', out: open(path, 'w'), mouse: false });
tui.start();
repl.tui = tui;

for(let i = 0; i < 200; i++) tui.write(`line ${i}\n`);
tui.setPane(() => Array.from({ length: 200 }, (_, i) => `pane ${i}`));

const page = tui.top - 2;
const wheel = (b, x = 5) => repl.handleMouse(`\x1b[<${b};${x};5M`);

wheel(64);
check('wheel: 3 lines', tui.scrollOff === 3);
wheel(64 + 16);
check('Ctrl wheel: 1 line', tui.scrollOff === 4);
wheel(64 + 8);
check('Alt wheel: a page', tui.scrollOff === 4 + page);
wheel(65 + 8);
check('Alt wheel down: a page back', tui.scrollOff === 4);
repl.handleKey('\x1b[5;3~');
repl.handleKey('\x1b[6;3~');
check('Alt-PgDn with the pane open: a pane page down', tui.paneOff === page && tui.scrollOff === 4);
repl.handleKey('\x1b[5;3~');
check('Alt-PgUp with the pane open: a pane page back up', tui.paneOff === 0 && tui.scrollOff === 4);
const paneRows = () => Array.from({ length: 200 }, (_, i) => `pane ${i}`);
tui.setPane(null);
repl.handleKey('\x1b[5;3~');
check('Alt-PgUp without a pane: the top', tui.scrollOff > 100);
repl.handleKey('\x1b[6;3~');
check('Alt-PgDn without a pane: the end', tui.scrollOff === 0);
tui.setPane(paneRows);
repl.handleKey('\x1b[5;5~');
check('Ctrl-PgUp: half a page', tui.scrollOff === page >> 1);
repl.handleKey('\x18');
repl.handleKey('\x1b[6~');
check('Ctrl-X PgDn: a pane page', tui.paneOff === page);
wheel(65, tui.width + 5);
check('wheel over the pane: 3 lines', tui.paneOff === page + 3);
console.log('test-scroll-modifiers: ok');
