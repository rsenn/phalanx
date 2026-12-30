/* test-event-debug.js: the input-event popover: parseMouse and parseKey decode, Ctrl-X M opens it in ChatREPL, it lists keys
   and mouse reports (the mouse is swallowed), c clears, Esc closes. Headless: the Tui draws into a file. */
import { open } from 'std';
import { stripAnsi } from 'terminal';
import { ChatREPL } from '../lib/tui/chat-repl.js';
import { Tui } from '../lib/tui/tui.js';
import { EventDebugBox, eventDebugLines, parseMouse, emptyState, inputState, parseKey, pushEvent, MAX } from '../lib/tui/event-debug.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-event-debug: ${what}`);
};

/* EventDebugBox: toggle opens and closes, add counts, clear empties the log */
const fake = { width: 80, top: 20, overlay: null, setOverlay(o) { this.overlay = o; } };
const shut = [];
const popover = new EventDebugBox({ tui: () => fake, blocked: () => false, closeMenu: () => shut.push(1) });
check('popover opens, the menu closes', popover.toggle() && popover.isOpen && !!fake.overlay && shut.length === 1);
popover.add(parseKey('a'));
const shown = () => stripAnsi(fake.overlay.lines.join('\n'));
const listed = shown();
popover.clear();
check('add lists, clear empties', popover.isOpen && shown() !== listed);
check('popover closes', !popover.toggle() && !popover.isOpen && !fake.overlay);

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

let st = emptyState();
st = inputState(st, parseMouse('\x1b[<0;10;5M'));
check('left down', st.down.join() === 'left' && st.x === 10 && st.y === 5);
st = inputState(st, parseMouse('\x1b[<2;11;5M'));
check('left+right down', st.down.join() === 'left,right');
st = inputState(st, parseMouse('\x1b[<34;12;6M'));
check('drag keeps buttons, moves cell', st.down.join() === 'left,right' && st.x === 12 && st.y === 6);
st = inputState(st, parseMouse('\x1b[<0;12;6m'));
check('left released', st.down.join() === 'right');
st = inputState(st, parseMouse('\x1b[<64;1;2M'));
check('wheel changes the cell only', st.down.join() === 'right' && st.x === 1 && st.y === 2);
check('state line is always there', stripAnsi(eventDebugLines([], { state: st }).lines.join('\n')).includes('buttons: right'));

const key = (raw, kind, mods = []) => {
  const k = parseKey(raw);
  check(`key ${JSON.stringify(raw)} is ${kind}, got ${k.kind}`, k.kind === kind && k.mods.join() === mods.join());
};
key('a', 'a');
key('A', 'Shift+A', ['shift']);
key('\x01', 'Ctrl+A', ['ctrl']);
key('\r', 'Enter');
key('\t', 'Tab');
key('\x1b', 'Esc');
key('\x7f', 'Backspace');
key('\x1b[A', 'Up');
key('\x1b[1;5A', 'Ctrl+Up', ['ctrl']);
key('\x1b[1;7C', 'Ctrl+Alt+Right', ['ctrl', 'alt']);
key('\x1b[5~', 'PgUp');
key('\x1b[3;2~', 'Shift+Delete', ['shift']);
key('\x1b[Z', 'Shift+Tab', ['shift']);
key('\x1bOQ', 'F2');
key('\x1bf', 'Alt+f', ['alt']);
key('\x1b\x01', 'Ctrl+Alt+A', ['ctrl', 'alt']);
st = inputState(emptyState(), parseKey('\x1b[1;5A'));
check('key state', st.key === 'Ctrl+Up' && st.mods.join() === 'ctrl');
check('state shows mods and key', /mods:\s+ctrl/.test(stripAnsi(eventDebugLines([], { state: st }).lines.join('\n'))) && stripAnsi(eventDebugLines([], { state: st }).lines.join('\n')).includes('key:     Ctrl+Up'));

const box = eventDebugLines([e], { maxWidth: 60, maxHeight: 10 });
check('box lists the event', stripAnsi(box.lines.join('\n')).includes('move') && box.height === box.lines.length);
check('empty box has a hint', stripAnsi(eventDebugLines([]).lines.join('\n')).includes('press a key'));

const path = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-mouse-${Date.now()}.out`;
const repl = new ChatREPL('m', () => {}, '/tmp', () => false, `${path}.hist`);
const tui = new Tui({ status: () => 'status', out: open(path, 'w'), mouse: false });
tui.start();
repl.tui = tui;

check('closed at first', !repl.eventDebugOpen && tui.overlay === null);
repl.handleKey('\x18');
repl.handleKey('M');
check('Ctrl-X M opens', repl.eventDebugOpen && tui.overlay !== null);
check('lower right', tui.overlay.x + [...stripAnsi(tui.overlay.lines[0])].length - 1 === tui.width && tui.overlay.y + tui.overlay.lines.length - 1 === tui.top - 1);
check('state shown before any event', stripAnsi(tui.overlay.lines.join('\n')).includes('buttons: none'));
repl.handleMouse('\x1b[<0;10;3M');
repl.handleMouse('\x1b[<64;10;3M');
check('button state and cell show', /buttons: left\s+x= 10 y=  3/.test(stripAnsi(tui.overlay.lines.join('\n'))));
check('events are listed', stripAnsi(tui.overlay.lines.join('\n')).includes('wheel up') && stripAnsi(tui.overlay.lines.join('\n')).includes('left'));
repl.handleKey('c');
check('c clears', stripAnsi(tui.overlay.lines.join('\n')).includes('press a key'));
repl.handleKey('\x1b[1;5B');
check('keys are listed too', stripAnsi(tui.overlay.lines.join('\n')).includes('Ctrl+Down'));
repl.handleKey('\x1b');
check('Esc closes', !repl.eventDebugOpen && tui.overlay === null);
repl.handleKey('\x18');
repl.handleKey('M');
repl.handleKey('\x18');
repl.handleKey('M');
check('Ctrl-X M again closes', !repl.eventDebugOpen && tui.overlay === null);
repl.handleMouse('\x1b[<2;10;3M');
check('right click opens the menu when the popover is closed', repl.menuOpen);
console.log('test-event-debug: ok');
