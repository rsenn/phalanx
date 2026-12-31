/* test-turn-guards.js: overnight turn guards for task-file turns */
import { unfinishedJob, createReadStreak, createCoverage, isTaskFile, taskFileBudget, taskFileOf, taskFileSpent } from '../lib/agent/loop-control.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-turn-guards: ${what}`);
};

/* (a) unfinishedJob matches .txt now, .tmp unchanged, a question reply returns '' */
check('txt task file matched', unfinishedJob('read @task-7-g4.txt', 'I will now implement g4 and check the tests', () => false) === 'task-7-g4.txt');
check('tmp task file still matched', unfinishedJob('read @task-7-g4.tmp', 'I will now implement g4 and check the tests', () => false) === 'task-7-g4.tmp');
check('a question reply is not a task', unfinishedJob('read @task-7-g4.txt', 'Should I implement g5 next?', () => false) === '');
check('done marker suppresses it', unfinishedJob('read @task-7-g4.txt', 'I will now implement g4 and check the tests', () => true) === '');
check('short text counts as a task', unfinishedJob('read @task-7-g4.txt', 'G4', () => false) === 'task-7-g4.txt');
check('@ names a task file', taskFileOf('do @jobs/x.txt now') === 'jobs/x.txt');
check('a task- name is one', taskFileOf('read task-28-doc.txt') === 'task-28-doc.txt');
check('a list the job reads is data', taskFileOf('please discover all projects in @rust-projects.txt and summarize each') === '');
check('processing a list leaves it data', taskFileOf('process @names.txt') === '');
check('a file alone is the job', taskFileOf('@notes.txt') === 'notes.txt');
check('execute names the job', taskFileOf('execute the task in @jobs/x.tmp') === 'jobs/x.tmp');
check('an improve file is one', taskFileOf('look at @improve-3-x.tmp') === 'improve-3-x.tmp');
check('a mentioned .txt is data', taskFileOf('.notes/missing-from-lists.txt has the 67 names') === '' && !isTaskFile('wc -l subtask-list.txt'));
check('no task file returns empty', unfinishedJob('read src/main.js', 'I will now implement g4 and check the tests', () => false) === '');

/* (a) isTaskFile helper */
check('isTaskFile txt', isTaskFile('read @task-7-g4.txt'));
check('isTaskFile tmp', isTaskFile('read @task-7-g4.tmp'));
check('isTaskFile rejects plain file', !isTaskFile('read src/main.js'));

/* (b) eager read withdrawal on the first hinted streak for task-file turns */
const readOnly = [{ name: 'read_file', args: { path: 'lib/x.js', start: 1, end: 5 } }];
function withdrawnAfter(n, opts) {
  const s = createReadStreak({ limit: 2, withdrawReads: true, hold: true, change: true, ...opts });
  for(let i = 0; i < n; i++) s.round(readOnly, { change: true, hold: true });
  return s.withdrawn();
}
check('taskFile:true withdraws on the first hinted streak', withdrawnAfter(2, { taskFile: true }) === true);
check('taskFile:true not yet on the pre-hint round', withdrawnAfter(1, { taskFile: true }) === false);
check('taskFile:false still waits for the second', withdrawnAfter(2, { taskFile: false }) === false);
check('taskFile:false withdraws on the second hinted streak', withdrawnAfter(4, { taskFile: false }) === true);

/* (c) coverage.covers(): a read inside an earlier one counts as a repeat */
{
  const cov = createCoverage();
  const forty = Array.from({ length: 40 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');
  cov.add({ path: 'lib/x.js', start: 1, end: 40 }, `(lines 1-40 of 400)\n${forty}`);
  check('covers when inside an earlier read', cov.covers({ path: 'lib/x.js', start: 10, end: 20 }));
  check('covers not before the read', !cov.covers({ path: 'lib/y.js', start: 1, end: 5 }));
}

/* (d) task-file token budget: min(opts.tokenBudget, 200000) when taskFile and budget 0/large */
check('taskFile with tokenBudget 0 caps at 200000', taskFileBudget('task-7-g4.txt', { tokenBudget: 0 }) === 200000);
check('taskFile with large budget caps at 200000', taskFileBudget('task-7-g4.txt', { tokenBudget: 500000 }) === 200000);
check('taskFile with small budget keeps it', taskFileBudget('task-7-g4.txt', { tokenBudget: 50000 }) === 50000);
check('taskFile exactly at cap keeps it', taskFileBudget('task-7-g4.txt', { tokenBudget: 200000 }) === 200000);
check('non-task keeps its budget', taskFileBudget('', { tokenBudget: 0 }) === 0);
check('non-task with budget keeps it', taskFileBudget('', { tokenBudget: 120000 }) === 120000);
check('tokens spent before the task file do not count', taskFileSpent('task-a.txt', 689000) === 0);
check('tokens since the task file count, over several turns', taskFileSpent('task-a.txt', 700000) === 11000);
check('each task file counts for itself', taskFileSpent('task-b.txt', 700000) === 0);
check('statistics that start again restart the count', taskFileSpent('task-a.txt', 500) === 0);

/* (e) no-write + .done warning: both conditions must hold */
const g4warning = (taskFile, writeCount, writesAtStart, doneExists) =>
  !!taskFile && writeCount === writesAtStart && doneExists;
check('warning only when no write and .done present', g4warning('task-7-g4.txt', 0, 0, true) === true);
check('not when a write happened', g4warning('task-7-g4.txt', 1, 0, true) === false);
check('not when .done absent', g4warning('task-7-g4.txt', 0, 0, false) === false);
check('not for a non-task turn', g4warning('', 0, 0, true) === false);

console.log('test-turn-guards: ok');
