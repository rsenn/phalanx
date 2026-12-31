/* test-changes-pane.js: the views of the changes pane, their hotkey bar and that the pane keeps it at the bottom */
import { changesPaneLines, countChange, showChangeView, CHANGE_VIEWS } from '../lib/tui/changes-pane.js';
import { numberedDiff } from '../lib/look.js';
import { runtime } from '../lib/session/runtime.js';
import { Tui } from '../lib/tui/tui.js';
import { stripAnsi } from 'terminal';
import * as std from 'std';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-changes-pane: ${what}`);
};

const edit = (path, old_string, new_string, at) => ({ title: `edit_file ${path}`, diff: numberedDiff('edit_file', { old_string, new_string }, new_string, true), at });
const changes = [edit('a.c', 'one\ntwo', 'one\n2\nthree', 1000), edit('b.h', '', 'x', 2000), edit('a.c', 'old', 'new', 3000)];
const text = lines => lines.map(stripAnsi);

const n = countChange(changes[0].diff);
check(`an unchanged line is not counted: ${JSON.stringify(n)}`, n.add === 2 && n.del === 1);

const full = text(changesPaneLines(60, changes, 'full'));
check('full: newest first', full[0] === 'changes (3), newest first' && full.findIndex(l => l.startsWith('edit_file b.h')) > full.findIndex(l => l.startsWith('edit_file a.c')));

const stat = text(changesPaneLines(60, changes, 'stat'));
check(`stat: one row per file\n${stat.join('\n')}`, stat.filter(l => l.startsWith('a.c')).length === 1 && stat.some(l => /^a\.c\s+2× \+3 -2 \++-+$/.test(l)));
check('stat: the total', stat.at(-1) === '2 files, +4 -3');

const foot = text(changesPaneLines(60, [], 'stat').foot);
check('the bar names every hotkey', CHANGE_VIEWS.every(v => foot[1].includes(`${v.name} ${v.label}`)));

const path = '/tmp/phalanx-test-changes-pane.out';
const out = std.open(path, 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();
runtime.split = { mode: 'diff', diffView: 'full' };
const many = Array.from({ length: 40 }, (_, i) => edit(`f${i}.c`, 'a', 'b', i));

if(!tui.setPane(w => changesPaneLines(w, many, runtime.split.diffView), 'diff')) {
  console.log('test-changes-pane: pane part skipped (terminal under 80 columns)');
} else {
  const height = tui.top - 1;
  check('the bar takes two rows from the scrolling', tui.paneMax === changesPaneLines(60, many).length - (height - 2));
  tui.scrollPane(5);
  showChangeView(tui, 'stat');
  check('the hotkey switches the view from the top', runtime.split.diffView === 'stat' && tui.paneOff === 0);
}

tui.stop?.();
out.close();
console.log('test-changes-pane: ok');
