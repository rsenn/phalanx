/* test-ledger: turn rows as tasks with an outcome, the card, and /task's pieces */
import { ledgerTasks, ledgerText, spendText } from '../lib/session/ledger.js';
import { continuesTask } from '../lib/session/task.js';
import { turnCard } from '../lib/agent/turn-record.js';
import { parseRun } from '../lib/commands/task.js';
import { runCommand, shellIsShish } from '../lib/run-command.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-ledger: ${what}`);
};
const row = (over = {}) => ({ session: 's', startAt: 1e12, task: 'fix it', change: true, requests: 2, tokens: { prompt: 900, completion: 100 }, ms: 10, edits: 1, models: ['m'], stop: 'ok', ...over });
const checked = (state, over = {}) => row({ taskId: 'a', check: { state }, files: ['x.js'], ...over });
const outcome = rows => ledgerTasks(rows)[0].outcome;

check('checked', outcome([checked('passed')]) === 'checked');
check('the last row of a task counts', outcome([checked('unchecked'), checked('passed', { task: 'continue', change: false, edits: 0 })]) === 'checked');
check('not checked', outcome([checked('unchecked')]) === 'not checked');
check('unclear', outcome([checked('masked')]) === 'unclear');
check('docs only', outcome([checked('none')]) === 'docs only');
check('no change', outcome([checked('none', { edits: 0 })]) === 'no change');
check('answered', outcome([checked('none', { edits: 0, change: false })]) === 'answered');
check('an old row is not judged', outcome([row()]) === 'not recorded');
check('an old row without edits', outcome([row({ edits: 0 })]) === 'no change');
check('old continue joins', ledgerTasks([row(), row({ task: 'continue', startAt: 1e12 + 1 }), row({ task: 'new job', startAt: 1e12 + 2 })]).length === 2);
check('the harness verdict wins', outcome([checked('passed'), { type: 'gate', session: 's', taskId: 'a', exit: 3 }]) === 'check failed');
check('the user holds over the check', outcome([checked('passed'), { type: 'gate', session: 's', taskId: 'a', exit: 0 }, { type: 'outcome', session: 's', taskId: 'a', verdict: 'failed' }]) === 'marked failed');
check('the last mark holds', outcome([checked('failed'), ...['failed', 'done'].map(verdict => ({ type: 'outcome', session: 's', taskId: 'a', verdict }))]) === 'marked done');
check('signals and agents are left out', ledgerTasks([{ type: 'undo' }, row({ agent: 'a1' })]).length === 0);
check('totals', /1 tasks since .*: checked 1 \(1k tok\)/.test(ledgerText(ledgerTasks([checked('passed')]))));
check('empty', /no tasks/.test(ledgerText([])));

check('continues', ['continue', 'yes', 'no, the other one', 'still broken'].every(continuesTask));
check('new tasks', !['fix the parser', 'add a /ledger command', 'nothing works in the pane, look at it'].some(continuesTask));

const card = turnCard({ check: { state: 'passed', cmd: 'make', exit: 0 }, files: ['lib/a.js'], edits: 1, requests: 3, tokens: { prompt: 41000 }, models: ['m'] });
check(`card: ${card}`, card === '✔ checked · 1 file: a.js · make (exit 0) · 3 requests · 41k tok · m');
check('no card without code', turnCard({ check: { state: 'none' }, edits: 1, files: [] }) === '');

check('parse run', parseRun('run t.txt check="make test"').gate === 'make test' && parseRun('run t.txt').gate === '' && parseRun('runx') === null);

/* a piped check keeps its exit code where the shell can */
const piped = await runCommand('false | cat', { pipefail: true });
check('pipefail', piped.status === (shellIsShish() ? 1 : 0));

const spent = spendText(ledgerTasks([checked('passed')]), 4000);
check(`spend: ${spent}`, /checked +1k tok +25% +1 tasks, 2 requests/.test(spent) && /outside tasks +3k tok +75%/.test(spent));
check('no spend', spendText([], 0) === '');

console.log('test-ledger: ok');
