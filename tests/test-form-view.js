/* form-view and the ChatREPL forms; needs a qjsm with terminal/form:
 *   script -qec "~/Sources/qjs-modules/build/x86_64-linux-gnu/qjsm tests/test-form-view.js" /dev/null
 */
import { FormDock } from '../lib/tui/form-view.js';
import { FormView, hasWidget, loadWidget } from '../lib/form/tui.js';
import { stringWidth } from 'terminal';
import { open, getenv, setenv } from 'std';
import { ChatREPL } from '../lib/tui/chat-repl.js';
import { Tui } from '../lib/tui/tui.js';
import { exit } from 'std';

/* the user's own settings (dialogs off) must not reach the forms tested */
setenv('XDG_CONFIG_HOME', '/nonexistent');

await loadWidget();

if(!hasWidget()) {
  console.log('skipped: this qjsm has no terminal/form');
  exit(0);
}

let failed = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);

  if(!ok) failed++;
  console.log(`${ok ? 'ok' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

const size = { width: 80, rows: 20 };
const view = new FormView();
const press = (line, ...names) => names.reduce((l, name) => view.key(l, name.length > 1 ? { name } : { name, sequence: name }, size).line, line);
const text = (line, s) => [...s].reduce((l, c) => view.key(l, { name: c === ' ' ? 'space' : c, sequence: c }, size).line, line);

eq('no form', view.lines('hello', size), null);
eq('fields drawn', view.lines('/brief', size).join('\n').includes('source'), true);
const drawn = view.lines('/handoff', size, 'foot');
eq('every row of the panel is as wide as asked', drawn.filter(r => stringWidth(r) !== 80), []);
eq('its title and foot', [drawn[0].includes('/handoff'), drawn.at(-2).includes('foot')], [true, true]);
eq('each command its color', view.lines('/agent', size)[0].split('╭')[0] !== drawn[0].split('╭')[0], true);
eq('a choice writes the line', press('/brief', 'right'), '/brief explore');
eq('and back to the default', press('/brief explore', 'left'), '/brief');
eq('enter', view.key('/brief', { name: 'return' }, size).action, 'submit');
eq('esc', view.key('/brief', { name: 'escape' }, size).action, 'cancel');

/* the text field of /handoff: local, model, size, replace, text */
let line = press('/handoff', 'down', 'down', 'down', 'down');
line = text(line, 'keep the plan');
eq('typed text keeps its blanks', line, '/handoff keep the plan');

/* /brief size: letters do not go into a bare size */
line = press('/brief', 'down');
eq('field after source is size', text(line, '90'), '/brief 90');
eq('a letter is dropped', text('/brief 90', 'x'), '/brief 90');

/* the bytes a terminal sends: down, then 900; right on the first field */
eq('raw keys edit the size', new FormView().keys('/brief', '\x1b[B900', size).line, '/brief 900');
eq('raw arrow cycles', new FormView().keys('/brief', '\x1b[C', size).line, '/brief explore');
eq('raw enter stops there', new FormView().keys('/brief', '\r\x1b[C', size), { line: '/brief', action: 'submit' });

/* an on/off field is a tick-box: /handoff local is the first field */
const fresh = (line, name) => new FormView().key(line, { name }, size).line;

eq('a tick-box is drawn', new FormView().lines('/handoff', size).some(r => r.includes('[ ]')), true);
eq('space ticks it', fresh('/handoff', 'space'), '/handoff local=on');
eq('and unticks it', fresh('/handoff local=on', 'space'), '/handoff');

/* FormDock: no form without a TUI; a line run from the dock opens none */
const host = { cmd: '/brief', cursorPos: 6 };
const ran = [];
const dock = new FormDock(host, { tuiOn: () => false, dialog: () => false, secret: () => false, marked: () => undefined, clear: () => {}, base: raw => ran.push(raw) });
eq('no TUI, no form', await dock.open('/brief'), undefined);
dock.focus();
dock.dockKeys('\r');
eq('Enter in the dock runs the line', [ran, dock.focused], [['\r'], false]);
eq('run as it is, once', [await dock.open('/brief'), await dock.open('/brief')], ['/brief', undefined]);

/* ChatREPL: field keys on a typed line go into the docked form */
const path = `${getenv('TMPDIR') ?? '/tmp'}/phalanx-test-form-${Date.now()}`;
let cycled = 0,
  repl;
const tui = new Tui({ status: () => 'status', out: open(path, 'w'), mouse: false });
tui.start();

/* a fresh prompt each time: the form keeps its focused field */
const typed = (line, ...keys) => {
  repl = new ChatREPL('m', async () => {}, '/tmp', () => false, `${path}.hist`);
  repl.tui = tui;
  repl.onCycleMode = () => cycled++;
  repl.cmd = line;
  repl.cursorPos = line.length;
  for(const k of keys) repl.handleKey(k);
  return repl.cmd.trimEnd();
};
eq('down goes to size', typed('/brief ', '\x1b[B', '9'), '/brief 9');
eq('tab is not the form', typed('/brief ', '\t', '9'), '/brief 9');
eq('shift-tab cycles the mode', [typed('/brief ', '\x1b[Z', '9'), cycled], ['/brief 9', 1]);
eq('also from inside the form', [typed('/brief ', '\x1b[B', '\x1b[Z', '9'), cycled], ['/brief 9', 2]);
typed('/brief ', '\x18', '\t');
repl.handleKey('9');
eq('Ctrl-X Tab is not the form', repl.cmd, '/brief 9');

typed('/handoff keep\n  the plan');
repl.render();
eq('a multi-line buffer is one line', [repl.cmd, repl.cursorPos <= repl.cmd.length], ['/handoff keep the plan', true]);

typed('/brief ', '\x12');
repl.cmd = '/brief ';
repl.handleKey('\t');
repl.handleKey('9');
/* the readline takes Tab and ends the search; the form would write the size */
eq('not during a history search', repl.cmd, '9');

repl.handleKey('\x03');
repl.historyAdd('one');
repl.historyAdd('/brief recon');
repl.cmd = '';
repl.handleKey('\x1b[A');
eq('a recalled line', repl.cmd, '/brief recon');
repl.handleKey('\x1b[A');
eq('keeps up for the history', repl.cmd, 'one');

/* Esc closes the form and clears the line, focused or not */
eq('esc clears a typed form line', typed('/brief ', '\x1b'), '');
eq('esc clears from inside the form', typed('/brief ', '\x1b[B', '\x1b'), '');
eq('esc leaves other lines', typed('hello', '\x1b\x1b') !== '/brief', true);
eq('Ctrl-X goes back to the line', typed('/brief ', '\x1b[B', '9', '\x18'), '/brief 9');

typed('');
const chosen = repl.openForm('/brief');
repl.handleKey('\x1b');
eq('esc cancels the modal form', [await chosen, repl.cmd], [null, '']);

console.log(failed ? `${failed} FAILED` : 'all ok');
exit(failed ? 1 : 0);
