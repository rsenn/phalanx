/* test-session-browser.js: the layout and texts of the session browser (no terminal needed) */
import './own-cache.js';
import { saveSessionState, loadSessionState, listSavedSessions, deleteSession, renameSession, markRunning, runningPid, pruneSessions, sessionFile } from '../lib/session/session-cache.js';
import { writeConfigFile } from '../lib/config.js';
import { exec, kill, waitpid } from 'quickjs:os';
import { open } from 'std';
import { rowCells, paintCell, splitHeights, scrollOffset, columnWidths, rowText, detailLines, transcriptText, ageText, visibleColumns, columnCells, viewOf, nextSort, headerRow, SessionBrowser } from '../lib/tui/session-browser.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-session-browser: ${what}`);
};

/* heights: header, rule and key line take 3; the details take 12 (6 at least), the list the rest */
for(const rows of [10, 14, 24, 40, 60]) {
  const h = splitHeights(rows);
  check(`heights ${rows}`, h.list >= 3 && h.list + h.detail === Math.max(2, rows - 3) && (h.detail >= 6 || rows < 12));
}
check('24 rows', splitHeights(24).list === 9 && splitHeights(24).detail === 12);
check('a tall window gives the list the rest', splitHeights(60).list === 45 && splitHeights(60).detail === 12 && splitHeights(60, 1).list === 44);

/* scrolling keeps the cursor in the window and the window inside the list */
check('cursor below', scrollOffset(12, 0, 5, 30) === 8);
check('cursor above', scrollOffset(2, 10, 5, 30) === 2);
check('stays', scrollOffset(7, 5, 5, 30) === 5);
check('never past the end', scrollOffset(29, 0, 5, 30) === 25 && scrollOffset(0, 40, 5, 30) === 0);
check('short list', scrollOffset(3, 0, 10, 4) === 0);

check('age', ageText(5e3) === '5s' && ageText(5 * 60e3) === '5m' && ageText(3 * 3600e3) === '3h' && ageText(40 * 86400e3) === '40d');

/* columns: wide gets everything, narrow loses project then model, the row never exceeds the width */
const sessions = [
  { key: 'phalanx-1k3f9a', at: Date.now() - 3600e3, messages: 44, model: 'qwen-3.8-27b', root: '/home/u/Sources/p', title: 'Bounded task: create tests/x.js' },
  { key: 'x', at: Date.now() - 86400e3 * 3 },
];
for(const cols of [60, 80, 120, 200]) {
  const w = columnWidths(cols, sessions);
  const t = rowText(sessions[0], w, { pointer: '▶', marker: '◉', home: '/home/u' });
  check(`row fits ${cols}`, t.length <= cols - 1);
  check(`row has the key ${cols}`, t.includes('phalanx-1k3f9a'.slice(0, w.key)));
}
check('wide shows the project', rowText(sessions[0], columnWidths(200, sessions), { home: '/home/u' }).includes('~/Sources/p'));
check('narrow drops the project', columnWidths(60, sessions).project === 0);
check('pointer and marker first', rowText(sessions[1], columnWidths(80, sessions), { pointer: '▶', marker: '●' }).startsWith('▶● x') && rowText(sessions[1], columnWidths(80, sessions)).startsWith(' ○ x'));
check('missing fields', rowText(sessions[1], columnWidths(80, sessions)).includes('-'));

/* details */
const info = {
  state: { name: 'cerebras', provider: 'cerebras', model: 'qwen-3.8-27b', root: '/home/u/Sources/p', messages: 44, title: 't', settings: { mode: 'auto', stream: true, numCtx: 16384 } },
  size: 43008,
  updatedAt: Date.now() - 60e3,
  messages: [{ role: 'system', content: 's' }, { role: 'user', content: '(automatic project scan at session start)\nx' }, { role: 'user', content: 'first line\nsecond line\nthird' }, { role: 'assistant', content: 'done.\nall green' }],
};
const text = detailLines(sessions[0], info, { ownKey: 'other', live: null, home: '/home/u' }).join('\n');
check('details: project', text.includes('project   ~/Sources/p'));
check('details: model', text.includes('cerebras/qwen-3.8-27b'));
check('details: size', text.includes('session.json 42 KB'));
check('details: settings in order', text.includes('mode=auto  stream=true  numCtx=16384'));
check('details: last prompt two lines, scan skipped', text.includes('last you   first line') && text.includes('second line') && !text.includes('third') && !text.includes('automatic project scan'));
check('details: last reply', text.includes('last model done.') && text.includes('all green'));
check('details: saved', text.includes('-  saved'));
check('details: this session', detailLines(sessions[0], info, { ownKey: 'phalanx-1k3f9a' }).join('\n').includes('this session'));
check('details: running elsewhere', detailLines(sessions[0], info, { live: { pid: 7, name: 'w' } }).join('\n').includes('running in pid 7 (w)'));
check('details: no file', detailLines(sessions[1], { state: {}, messages: null, size: 0 }).length >= 3);
check('details: unreadable', detailLines(sessions[1], { state: {}, messages: null, size: 10 }).join('\n').includes('cannot be read'));
check('details: too big', detailLines(sessions[1], { state: {}, messages: null, size: 9e6, big: true }).join('\n').includes('too big'));

