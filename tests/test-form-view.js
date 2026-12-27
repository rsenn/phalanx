/* form-view and the ChatREPL forms; needs a qjsm with terminal/form:
 *   script -qec "~/Sources/qjs-modules/build/x86_64-linux-gnu/qjsm tests/test-form-view.js" /dev/null
 */
import { FormView, hasWidget, loadWidget } from '../lib/tui/form-view.js';
import { stringWidth } from 'terminal';
import { exit } from 'std';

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

/* the text field of /handoff: local, size, replace, text */
let line = press('/handoff', 'down', 'down', 'down');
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

console.log(failed ? `${failed} FAILED` : 'all ok');
exit(failed ? 1 : 0);
