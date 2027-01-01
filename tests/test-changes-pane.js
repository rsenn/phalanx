/* test-changes-pane.js: the views of the changes pane, their hotkey bar and that the pane keeps it at the bottom */
import { changesPaneLines, gitPaneLines, changeLog, countChange, showChangeView, clickChange, CHANGE_VIEWS } from '../lib/tui/changes-pane.js';
import { numberedDiff } from '../lib/look.js';
import { runtime } from '../lib/session/runtime.js';
import { MUTED, REPLY } from '../lib/palette.js';
import { style } from 'terminal/style';
import { Tui } from '../lib/tui/tui.js';
import { stripAnsi } from 'terminal';
import * as std from 'std';
import * as os from 'os';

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

const long = `lib/${'deep/'.repeat(20)}message.js`;
check('stat: a long path is whole', text(changesPaneLines(60, [edit(long, '', 'x', 1)], 'stat')).some(l => l.startsWith(`${long} `) && l.includes('+1')));

const foot = text(changesPaneLines(60, [], 'stat', ['x']).foot);
check('the bar names every hotkey', CHANGE_VIEWS.every(v => foot[1].includes(`${v.name} ${v.id === 'log' ? 'ChangeLog' : v.label}`)));

const gitText = ' a.c | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)\n\x1b[1mdiff --git a/a.c b/a.c\x1b[m\n-old\n+new';
check('git full: the whole output', text(gitPaneLines(60, gitText)).join('\n') === `git diff\n${stripAnsi(gitText)}`);
check('git stat: up to the first diff', text(gitPaneLines(60, gitText, 'stat')).join('\n') === 'git diff --stat\n a.c | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)');
check('git stat: no diff to cut', text(gitPaneLines(60, '(not a git repository: /x)', 'stat'))[1] === '(not a git repository: /x)');
check('git: no changes, the bar stays', text(gitPaneLines(60, '')).includes('(no changes)') && gitPaneLines(60, '').foot.length === 2);

check('git log: its own text', text(gitPaneLines(60, gitText, 'log', 'commit abc\n  first')).join('\n') === 'git log\ncommit abc\n  first');
check('git log: none yet', text(gitPaneLines(60, gitText, 'log', '')).includes('(no commits)'));

/* the ChangeLog view is offered only where the project has one */
const root = `/tmp/phalanx-test-changes-pane-${Date.now()}`;
os.mkdir(root);
check('no ChangeLog: none', changeLog(root) === null);
check('no ChangeLog: not in the bar', !stripAnsi(changesPaneLines(60, changes, 'log', null).foot[1]).includes('Alt-G'));
check('no ChangeLog: the diffs', stripAnsi(changesPaneLines(60, changes, 'log', null)[0]) === 'changes (3), newest first');
const file = std.open(`${root}/ChangeLog`, 'w');
file.puts('2027-01-01  A  <a@b>\n\n\t* a.c: x.\n');
file.close();
const logged = changesPaneLines(60, changes, 'log', changeLog(root));
check('ChangeLog: its lines', text(logged).join('\n') === 'ChangeLog\n\n2027-01-01  A  <a@b>\n\n  * a.c: x.');
check('ChangeLog: named in the bar', stripAnsi(logged.foot[1]).includes('Alt-G ChangeLog'));

/* uncommitted lines are light grey, committed ones dark grey */
const git = args => os.exec(['git', '-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
const write = body => {
  const f = std.open(`${root}/ChangeLog`, 'w');
  f.puts(body);
  f.close();
};
const colors = () => changeLog(root).filter(l => l !== '').map(l => l.match(/38;2;[\d;]+m/)?.[0] ?? '');
const [light, dark] = [REPLY, MUTED].map(c => style('x', { fg: c }).match(/38;2;[\d;]+m/)[0]);

git(['init', '-q']);
git(['add', 'ChangeLog']);
git(['commit', '-qm', 'one']);
check('committed: all dark', colors().every(c => c === dark));
write('2027-01-02  A  <a@b>\n\n\t* b.c: y.\n\n2027-01-01  A  <a@b>\n\n\t* a.c: x.\n');
const mixed = colors();
check(`added lines light, the rest dark: ${mixed}`, mixed.slice(0, 2).every(c => c === light) && mixed.slice(2).every(c => c === dark));
git(['commit', '-qam', 'two']);
check('after the commit: dark again', colors().every(c => c === dark));
os.exec(['rm', '-rf', root]);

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

  /* a click on a change: the transcript goes to the panel of its tool call */
  const id = tui.panelOf(() => tui.write('CALL of a.c\n'));
  for(let i = 0; i < 100; i++) tui.write(`later ${i}\n`);
  const linked = [{ ...changes[0], panels: [id] }];
  const draw = () => tui.setPane(w => changesPaneLines(w, linked, runtime.split.diffView), 'diff');
  runtime.split.diffView = 'full';
  draw();
  check('the pinned bar is no line of the pane', tui.paneLineAt(height) === -1 && tui.paneLineAt(1) === 0);
  check('a click on the heading does nothing', !clickChange(tui, 1, linked));
  check('a click on a change is taken', clickChange(tui, 3, linked));
  const state = tui.transcriptState();
  const top = state.hist.length + 1 - state.scrollOff - (state.top - 1);
  check('the call shows near the top', state.hist.slice(top, top + 3).some(l => l.includes('CALL of a.c')));
  check('a change without a panel says so', !tui.scrollToPanel([]));
}

runtime.split.mode = 'git';
if(tui.pane) {
  showChangeView(tui, 'stat');
  check('the hotkey switches the git view, not the changes view', runtime.split.gitView === 'stat' && runtime.split.diffView === 'full');
}

tui.stop?.();
out.close();
console.log('test-changes-pane: ok');