/* directories: shown only when the session has been elsewhere */
const moved = detailLines(sessions[0], { state: { root: '/home/u/b', startRoot: '/home/u/a', roots: [{ root: '/home/u/a' }, { root: '/home/u/b' }] }, messages: null, size: 0 }, { home: '/home/u' }).join('\n');
check('started in', moved.includes('started   ~/a'));
check('moves', moved.includes('moves     1 directory change: ~/a > ~/b'));
check('never moved: no rows', !detailLines(sessions[0], { state: { root: '/x', startRoot: '/x', roots: [{ root: '/x' }] }, messages: null, size: 0 }).join('\n').includes('moves'));

/* transcript */
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
const tr = transcriptText([
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'hi there' },
  { role: 'assistant', content: 'a **bold** reply', toolCalls: [{ id: 't1', name: 'read_file', args: { path: 'a.js' } }] },
  { role: 'tool', name: 'read_file', toolCallId: 't1', content: { ok: 1 } },
], { width: 80 });
check('transcript is coloured', tr.includes('\x1b[38;2;45;212;191m❯') && tr.includes('\x1b[1m'));
check('transcript prompt and reply', strip(tr).includes('hi there') && strip(tr).includes('a bold reply') && !strip(tr).includes('**'));
check('transcript call line', strip(tr).includes('read_file') && strip(tr).includes('path="a.js"'));
check('transcript object content as JSON', strip(tr).includes('{"ok":1}') || strip(tr).includes('1 lines'));
check('transcript has no system prompt, no frame', !strip(tr).includes('sys') && !strip(tr).includes('earlier in this session') && !strip(tr).includes('── now'));
check('transcript has no verbose panels', !strip(tr).includes('result ·'));
check('transcript empty', transcriptText([]) === '(no conversation saved)');
check('transcript system only', /nothing to show/.test(transcriptText([{ role: 'system', content: 'x' }])));

