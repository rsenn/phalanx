/* test-pane-pager.js: a click on panes 5-7 opens them in the pager */
import { clickToPager } from '../lib/tui/pane-pager.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-pane-pager: ${what}`);
};

const opened = [];
const repl = { openPager: (title, text, o) => opened.push({ title, text, ...o }) };
const tui = { cols: 120, rows: 30, paneOff: 7 };
const lines = width => Object.assign(Array.from({ length: 40 }, (_, i) => `row ${i} of ${width}`), { foot: ['keys'] });

runtime.reportPane = null;
for(const mode of ['quota', 'context', 'report']) {
  runtime.split = { mode };
  check(`${mode} opens`, clickToPager(tui, repl, 3, lines));
}
check('the whole view, drawn for the screen', opened[0].text.startsWith('row 0 of 118') && opened[0].text.endsWith('keys'));
check('at the line the pane shows first', opened[0].line === 7 && opened[0].title === 'quota');

runtime.split = { mode: 'git' };
check('other views stay', !clickToPager(tui, repl, 3, lines));
runtime.split = { mode: 'quota' };
check('an empty row does nothing', !clickToPager({ ...tui, paneOff: 0 }, repl, 3, () => ['one']));
console.log('test-pane-pager: ok');
