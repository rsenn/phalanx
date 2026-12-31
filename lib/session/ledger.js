/**
 * ledger: the turn rows (turns.jsonl) as tasks and what became of them
 * (doc/17_ARCHITECTURE.md "Checked or not, tasks, /ledger").
 *
 * ```js
 * const tasks = ledgerTasks(readTurns({ sinceMs }));
 * tasks[0]   // { session, at, prompt, turns, requests, tokens, files, outcome, model, ms }
 * console.log(ledgerText(tasks, { rows: 20 }));
 * ```
 *
 * `outcome` is the user's `/done` or `/failed` (`marked done`), else the verdict
 * of `/task run`'s check where there was one, else:
 *
 *   checked       a test or build passed after the last code edit
 *   check failed  the last check after it failed
 *   unclear       the check's exit status was hidden by a pipe or `;`
 *   not checked   code changed, no check ran since
 *   docs only     files changed, none of them code
 *   no change     a change was asked for, nothing changed
 *   answered      nothing to change
 *   not recorded  rows from before the check state was written
 */
import { continuesTask } from './task.js';

const STATE = { passed: 'checked', failed: 'check failed', masked: 'unclear', unchecked: 'not checked' };
export const OUTCOMES = ['checked', 'check failed', 'unclear', 'not checked', 'docs only', 'no change', 'answered', 'not recorded', 'marked done', 'marked failed'];

function outcomeOf(rows) {
  const state = rows.findLast(r => r.check)?.check.state;
  const edited = rows.some(r => r.edits > 0 || r.shellEdits > 0);

  if(state && state !== 'none') return STATE[state];
  if(!rows.some(r => r.check)) return edited ? 'not recorded' : rows[0].change ? 'no change' : 'answered';
  return edited ? 'docs only' : rows.some(r => r.change) ? 'no change' : 'answered';
}

/** the tasks of `rows` (oldest first); user signals, sub-agent and for_each item rows are left out */
export function ledgerTasks(rows) {
  const tasks = new Map();
  const last = new Map();

  /* the verdicts of /task run, the last one of a task holds */
  const verdicts = new Map(rows.filter(r => r.type === 'gate').map(r => [`${r.session}/${r.taskId}`, r.exit === 0 ? 'checked' : 'check failed']));
  /* what the user said with /done or /failed holds over both */
  const marked = new Map(rows.filter(r => r.type === 'outcome').map(r => [`${r.session}/${r.taskId}`, `marked ${r.verdict}`]));

  for(const r of rows) {
    /* a for_each item's requests are in its parent's row already */
    if(r.type || r.agent || r.item) continue;

    /* rows without an id: a `continue` belongs to the task before it */
    const key = r.taskId ? `${r.session}/${r.taskId}` : (continuesTask(r.task) && last.get(r.session)) || `${r.session}/@${r.startAt}`;

    last.set(r.session, key);
    if(!tasks.has(key)) tasks.set(key, []);
    tasks.get(key).push(r);
  }

  return [...tasks].map(([key, list]) => {
    const sum = f => list.reduce((n, r) => n + (f(r) ?? 0), 0);
    const [first] = list;

    return {
      session: first.session,
      at: first.startAt,
      prompt: String(first.task ?? '').replace(/\s+/g, ' ').trim(),
      turns: list.length,
      requests: sum(r => r.requests),
      tokens: sum(r => (r.tokens?.prompt ?? 0) + (r.tokens?.completion ?? 0)),
      ms: sum(r => r.ms),
      files: list.findLast(r => r.files)?.files ?? [],
      aborted: list.some(r => r.stop === 'interrupted'),
      outcome: marked.get(key) ?? verdicts.get(key) ?? outcomeOf(list),
      model: list.at(-1).models?.at(-1) ?? list.at(-1).requested ?? '?',
    };
  });
}

const short = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const day = at => {
  const d = new Date(at);
  const two = n => String(n).padStart(2, '0');

  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)));

  return [head, ...rows].map(r => r.map((c, i) => (i < 4 ? c.padEnd(w[i]) : c.padStart(w[i]))).join('  ').trimEnd()).join('\n');
};

/** the report as text: totals by outcome, then the last `rows` tasks */
export function ledgerText(tasks, { rows = 20 } = {}) {
  if(!tasks.length) return '(no tasks in this window: turns.jsonl fills as phalanx is used)';

  const totals = OUTCOMES.map(o => [o, tasks.filter(t => t.outcome === o)])
    .filter(([, list]) => list.length)
    .map(([o, list]) => `${o} ${list.length} (${short(list.reduce((n, t) => n + t.tokens, 0))} tok)`);
  const recent = tasks.slice(-rows).map(t => [day(t.at), String(t.session).slice(0, 14), t.prompt.slice(0, 30), `${t.outcome}${t.aborted ? ' ·aborted' : ''}`, String(t.turns), String(t.requests), short(t.tokens), t.model.slice(-20)]);

  return [`${tasks.length} tasks since ${day(tasks[0].at)}: ${totals.join(', ')}`, '', table(['when', 'session', 'task', 'outcome', 'turns', 'req', 'tok', 'model'], recent)].join('\n');
}

/* what the tokens of a window went to, by the outcome of the tasks.
 *
 *   object[]  tasks  ledgerTasks() of the window
 *   number    total  all tokens used in the window (usage.jsonl)
 *
 *   returns  one line per outcome, what no task accounts for last; '' for none
 */
export function spendText(tasks, total) {
  if(!total && !tasks.length) return '';

  const rows = OUTCOMES.map(o => [o, tasks.filter(t => t.outcome === o)])
    .filter(([, list]) => list.length)
    .map(([o, list]) => [o, list.length, list.reduce((n, t) => n + t.requests, 0), list.reduce((n, t) => n + t.tokens, 0)]);
  const counted = rows.reduce((n, r) => n + r[3], 0);
  const all = Math.max(total, counted);
  const share = n => (all ? `${Math.round((100 * n) / all)}%` : '-');
  const lines = rows.map(([o, tasks, req, tok]) => `  ${o.padEnd(14)} ${short(tok).padStart(6)} tok ${share(tok).padStart(4)}  ${tasks} tasks, ${req} requests`);

  if(all > counted) lines.push(`  ${'outside tasks'.padEnd(14)} ${short(all - counted).padStart(6)} tok ${share(all - counted).padStart(4)}  sub-agents, briefs, side calls`);

  return [`today by outcome (${short(all)} tok, all sessions):`, ...lines].join('\n');
}