/* columns, filters and sort */
const now = Date.now();
const many = [
  { key: 'bravo', at: now - 3600e3, messages: 5, model: 'agnes', root: '/home/u/b', title: 'second' },
  { key: 'alpha', at: now - 86400e3, messages: 40, model: 'qwen', root: '/home/u/a', title: 'first thing' },
  { key: 'Charlie', at: now - 60e3, messages: 12, model: 'agnes', root: '/home/u/c', title: '' },
];
const keys = list => list.map(s => s.key).join(',');
const strip2 = s => s.replace(/\x1b\[[0-9;]*m/g, '');

check('visible columns wide', visibleColumns(columnWidths(200, many)).map(c => c.id).join() === 'key,age,msgs,model,project,title');
check('visible columns narrow', visibleColumns(columnWidths(40, many)).map(c => c.id).join() === 'key,age,msgs,title');
check('cell texts', columnCells(many[0], { now, home: '/home/u' }).project === '~/b' && columnCells(many[2], { now }).title === '' && columnCells(many[0], { now }).age === '60m');

check('no filter, no sort: as given', keys(viewOf(many)) === 'bravo,alpha,Charlie');
check('filter is a case-insensitive substring', keys(viewOf(many, { filters: new Map([['key', 'AL']]) })) === 'alpha');
check('every filter must match', keys(viewOf(many, { filters: new Map([['model', 'agnes'], ['msgs', '12']]) })) === 'Charlie');
check('filter on the shown age text', keys(viewOf(many, { filters: new Map([['age', '60m']]), now })) === 'bravo');
check('sort text ascending, case-insensitive', keys(viewOf(many, { sort: { id: 'key', dir: 1 } })) === 'alpha,bravo,Charlie');
check('sort descending', keys(viewOf(many, { sort: { id: 'key', dir: -1 } })) === 'Charlie,bravo,alpha');
check('sort numbers', keys(viewOf(many, { sort: { id: 'msgs', dir: 1 } })) === 'bravo,Charlie,alpha');
check('age ascending is the youngest first', keys(viewOf(many, { sort: { id: 'age', dir: 1 } })) === 'Charlie,bravo,alpha');
check('filter then sort, the input untouched', keys(viewOf(many, { filters: new Map([['model', 'agnes']]), sort: { id: 'key', dir: 1 } })) === 'bravo,Charlie' && keys(many) === 'bravo,alpha,Charlie');
check('sort cycle', nextSort(null, 'key').dir === 1 && nextSort({ id: 'key', dir: 1 }, 'key').dir === -1 && nextSort({ id: 'key', dir: -1 }, 'key') === null && nextSort({ id: 'key', dir: 1 }, 'age').id === 'age');

const cols = visibleColumns(columnWidths(120, many));
const head = headerRow(cols, { focus: 'age', filters: new Map([['key', 'a']]), sort: { id: 'msgs', dir: -1 } });
check('header row lines up with the rows', strip2(head).startsWith('   ◈ Key⌕a') && strip2(head).includes('Msgs▼') && strip2(head).length >= 3 + cols.reduce((n, c) => n + c.width + 1, -1));
check('header: focus inverse, filter amber', head.includes('\x1b[7m◷ Age') && head.includes('\x1b[1;33m◈ Key⌕a') && strip2(headerRow(cols, {})).includes('◈ Key') && strip2(headerRow(cols, {})).includes('❝ Title'));

/* the keys (the browser writes to a file here) */
const b = new SessionBrowser({ sessions: many, out: open('/tmp/phalanx-test-sessions.out', 'w'), readSession: () => ({}), onLoad: () => {}, home: '/home/u' });
b.open();
b.key('\x1b[B');
check('cursor on the second row', b.current.key === 'alpha');
b.key('f');
check('f focuses the first header', b.focus === 'key');
b.key('\x1b[C');
b.key('\x1b[D');
b.key('\x1b[D');
check('left stops at the first column', b.focus === 'key');
b.key('a');
b.key('l');
check('typing filters (l is text there, not "load")', b.filters.get('key') === 'al' && keys(b.shown) === 'alpha');
check('the cursor stays on the session that is still shown', b.current.key === 'alpha');
b.key('\x7f');
b.key('\x7f');
check('backspace to empty removes the filter', !b.filters.has('key') && b.shown.length === 3);
b.key('\x1b[C');
b.key('\t');
check('Tab sorts the focused column (age)', b.sort?.id === 'age' && b.sort.dir === 1 && keys(b.shown) === 'Charlie,bravo,alpha');
check('the cursor followed its session', b.current.key === 'alpha');
b.key('\t');
check('Tab again: descending', b.sort.dir === -1 && keys(b.shown) === 'alpha,bravo,Charlie');
b.key('\t');
check('Tab again: sort off, the original order', b.sort === null && keys(b.shown) === 'bravo,alpha,Charlie');
b.key('\x1b[C');
b.key('\x1b[C');
b.key('m');
check('filter on another column', b.filters.get('model') === 'm' && keys(b.shown) === '');
b.key('\x15');
check('Ctrl-U clears the filter', b.filters.size === 0 && b.shown.length === 3);
b.sort = null;
b.key('\r');
check('Enter leaves the header', b.focus === null);
b.key('/');
b.key('z');
b.key('\x1b\x1b');
check('Esc Esc unfocuses and keeps the filter (/ returns to the last column)', b.focus === null && b.filters.get('model') === 'z' && b.shown.length === 0);
check('no match: no current session', b.current === null);
check('Esc Esc in the rows clears the filters first', b.key('\x1b\x1b') === true && b.filters.size === 0 && b.shown.length === 3 && b.isOpen);
check('Esc Esc with none closes', b.key('\x1b\x1b') === false && !b.isOpen);

/* colours: cells in the text gray, the title darker, a missing value muted */
const cells = rowCells(many[1], columnWidths(200, many), { now, home: '/home/u' });
const paint = id => paintCell(cells.find(c => c.id === id));
check('cells in screen order', cells.map(c => c.id).join() === 'key,age,msgs,model,project,title');
check('the columns share one gray, the title another', paint('key').slice(0, 19) === paint('model').slice(0, 19) && paint('key').slice(0, 19) === paint('project').slice(0, 19) && paint('title').slice(0, 19) !== paint('key').slice(0, 19));
check('a missing value is muted', paintCell({ id: 'model', text: '-    ' }).slice(0, 19) !== paint('model').slice(0, 19));

/* delete, rename, mouse */
{
  const gone = [];
  let loaded = null;
  const list = [{ key: 'one', at: 3 }, { key: 'two', at: 2 }, { key: 'three', at: 1 }, { key: 'own', at: 0 }];
  const e = new SessionBrowser({ sessions: list, ownKey: 'own', live: k => (k === 'three' ? { pid: 9 } : null), out: open('/tmp/phalanx-test-sessions.out', 'w'), readSession: () => ({}), onLoad: k => (loaded = k),
    remove: k => gone.push(k), rename: (k, n) => (n === 'taken' ? { error: 'exists' } : { key: n }) });
  e.open();
  e.key('d');
  e.key('n');
  check('d then another key keeps it', !gone.length && e.shown.length === 4 && !e.ask);
  e.key('d');
  e.key('y');
  check('d y deletes and the cursor stays', gone.join() === 'one' && e.current.key === 'two');
  e.key('r');
  for(const c of ['n', 'e', 'w', 'x', '\x7f', '\r']) e.key(c);
  check('r renames', e.current.key === 'new' && e.shown.length === 3);
  e.key('r');
  for(const c of ['\x15', 'taken', '\r']) e.key(c);
  check('a refused name is said', e.current.key === 'new' && e.note.includes('exists'));
  e.key('j');
  e.key('d');
  check('a running session is not deleted', !e.ask && e.note.includes('pid 9'));
  e.mouse('\x1b[<0;10;3M');
  check('a click selects the row', e.current.key === 'new' && loaded === null);
  e.mouse('\x1b[<65;10;5M');
  check('the wheel moves', e.current.key === 'own');
  e.mouse('\x1b[<0;5;2M');
  check('a click on a header focuses it', e.focus === 'key');
  e.mouse('\x1b[<0;10;3M');
  e.mouse('\x1b[<0;10;3M');
  check('a click on the selected row loads it', loaded === 'new' && !e.isOpen);
}

/* the files: a renamed session moves, a deleted one is gone */
{
  const key = 'browser-test';
  saveSessionState(key, { title: 't' });
  check('rename refuses a bad name', /letters/.test(renameSession(key, 'a/b').error) && /letters/.test(renameSession(key, '..').error));
  const done = renameSession(key, 'renamed');
  check('rename moves it', done.key && loadSessionState(done.key).title === 't' && loadSessionState(done.key).name === 'renamed' && !listSavedSessions().some(s => s.key === key));
  /* a session another process has open is not pruned, with or without a control socket */
  const child = exec(['sleep', '5'], { block: false });
  writeConfigFile(sessionFile(done.key, 'pid'), `${child}\n`);
  check('a live pid marks it running', runningPid(done.key) === child && !pruneSessions({ days: 0, dry: true, now: Date.now() + 1e9 }).includes(done.key));
  kill(child, 9);
  waitpid(child, 0);
  check('a dead one does not', runningPid(done.key) === null);
  markRunning(done.key);
  check('this process itself is not "another"', runningPid(done.key) === null);
  deleteSession(done.key);
  check('delete removes it', !listSavedSessions().some(s => s.key === done.key));
}

console.log('test-session-browser: ok');

/* the Pid column: shown when a session runs, own pid in the details */
{
  const ps = [{ key: 'a', at: 0, pid: 4242 }, { key: 'b', at: 0 }];
  const pw = columnWidths(120, ps);
  check('pid column when a session runs', pw.pid > 0 && visibleColumns(pw).map(c => c.id).join().startsWith('key,pid,age'));
  check('pid cell, - when saved only', rowCells(ps[0], pw).find(c => c.id == 'pid').text.trim() === '4242' && rowCells(ps[1], pw).find(c => c.id == 'pid').text.trim() === '-');
  check('no pid column without pids', columnWidths(120, [{ key: 'x', at: 0 }]).pid === 0);
  check('own pid in the details', detailLines(ps[0], null, { ownKey: 'a' })[0].includes('this session (pid 4242)'));
}
