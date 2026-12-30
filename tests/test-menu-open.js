/* test-menu-open.js: the context menu in ChatREPL: Alt-M, Ctrl-X m and a right click open it, keys and clicks choose,
   Esc and a click outside close it. Headless: the Tui draws into a file. */
import { open } from 'std';
import { stripAnsi } from 'terminal';
import { ChatREPL } from '../lib/tui/chat-repl.js';
import { Tui } from '../lib/tui/tui.js';
import { menuItems } from '../lib/tui/keys-help.js';
import { menuModel } from '../lib/tui/menu.js';
import { contextItems } from '../lib/tui/menu-context.js';
import { messageClick } from '../lib/tui/open-message.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-menu-open: ${what}`);
};

const path = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-menu-${Date.now()}.out`;
const repl = new ChatREPL('m', () => {}, '/tmp', () => false, `${path}.hist`);
const tui = new Tui({ status: () => 'status', out: open(path, 'w'), mouse: false });
tui.start();
repl.tui = tui;

const ran = [];
repl.onImmediate = line => void ran.push(line);

const click = (b, x, y, f = 'M') => repl.handleMouse(`\x1b[<${b};${x};${y}${f}`);

/* openers */
check('closed at first', !repl.menuOpen && tui.overlay === null);
repl.handleKey('\x1bm');
check('Alt-M opens', repl.menuOpen && tui.overlay !== null);
repl.handleKey('\x1b');
check('Esc closes', !repl.menuOpen && tui.overlay === null);
repl.handleKey('\x18');
repl.handleKey('m');
check('Ctrl-X m opens', repl.menuOpen);
repl.closeMenu();
click(2, 10, 3);
check('right click opens', repl.menuOpen && tui.overlay.x === 10 && tui.overlay.y >= 1 && tui.overlay.y + tui.overlay.lines.length - 1 < tui.top);
click(2, 20, 5);
check('right click again moves it', repl.menuOpen && tui.overlay.x === 20);
click(0, 1, 1);
check('a click outside closes', !repl.menuOpen);
click(2, 10, tui.top);
check('a right click on the rule or input does not open it', !repl.menuOpen);

/* choosing: while idle cancel and send-now are not offered; "Quit" is the first of the last group, a hotkey runs at once */
repl.handleKey('\x1bm');
check('keys go to the menu, not the line', repl.menuOpen);
const hotkey = label => menuModel(contextItems(menuItems()).items).items.find(i => i.label === label).hotkey;
repl.handleKey(hotkey('Quit'));
check('a hotkey runs the item and closes', !repl.menuOpen && ran.length === 1 && ran[0] === '/quit');

repl.handleKey('\x1bm');
repl.handleKey(hotkey('Theme editor'));
check('a hotkey runs the item', !repl.menuOpen && ran.length === 2 && ran[1] === '/theme');

/* a click on an item row */
click(2, 5, 2);
repl.handleKey('\x1b[F'); // End: the window follows to the last item
const at = tui.overlay;
let row = -1;
for(let i = 0; i < at.lines.length; i++) if(stripAnsi(at.lines[i]).includes('Keyboard shortcuts')) row = i;
check('the box holds the keys item', row > 0);
click(0, at.x + 3, at.y + row);
check('a click on an item runs it', !repl.menuOpen && ran[2] === '/keys');

/* a click on a border does nothing, the wheel is ignored while open */
click(2, 5, 2);
click(0, tui.overlay.x, tui.overlay.y);
check('a click on the border keeps it open', repl.menuOpen);
click(0, tui.overlay.x + 3, tui.overlay.y);
click(0, 1, 1, 'm');
repl.handleMouse('\x1b[<64;5;5M');
check('the wheel is ignored', repl.menuOpen);
repl.closeMenu();

/* what is offered depends on the state */
const labels = ctx => contextItems(menuItems(), ctx).items.map(it => it.label);
const has = (ctx, label) => labels(ctx).includes(label);
check('cancel only while running', !has({}, 'Cancel the request') && labels({ running: true })[0] === 'Cancel the request');
check('raw view items only in it', !has({}, 'Raw view: colors') && has({ raw: true }, 'Raw view: colors') && !has({ raw: true }, 'Fold reasoning'));
check('pane closed: one item to open it', has({}, 'Open the side pane') && !has({}, 'Pane off') && !has({}, 'Pane: git'));
check('over the pane: its views', has({ pane: true, onPane: true }, 'Pane: git') && !has({ pane: true, onPane: true }, 'Fold reasoning'));
check('a panel', contextItems(menuItems(), { open: Object.assign(() => {}, { target: { kind: 'panel', n: 3 } }) }).title === 'panel #3');

/* a right click on a reply offers it first */
tui.write(tui.clickText('a reply line\n', messageClick('assistant', 'a reply line')));
let y = 1;
while(y < tui.top && tui.clickAt(1, y)?.target?.kind !== 'assistant') y++;
click(2, 60, y);
const text = tui.overlay.lines.map(stripAnsi).join('\n');
check('right of the text on its row finds the reply', text.includes(' reply ') && text.indexOf('Copy the reply') > 0 && text.indexOf('Open the reply') < text.indexOf('Verbose'));
repl.closeMenu();

tui.close();
console.log('test-menu-open: ok');
