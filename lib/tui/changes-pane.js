/**
 * changes-pane: the lines of the changes pane (/split diff, Alt-1), in the
 * view picked with its hotkeys, the hotkey bar pinned below. A click on a
 * change takes the transcript to its tool call. The git pane (Alt-2) has
 * the same views and bar.
 *
 * ```js
 * changesPaneLines(60, changes, 'stat')
 * // ['changes (3), diffstat', '', 'lib/a.c  2× +12 -3 ++++++++--', ..., '1 file, +12 -3']
 * //   .foot = ['───', 'Alt-E full  Alt-O stat']
 * ```
 *
 *   number  width    cells of the pane
 *   Array   changes  [{ title, diff, at }] of usage-stats.js, oldest first
 *   string  view     an id of CHANGE_VIEWS
 *
 *   returns  the lines; .foot the rows the pane keeps at its bottom, .rows
 *            the change a click on a line means, by line number
 */
import { stripAnsi, stringWidth } from 'terminal';
import { style } from 'terminal/style';
import { ARROWS, ERROR } from '../palette.js';
import { runtime } from '../session/runtime.js';
import { changes as sessionChanges } from '../agent/state.js';
import { note } from '../look.js';

/* a new view: a row here and a body in BODIES */
export const CHANGE_VIEWS = [
  { id: 'full', key: '\x1be', name: 'Alt-E', label: 'full' },
  { id: 'stat', key: '\x1bo', name: 'Alt-O', label: 'stat' },
];

const bold = s => `\x1b[1m${s}\x1b[0m`;
const dim = s => `\x1b[2m${s}\x1b[0m`;
const head = s => `\x1b[1;38;2;45;212;191m${s}\x1b[0m`;

/* added and removed lines of one numbered diff; a line on both sides of an
 * edit is context, not a change */
export function countChange(diff) {
  const sides = { '+': [], '-': [] };

  for(const line of diff.split('\n')) {
    const m = /^\s*\d*\s+([-+])(?: (.*))?$/.exec(stripAnsi(line));
    if(m) sides[m[1]].push(m[2] ?? '');
  }

  const old = new Map();
  for(const l of sides['-']) old.set(l, (old.get(l) ?? 0) + 1);

  let kept = 0;
  for(const l of sides['+']) if(old.get(l) > 0) old.set(l, old.get(l) - 1), kept++;

  return { add: sides['+'].length - kept, del: sides['-'].length - kept };
}

/* a body pushes its lines to `out` and notes in out.rows the change of each */
function fullBody(width, changes, out) {
  for(const c of changes) {
    out.push('');
    for(const line of [`${bold(c.title)} ${dim(new Date(c.at).toTimeString().slice(0, 8))}`, ...c.diff.split('\n')]) out.rows[out.push(line) - 1] = c;
  }
}

/* one row per file, the last changed first, like git diff --stat */
function statBody(width, changes, out) {
  const files = new Map();

  for(const c of changes) {
    const path = c.title.replace(/^\S+ /, '');
    const f = files.get(path) ?? { times: 0, add: 0, del: 0, last: c };
    const n = countChange(c.diff);

    files.set(path, { last: f.last, times: f.times + 1, add: f.add + n.add, del: f.del + n.del });
  }

  const all = [...files.values()];
  const sum = key => all.reduce((s, f) => s + f[key], 0);
  const most = Math.max(1, ...all.map(f => f.add + f.del));
  const column = Math.max(...[...files.keys()].map(stringWidth));
  out.push('');

  for(const [path, f] of files) {
    const name = path + ' '.repeat(column - stringWidth(path));
    const counts = `${String(f.times).padStart(2)}× +${f.add} -${f.del}`;
    const room = Math.max(10, width - column - counts.length - 2); /* long names keep their marks */
    const scale = Math.min(1, room / most);
    const marks = (n, c) => c.repeat(n ? Math.max(1, Math.floor(n * scale)) : 0);

    out.rows[out.length] = f.last;
    out.push(`${name} ${counts} ${style(marks(f.add, '+'), { fg: ARROWS })}${style(marks(f.del, '-'), { fg: ERROR })}`);
  }

  out.push('', dim(`${files.size} file${files.size > 1 ? 's' : ''}, +${sum('add')} -${sum('del')}`));
}

const BODIES = { full: fullBody, stat: statBody };
const TITLES = { full: 'newest first', stat: 'diffstat' };

const hotkeys = view => CHANGE_VIEWS.map(v => (v.id === view ? `\x1b[1;7m ${v.name} ${v.label} \x1b[0m` : ` ${bold(v.name)} ${dim(v.label)} `)).join(' ');

export function changesPaneLines(width, changes, view = 'full') {
  const id = BODIES[view] ? view : 'full';
  const lines = changes.length ? [head(`changes (${changes.length}), ${TITLES[id]}`)] : [head('changes'), '', dim('(no file changed yet in this session)')];

  lines.rows = [];
  if(changes.length) BODIES[id](width, changes.slice().reverse(), lines);

  return Object.assign(lines, { foot: [dim('─'.repeat(width)), hotkeys(id)] });
}

/* the diffstat git prints ahead of the first diff; all of it when there is no
 * diff (not a repository) */
const statOf = git => {
  const lines = git.split('\n');
  const at = lines.findIndex(l => stripAnsi(l).startsWith('diff --git '));
  return (at < 0 ? lines : lines.slice(0, at)).join('\n').trimEnd();
};

/* the lines of the git pane: `git` is the output of git diff --stat && git diff */
export function gitPaneLines(width, git, view = 'full') {
  const id = BODIES[view] ? view : 'full';
  const body = !git ? ['', dim('(no changes)')] : (id === 'stat' ? statOf(git) : git).split('\n');
  const lines = [head(id === 'stat' ? 'git diff --stat' : 'git diff'), ...body];

  return Object.assign(lines, { foot: [dim('─'.repeat(width)), hotkeys(id)] });
}

/* the split.* key that holds the view of each pane that has views */
const VIEW_OF = { diff: 'diffView', git: 'gitView' };

/* a hotkey: the changes or git pane shows `view` from its top; in any other
 * pane nothing happens */
export function showChangeView(tui, view) {
  const { split } = runtime;
  if(!tui?.pane || !VIEW_OF[split?.mode]) return;

  split[VIEW_OF[split.mode]] = view;
  tui.paneOff = 0;
  tui.drawPane();
}

/* a click at screen row y of the changes pane: the transcript goes to the
 * tool call of the change there; false when there is none */
export function clickChange(tui, y, changes = sessionChanges) {
  const change = changesPaneLines(tui.paneWidth - 2, changes, runtime.split.diffView).rows[tui.paneLineAt(y)];
  if(!change) return false;

  if(!tui.scrollToPanel(change.panels ?? [])) console.log(note(`${change.title}: its tool call is not in the transcript shown (older history, or a sub-agent's: see the verbose view)`));
  return true;
}
