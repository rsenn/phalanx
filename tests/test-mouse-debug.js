/* test-mouse-debug.js: the mouse-event popover: parseMouse decodes reports, Ctrl-X M opens it in ChatREPL, it lists
   and swallows mouse reports, c clears, Esc closes. Headless: the Tui draws into a file. */
import { open } from 'std';
import { stripAnsi } from 'terminal';
import { ChatREPL } from '../lib/tui/chat-repl.js';
import { Tui } from '../lib/tui/tui.js';
import { mouseDebugLines, parseMouse, pushEvent, MAX } from '../lib/tui/mouse-debug.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-mouse-debug: ${what}`);
};

let e = parseMouse('\x1b[<0;10;5M');
check('left press', e.kind === 'left' && e.x === 10 && e.y === 5 && e.press && !e.mods.length);
e = parseMouse('\x1b[<2;1;1m');
check('right release', e.kind === 'right' && !e.press);
e = parseMouse('\x1b[<64;3;4M');
check('wheel up', e.kind === 'wheel up');
e = parseMouse('\x1b[<69;3;4M');
check('shift wheel down', e.kind === 'wheel down' && e.mods.join() === 'shift' && parseMouse('\x1b[<65;1;1M').kind === 'wheel down');
e = parseMouse('\x1b[<32;7;8M');
check('drag', e.kind === 'left drag');
e = parseMouse('\x1b[<59;7;8M');
check('move with ctrl+alt', e.kind === 'move' && e.mods.join() === 'alt,ctrl');
check('not a report', parseMouse('abc') === null);

let log = [];
for(let i = 0; i < MAX + 5; i++) log = pushEvent(log, e);
check('log is capped', log.length === MAX);

const box = mouseDebugLines([e], { maxWidth: 60, maxHeight: 10 });
check('box lists the event', stripAnsi(box.lines.join('\n')).includes('move') && box.height === box.lines.length);
check('empty box has a hint', stripAnsi(mouseDebugLines([]).lines.join('\n')).includes('move, click or scroll'));

const path = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-mouse-${Date.now()}.out`;
const repl = new ChatREPL('m', () => {}, '/tmp', () => false, `${path}.hist`);
const tui = new Tui({ status: () => 'status', out: open(path, 'w'), mouse: false });
tui.start();
repl.tui = tui;

check('closed at first', !repl.mouseDebugOpen && tui.overlay === null);
repl.handleKey('\x18');
repl.handleKey('M');
check('Ctrl-X M opens', repl.mouseDebugOpen && tui.overlay !== null);
repl.handleMouse('\x1b[<0;10;3M');
repl.handleMouse('\x1b[<64;10;3M');
check('events are listed', stripAnsi(tui.overlay.lines.join('\n')).includes('wheel up') && stripAnsi(tui.overlay.lines.join('\n')).includes('left'));
repl.handleKey('c');
check('c clears', stripAnsi(tui.overlay.lines.join('\n')).includes('move, click or scroll'));
repl.handleKey('\x1b');
check('Esc closes', !repl.mouseDebugOpen && tui.overlay === null);
repl.handleKey('\x18');
repl.handleKey('M');
repl.handleKey('\x18');
repl.handleKey('M');
check('Ctrl-X M again closes', !repl.mouseDebugOpen && tui.overlay === null);
repl.handleMouse('\x1b[<2;10;3M');
check('right click opens the menu when the popover is closed', repl.menuOpen);
console.log('test-mouse-debug: ok');
