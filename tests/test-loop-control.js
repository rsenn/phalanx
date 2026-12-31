/* test-loop-control.js: when the nudge fires and when the tool loop stops for lack of news */
import { finishedTask, claimsDone, FEW_TURNS, READ_ONLY, CONCLUDED, WITHDRAWN_NOTE, scratchFiles, COMPACT_HINT_TOKENS, CONTINUE_ROUNDS, callSig, continueStatus, createCoverage, createProgress, createReadStreak, createStopGate, hadToolError, isBareContinue, isQuestion, itemMissed, shouldNudge, shouldRetryItem, stopGateText, stopLine, wantsChange } from '../lib/agent/loop-control.js';
import { createInterrupt } from '../lib/tui/press-counter.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); }
};

for(const q of ['how do I update the config?', 'Why does fix() return null?', 'what does rename do', 'is it safe to delete the cache?', 'should I add a test?'])
  check(`question: ${q}`, isQuestion(q) && !wantsChange(q));

for(const o of ['add a test for foo()', 'can you add a test?', 'could you fix the build?', 'please update the docs', 'Why does X fail? Fix it.', 'refactor repl.js\nhow it is split is up to you'])
  check(`order: ${o}`, !isQuestion(o) && wantsChange(o));

check('report only is no change', !wantsChange('fix nothing, just investigate the crash'));
check('empty is no question', !isQuestion(''));

const base = { request: 'add a test', reply: 'Here is the file:\n```js\nx\n```', nudges: 0, max: 2, wrote: false, final: false, mode: 'default' };
check('nudge: order, prose, nothing written', shouldNudge(base));
check('no nudge for a question', !shouldNudge({ ...base, request: 'how do I add a test?' }));
check('no nudge after a clarifying question', !shouldNudge({ ...base, reply: 'Which file do you mean?' }));
check('no nudge after a write, in plan mode, on the final round, past the limit', !shouldNudge({ ...base, wrote: true }) && !shouldNudge({ ...base, mode: 'plan' }) && !shouldNudge({ ...base, final: true }) && !shouldNudge({ ...base, nudges: 2 }));

const job = 'read instructions from TASK.txt';
check('a claim of done work', claimsDone(job, 'I have completed all instructions.') && claimsDone(job, 'All tasks have been completed.') && claimsDone(job, "I've added the flag."));
check('no claim: report, question, concluded, plain answer', !claimsDone(job, 'I have completed the analysis.') && !claimsDone('did you finish?', 'I have finished.') && !claimsDone(job, 'I added nothing, the fix is already in place.') && !claimsDone(job, 'The file defines three functions.') && !claimsDone(job, 'I have not changed anything.'));

const read = n => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n');
let p = createProgress({ limit: 3 });
p.result(read(10));
check('first read is news', !p.endRound() && p.staleRounds === 0);
p.result(read(10));
check('the same lines again are stale', p.endRound() && p.staleRounds === 1 && !p.stalled());
p.result(`${read(9)}\nline new`);
check('9 of 10 known: under 20% new, stale', p.endRound() && p.staleRounds === 2);
p.result(`${read(5)}\n${Array.from({ length: 5 }, (_, i) => `fresh ${i}`).join('\n')}`);
check('50% new resets the count', !p.endRound() && p.staleRounds === 0);

p = createProgress({ limit: 2 });
p.result('x');
p.endRound();
p.result('(cached result from earlier read_file call): x', { repeat: true });
p.result('y', { repeat: true });
check('a repeat is no news even with unseen text', p.endRound() && p.staleRounds === 1);
p.result('z', { write: true });
check('a write is progress and resets', !p.endRound() && p.staleRounds === 0);

p = createProgress({ limit: 2 });
p.result('');
check('the first empty result is news', !p.endRound());
p.result('');
p.endRound();
p.result('');
p.endRound();
check('stalled after limit stale rounds in a row', p.stalled());
check('limit 0 never stops', (() => { const q = createProgress({ limit: 0 }); for(let i = 0; i < 10; i++) { q.result('a'); q.endRound(); } return !q.stalled(); })());

const item = tool => [{ role: 'system', content: 's' }, { role: 'user', content: 'Add a comment to foo.\n\nItem: foo' }, ...(tool ? [{ role: 'tool', content: tool }] : [])];
check('an error result is a tool error', hadToolError(item('error: no such file')) && !hadToolError(item('(declined by the user - nothing was changed)')) && !hadToolError(item('ok')) && !hadToolError(item()));
const run = (...tools) => [{ role: 'system', content: 's' }, { role: 'user', content: 'Add a comment to foo.\n\nItem: foo' }, ...tools.map(([name, content]) => ({ role: 'tool', name, content }))];
check('a miss: a grep without matches and nothing written', itemMissed({ wrote: false, messages: run(['grep', '(no matches)'], ['list_directory', 'a.js\nb.js']) }));
check('a miss: read_file not found', itemMissed({ wrote: false, messages: run(['read_file', '(not found: /x/input.js - check the path)']) }));
check('no miss after a write', !itemMissed({ wrote: true, messages: run(['grep', '(no matches)']) }));
check('no miss when a file was read', !itemMissed({ wrote: false, messages: run(['grep', '(no matches)'], ['read_file', 'export const a = 1;']) }));
check('no miss without any not-found result', !itemMissed({ wrote: false, messages: run(['read_file', 'x']) }) && !itemMissed({ wrote: false, messages: run() }));
check('retry after a tool error with nothing written', shouldRetryItem({ stopped: false, wrote: false, messages: item('error: old_string not found') }));
check('no retry without an error', !shouldRetryItem({ stopped: false, wrote: false, messages: item('ok') }));
check('no retry after a write or a stop', !shouldRetryItem({ stopped: false, wrote: true, messages: item('error: x') }) && !shouldRetryItem({ stopped: true, wrote: false, messages: item('error: x') }));

const stop = o => stopLine({ round: 3, maxRounds: 40, repeatRounds: 0, maxRepeat: 2, staleRounds: 0, stalled: false, ...o });
check('no stop line while the loop runs', stop({}) === '');
check('round limit, with the hint to raise it', stop({ round: 39, withdraw: true }) === 'stopped: round limit (40) reached - tools withdrawn, the model answers from what it has; say "continue" to go on, or raise the limit (/limits shows and sets it)' && stop({ round: 39, grace: 3 }) === 'stopped: round limit (40) reached - tools stay offered, at most 3 more rounds to wrap up; say "continue" to go on, or raise the limit (/limits shows and sets it)');
check('repeats', stop({ repeatRounds: 2 }).startsWith('stopped: the same calls repeated for 2 rounds') && !stop({ repeatRounds: 2 }).includes('/limits'));
check('stale', stop({ stalled: true, staleRounds: 4 }).startsWith('stopped: no new information for 4 rounds') && !stop({ stalled: true, staleRounds: 4 }).includes('/limits'));
check('repeats win over stale and round limit', stop({ round: 39, repeatRounds: 2, stalled: true, staleRounds: 4 }).includes('repeated'));
check('a grace round does not report the round limit', stop({ round: 39, repeatRounds: 2, final: false }) === 'stopped: the same calls repeated for 2 rounds - tools stay offered, at most 3 more rounds to wrap up; say "continue" to go on' && stop({ round: 39, stalled: true, staleRounds: 4, final: false }).includes('no new information') && stop({ round: 39, final: false }) === '' && stop({ round: 39, final: true }) === 'stopped: round limit (40) reached - tools stay offered, at most 3 more rounds to wrap up; say "continue" to go on, or raise the limit (/limits shows and sets it)');

const file = n => Array.from({ length: n }, (_, i) => `l${i + 1}`).join('\n');
let c = createCoverage();
c.add({ path: 'a.c' }, file(100));
check('a range inside a whole read is covered', c.covers({ path: 'a.c', start: 40, end: 80 }) && c.covers({ path: './a.c', start: 1, end: 100 }) && c.covers({ path: 'a.c', start: 90 }) && c.covers({ path: 'a.c', end: 5 }));
check('a range past the end is clamped to the file', c.covers({ path: 'a.c', start: 90, end: 500 }));
check('a whole read is never a fuzzy repeat, another path is not covered', !c.covers({ path: 'a.c' }) && !c.covers({ path: 'b.c', start: 1, end: 5 }));
c = createCoverage();
c.add({ path: 'a.c', start: 10, end: 50 }, `(lines 10-50 of 200)\n${file(41)}`);
check('inside a range', c.covers({ path: 'a.c', start: 20, end: 30 }));
check('a partial overlap and a read to the end are not covered', !c.covers({ path: 'a.c', start: 40, end: 90 }) && !c.covers({ path: 'a.c', start: 20 }) && !c.covers({ path: 'a.c', start: 5, end: 20 }));
c = createCoverage();
c.add({ path: 'a.c' }, `${file(50)}\n... (truncated at 20000 bytes of 90000 - read the rest with start/end line numbers)`);
check('a truncated read covers its kept lines only', c.covers({ path: 'a.c', start: 5, end: 40 }) && !c.covers({ path: 'a.c', start: 5 }) && !c.covers({ path: 'a.c', start: 5, end: 80 }));
c = createCoverage();
c.add({ path: 'a.c' }, '(not found: a.c - check the path with list_directory)');
c.add({ path: 'b.c' }, 'error: x');
check('no file text, no coverage', !c.covers({ path: 'a.c', start: 1, end: 2 }) && !c.covers({ path: 'b.c', start: 1, end: 2 }));
c = createCoverage();
c.add({ path: 'a.c' }, file(10));
c.clear();
check('a write forgets the reads', !c.covers({ path: 'a.c', start: 1, end: 2 }));

/* the stop gate: 3 failures of the same tool in a row */
let g = createStopGate();
check('1st failure', g.result('edit_file', 'error: old_string not found') === null);
check('2nd failure', g.result('edit_file', 'error: old_string not found') === null);
check('3rd failure trips it, naming the tool', g.result('edit_file', 'error: old_string not found') === 'edit_file');

g = createStopGate();
g.result('edit_file', 'error: a');
g.result('edit_file', 'error: b');
check('a success starts the count again', g.result('edit_file', 'edited a.txt: 1 line(s) replaced by 1') === null && g.result('edit_file', 'error: c') === null);

g = createStopGate();
g.result('edit_file', 'error: a');
g.result('read_file', 'error: b');
check('another tool failing starts the count again', g.result('edit_file', 'error: c') === null && g.result('edit_file', 'error: d') === null);

g = createStopGate();
g.result('write_file', 'error: File a.txt already exists.');
g.result('write_file', '(declined by user - not executed)');
check('a declined call is no failure', g.result('write_file', 'error: x') === null);

g = createStopGate(3);
for(const i of [1, 2]) g.result('run_command', 'error: Do not run interactive commands.');
check('Error: with a capital E counts too', g.result('run_command', 'Error: Do not run interactive commands.') === 'run_command');

check('the gate message', stopGateText('write_file').startsWith('STOP GATE TRIGGERED: You have failed write_file 3 times in a row. The turn has been halted to save tokens. Review the last error') && /re-read the target file/.test(stopGateText('write_file')) && /ask the user for help\.$/.test(stopGateText('write_file')));

/* isFailure: pre-write rejections and repeated-call skips are NOT failures */
const ifail = (name, out) => {
  const g = createStopGate(2);
  g.result(name, out);
  return g.result(name, out); // second call, to see if first tripped
};
const done = p => p === 'task-1.txt.done';
check('finished task file', finishedTask('execute @task-1.txt', done) === 'task-1.txt');
check('a new file of the same name runs', finishedTask('execute @task-1.txt', () => true) === '');
check('never run file', finishedTask('execute @task-1.txt', () => false) === '');
check('isFailure: pre-write edit rejection (for_each nudge) is NOT a failure', !ifail('edit_file', 'error: this request repeats over many things - list every item and call for_each once'));
check('isFailure: pre-write edit rejection (insert too long) is NOT a failure', !ifail('insert_above', 'error: the text is 50 lines, more than 40 - insert only what the task asks for'));
check('isFailure: pre-write edit rejection (comment only) is NOT a failure', !ifail('insert_above', 'error: this task only adds comments, but the text has a line that is not a comment'));
check('isFailure: read limit reached is NOT a failure', !ifail('read_file', 'error: read limit reached'));
check('isFailure: just edited this file is NOT a failure', !ifail('edit_file', 'error: you just edited this file'));
check('isFailure: cached result (success) is NOT a failure', !ifail('grep', '(cached result from earlier grep call): pattern found'));
check('isFailure: cached result (error) IS a failure', ifail('edit_file', '(cached result from earlier edit_file call): error: old_string not found') === 'edit_file');
check('isFailure: cached result (exit 127) IS a failure', ifail('run_command', '(cached result from earlier run_command call): (exit 127, timed out)') === 'run_command');
check('isFailure: cached result (timed out) IS a failure', ifail('run_command', '(cached result from earlier run_command call): (exit 0, timed out)') === 'run_command');
check('isFailure: cached result (exit 126) IS a failure', ifail('run_command', '(cached result from earlier run_command call): (exit 126)') === 'run_command');
check('isFailure: cached result (exit 1/grep no match) is NOT a failure', !ifail('run_command', '(cached result from earlier run_command call): (exit 1)'));
check('isFailure: repeated call skip is NOT a failure', !ifail('edit_file', 'error: you already made this exact edit_file call (2x) - repeating it will not change the result'));
check('isFailure: actual error IS a failure', ifail('edit_file', 'error: old_string not found') === 'edit_file');
check('isFailure: actual error (capital E) IS a failure', ifail('run_command', 'Error: command failed') === 'run_command');
check('isFailure: shell not found (127) IS a failure', ifail('run_command', '(exit 127, timed out)') === 'run_command');
check('isFailure: shell timed out IS a failure', ifail('run_command', '(exit 0, timed out)') === 'run_command');
check('isFailure: grep exit 1 (no match) is NOT a failure', !ifail('run_command', '(exit 1)'));

/* Ctrl-C while a request runs: 1st aborts, 2nd within 2 s stops everything */
const c2 = createInterrupt(2000);
check('1st Ctrl-C aborts', c2.press(1000) === 'abort');
check('2nd within 2 s stops everything', c2.press(2500) === 'stop');
check('the count starts again after a stop', c2.press(2600) === 'abort');
check('a 2nd press after 2 s is a first press', c2.press(5000) === 'abort');
c2.reset();
check('reset', c2.press(5100) === 'abort');

console.log('test-loop-control: ok');

{
  /* a verb inside a description is not an order (the screenshot request that nudged a read-only analysis) */
  const ok = (what, v) => { if(!v) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); } };
  ok('"which implement it" is a description', !wantsChange('collect the concept ideas in all projects and note the source files which implement it'));
  ok('a list item that starts with a verb is an order', wantsChange('Task: tidy up.\n1. Add a header to lib/x.js'));
  ok('"can you add", "please fix", "to add" are orders', wantsChange('can you add a header') && wantsChange('please fix the crash') && wantsChange('I need you to add a test'));
  ok('the Task overview prompt is no change', !wantsChange('Task: I need an overview of the physical modelling techniques.\n1. First, use run_command to find the first 20 markdown files\n2. Once you have the list, use spawn_agent with kind=docs.\n3. Summarize your findings in 3 bullet points.'));
  ok('sentence start and after "then"', wantsChange('rename foo to bar') && wantsChange('look at it, then fix it'));
}

{
  const ok = (what, v) => { if(!v) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); } };
  const rd = path => ({ name: 'read_file', args: { path } });
  let st = createReadStreak();
  ok('2 read rounds: no hint', st.round([rd('a')]) === null && st.round([{ name: 'grep', args: {} }]) === null);
  const h = st.round([rd('b'), rd('a')], { change: true });
  ok('3rd read round: hint with the file count', /read 2 files in 3 rounds.*write your plan or make the change now/.test(h));
  ok('the count starts again after a hint', st.round([rd('c')]) === null);
  st = createReadStreak();
  st.round([rd('a')]); st.round([rd('b')]);
  ok('a write resets', st.round([{ name: 'edit_file', args: {} }]) === null && st.round([rd('c')]) === null && st.round([rd('d')]) === null);
  ok('analysis: answer or make the change', /answer from what you have, or make the needed edit\/run the check now/.test(st.round([rd('e')])));
  st = createReadStreak();
  st.round([rd('a')]); st.round([rd('b')]);
  ok('analysis without spawn_agent', !/spawn_agent/.test(st.round([rd('c')])));
  ok('a round without calls resets', createReadStreak({ limit: 1 }).round([]) === null);
}

{
  const { nearEntries, looksLikeTranscript } = await import('../lib/agent/tool-requests.js');
  const { backoffSecs } = await import('../lib/tui/transcript-text.js');
  const ok = (what, v) => { if(!v) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); } };
  ok('near: case', nearEntries('readme.md', ['README.md', 'src']).join() === 'README.md');
  ok('near: stem', nearEntries('DSP', ['DSP.txt', 'x.c']).join() === 'DSP.txt');
  ok('near: none', nearEntries('readme.list', ['src', 'lib']).length === 0);
  ok('near: at most 3', nearEntries('notes', ['notes.md', 'notes.txt', 'Notes.org', 'notes.old']).length === 3);
  ok('transcript: two prompt lines', looksLikeTranscript('▐▛███▜▌ Claude\n❯ fix it\nok\n❯ more'));
  ok('transcript: one mark is code', !looksLikeTranscript('a\n❯ only once\nb'));
  ok('backoff: stated time + 5 s', backoffSecs([['kilo/x', 'Rate limit. Soonest cooldown reset ~48s.']], 30) === 53);
  ok('backoff: the earliest of several', backoffSecs([['a', 'Soonest cooldown reset ~1m.'], ['b', 'Soonest cooldown reset ~20s.']], 30) === 25);
  ok('backoff: 2 minutes or more keeps the ladder', backoffSecs([['a', 'Soonest cooldown reset ~3m.']], 45) === 45);
  ok('backoff: no time keeps the ladder', backoffSecs([['a', 'refused']], 60) === 60 && backoffSecs([], 30) === 30);
}

{
  const ok = (what, v) => { if(!v) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); } };
  ok('bare continue forms', ['continue', 'Continue.', 'go on!', ' carry on ', 'keep going', 'proceed'].every(isBareContinue));
}

{
  const ok = (what, v) => { if(!v) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); } };
  ok('not bare', !['continue with the tests', 'continue the edit in a.js', '', undefined].some(isBareContinue));
  const W = new Set(['edit_file', 'write_file']);
  const call = (name, path) => ({ role: 'assistant', content: '', toolCalls: [{ name, args: { path } }] });
  ok('no tool calls: no status', continueStatus([{ role: 'user', content: 'x' }], W) === '');
  const msgs = [call('read_file', 'a'), call('read_file', 'b'), call('grep'), call('edit_file', 'lib/a.js'), call('edit_file', 'lib/a.js')];
  const st = continueStatus(msgs, W);
  ok('status: counts and the changed file once', /^\[harness\] before this: 5 tool calls \(read_file 2, edit_file 2, grep 1\), changed lib\/a\.js; go on/.test(st));
  ok('status: nothing changed', /changed nothing/.test(continueStatus([call('read_file', 'a')], W)) && /1 tool call \(/.test(continueStatus([call('read_file', 'a')], W)));
  const many = Array.from({ length: 7 }, (_, i) => call('write_file', `f${i}`));
  ok('status: at most 5 files, then "and N more"', /changed f0, f1, f2, f3, f4 and 2 more;/.test(continueStatus(many, W)));
  ok('constants', CONTINUE_ROUNDS === 12 && COMPACT_HINT_TOKENS === 90000);
}

/* overlap-blocked read_file counting as repeat */
{
  const { createCoverage, createProgress, createReadStreak, createStopGate } = await import('../lib/agent/loop-control.js');
  const ok = (what, v) => { if(!v) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); } };

  const overlapOutput = '(lines 100-120 of 316 of lib/project/file-refs.js: unchanged, and already in this conversation in the result of your earlier read_file (message 5) - use that text, do not read it again) Unread lines: 121-316.';
  const unreadOutput = '(lines 121-240 of 316)\nnew content here\nmore new content\neven more';

  /* repl.js marks an overlap-blocked read_file as a repeat: rounds made of it are stale, 3 of them stall the turn */
  const progress = createProgress({ limit: 3 });
  const round = (out, repeat) => { progress.result(out, { repeat }); return progress.endRound(); };

  ok('1st overlap-blocked round is stale', round(overlapOutput, true) === true);
  ok('2nd overlap-blocked round is stale', round(overlapOutput + ' ', true) === true);
  ok('reading the unread range is progress', round(unreadOutput, false) === false);
  ok('progress resets the stale count', progress.staleRounds === 0);
  round(overlapOutput + '1', true);
  round(overlapOutput + '2', true);
  round(overlapOutput + '3', true);
  ok('3 stale rounds in a row stall the turn', progress.stalled(3) === true);
}

{
  const ok = (what, v) => { if(!v) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); } };
  ok('callSig is key-order stable', callSig({ name: 'grep', args: { path: 'a', pattern: 'b' } }) === callSig({ name: 'grep', args: { pattern: 'b', path: 'a' } }));
  ok('callSig differs on different args', callSig({ name: 'grep', args: { path: 'a' } }) !== callSig({ name: 'grep', args: { path: 'b' } }));
  ok('callSig handles missing args', typeof callSig({ name: 'read_file' }) === 'string');
}

{
  const ok = (what, v) => { if(!v) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); } };
  const base = { request: 'fix the bug in a.js', reply: 'here is the fix', nudges: 0, max: 3, wrote: false, final: false, mode: 'build' };

  ok('prose reply is nudged', shouldNudge(base) === true);
  ok('"already in place" is a conclusion, no nudge', shouldNudge({ ...base, reply: 'The fix is already in place.' }) === false);
  ok('"no changes needed" is a conclusion', CONCLUDED.test('No changes needed here'));
  ok('"nothing to change" is a conclusion', shouldNudge({ ...base, reply: 'There is nothing to change.' }) === false);

  const msgs = [
    { role: 'assistant', toolCalls: [{ name: 'edit_file', args: { path: 'a.js' } }] },
    { role: 'tool', name: 'edit_file', content: 'edited a.js' },
    { role: 'assistant', toolCalls: [{ name: 'edit_file', args: { path: 'b.js' } }] },
    { role: 'tool', name: 'edit_file', content: 'error: old_string not found' },
  ];
  const w = new Set(['edit_file']);
  ok('continueStatus reports a rejected last write', /last write was REJECTED/.test(continueStatus(msgs, w)));
  ok('continueStatus reports an applied last write', /last write was applied/.test(continueStatus(msgs.slice(0, 2), w)));

  ok('WITHDRAWN_NOTE tells plain text', /plain text/.test(WITHDRAWN_NOTE) && /withdrawn/.test(WITHDRAWN_NOTE));

  const turn = [{ role: 'assistant', toolCalls: [
    { name: 'write_file', args: { path: 'test_loop_control.mjs' } },
    { name: 'write_file', args: { path: './x.tmp' } },
    { name: 'write_file', args: { path: 'tests/test-new.js' } },
    { name: 'write_file', args: { path: 'lib/test_a.js' } },
    { name: 'edit_file', args: { path: 'test_b.mjs' } },
  ] }];
  ok('scratchFiles finds root scratch writes only', JSON.stringify(scratchFiles(turn)) === JSON.stringify(['test_loop_control.mjs', 'x.tmp']));
  console.log('test-loop-control (scratch, conclusion, status): ok');
}

{
  const ok = (what, v) => { if(!v) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); } };
  const read = [{ name: 'read_file', args: { path: 'a.js' } }];
  const edit = [{ name: 'edit_file', args: { path: 'a.js' } }];
  const opts = { change: true, hold: true };

  /* a change task: hint at 2 read-only rounds, the reads are withdrawn after the second hint */
  let st = createReadStreak({ limit: 3, withdrawReads: true });
  st.round(read, opts);
  ok('1st hint at 2 rounds', /changed nothing/.test(st.round(read, opts)));
  ok('reads still offered after the 1st hint', st.withdrawn() === false);
  st.round(read, opts);
  const second = st.round(read, opts);
  ok('2nd hint says the reads are withdrawn', /withdrawn for the next round/.test(second));
  ok('withdrawn() is true', st.withdrawn() === true);
  st.round(edit, opts);
  ok('an edit gives the reads back', st.withdrawn() === false);

  /* default: the hints only warn, the reads stay offered */
  st = createReadStreak({ limit: 3 });
  for(let i = 0; i < 8; i++) st.round(read, { ...opts, eager: true });
  ok('warn-only by default', st.withdrawn() === false);

  /* eager (few turns, bounded): the first hint already withdraws */
  st = createReadStreak({ limit: 3, withdrawReads: true });
  st.round(read, { ...opts, eager: true });
  ok('eager: 1st hint withdraws', /withdrawn/.test(st.round(read, { ...opts, eager: true })) && st.withdrawn());

  /* not a change task, or plan mode (hold false): never withdrawn */
  st = createReadStreak({ limit: 3, withdrawReads: true });
  for(let i = 0; i < 8; i++) st.round(read, { change: true, hold: false, eager: true });
  ok('plan mode / read-only task keeps its reads', st.withdrawn() === false);
  st = createReadStreak({ limit: 3, withdrawReads: true });
  for(let i = 0; i < 8; i++) st.round(read, { change: false, hold: true, eager: true });
  ok('an analysis keeps its reads', st.withdrawn() === false);

  ok('READ_ONLY is the read tools', ['read_file', 'grep', 'list_directory', 'outline'].every(n => READ_ONLY.has(n)) && READ_ONLY.size === 4);
  ok('FEW_TURNS matches the usual wording', FEW_TURNS.test('try to get to the file edits in as few turns as possible') && FEW_TURNS.test('do it in two rounds') && !FEW_TURNS.test('fix the turns counter'));
  /* run_command that only looks counts as a read, and is refused while the reads are withdrawn */
  const { isReadOnlyCommand } = await import('../lib/agent/loop-control.js');
  ok('sed -n is a look', isReadOnlyCommand("cd src && sed -n '200,280p' a.c | head -5"));
  ok('grep and git diff are looks', isReadOnlyCommand('grep -n tar_next a.c; git diff -- a.c'));
  ok('sed -i, redirection, build, rm are not', !isReadOnlyCommand('sed -i s/a/b/ a.c') && !isReadOnlyCommand('cat a > b') && !isReadOnlyCommand('cmake --build build') && !isReadOnlyCommand('grep x a && rm a') && !isReadOnlyCommand('find . -delete'));
  const look = [{ name: 'run_command', args: { command: "sed -n '1,50p' a.c" } }];
  st = createReadStreak({ limit: 3, withdrawReads: true });
  for(let i = 0; i < 6; i++) st.round(look, { change: true, hold: true });
  ok('looking commands start the streak and withdraw', st.withdrawn() && /withdrawn/.test(st.refuses(look[0])));
  ok('a build is never refused', st.refuses({ name: 'run_command', args: { command: 'cmake --build build' } }) === null);
  /* an announced action with no call is sent back; a stop gate gets one grace */
  const { announcedAction, createStopGate, stopGateRetryText } = await import('../lib/agent/loop-control.js');
  ok('announced action', announcedAction('Found it.\n\nNow I will write the files:') && announcedAction("Let me run the tests."));
  ok('a result or a question is not an announcement', !announcedAction('Done: the files are written.') && !announcedAction('Shall I write the files now?') && !announcedAction(''));
  const { REPORT_ONLY } = await import('../lib/agent/loop-control.js');
  ok('answer-only and do-not-edit requests are report-only', REPORT_ONLY.test('Where is /limits implemented? Answer only; do not edit') && REPORT_ONLY.test("Don't edit anything") && !REPORT_ONLY.test('Fix the bug in a.c'));
  const { isFuzzyRepeatCall } = await import('../lib/agent/loop-control.js');
  const { TOOLS, DONE_TOOL, withDoneTool } = await import('../lib/agent/tool-requests.js');
  const g = (pattern, path, extra = {}) => ({ name: 'grep', args: { pattern, path, ...extra } });
  ok('grep: spelling of the path and context do not matter', isFuzzyRepeatCall(g('x', 'lib/'), g('x', './lib', { context: 2 })));
  ok('grep: another pattern is not a repeat', !isFuzzyRepeatCall(g('x', 'lib'), g('y', 'lib')));
  ok('list_directory: trailing slash is the same dir', isFuzzyRepeatCall({ name: 'list_directory', args: { dir: 'lib/' } }, { name: 'list_directory', args: { dir: 'lib' } }));
  ok('other tools never fuzzy-repeat', !isFuzzyRepeatCall({ name: 'read_file', args: { path: 'a' } }, { name: 'read_file', args: { path: 'a' } }));
  ok('done tool is off by default', withDoneTool(TOOLS) === TOOLS && !TOOLS.some(t => t.name === 'done'));
  ok('done tool is added once when enabled', withDoneTool(withDoneTool(TOOLS, true), true).filter(t => t.name === DONE_TOOL.name).length === 1);
  const gate = createStopGate();
  const bad = 'error: nope';
  gate.result('run_command', bad); gate.result('run_command', bad);
  ok('third failure trips', gate.result('run_command', bad) === 'run_command');
  ok('the first trip has a grace, the next has none', gate.graceLeft() && (gate.spendGrace(), !gate.graceLeft()));
  ok('after the grace the count starts again', gate.result('run_command', bad) === null && /changes? the approach|Change the approach/.test(stopGateRetryText('run_command')));
  /* offers, plans, and a job whose task file is not done */
  const { unfinishedJob } = await import('../lib/agent/loop-control.js');
  ok('an offer is an announcement', announcedAction('I can edit src/a.c, build and test it.') && announcedAction('Plan:\n1. read the file\n2. edit it\n3. run the tests'));
  const none = () => false;
  ok('open task file, short reply: back to work', unfinishedJob('read and execute tasks from @improve-3-x.tmp', 'I can edit X, build, test.', none) === 'improve-3-x.tmp');
  ok('task file renamed to .done: finished', unfinishedJob('do @improve-3-x.tmp', 'I can edit X', p => p === 'improve-3-x.tmp.done') === '');
  ok('a question or a block is left alone', unfinishedJob('do @a.tmp', 'Shall I go on?', none) === '' && unfinishedJob('do @a.tmp', 'I am blocked: the test server is down and I need your decision', none) === '');
  ok('no task file in the prompt: no job', unfinishedJob('fix the bug', 'I can edit X', none) === '');
  console.log('test-loop-control (read withdrawal): ok');
}

/* a read overlapping an elided (stubbed) earlier read is no repeat */
{
  const { createCoverage } = await import('../lib/agent/loop-control.js');
  const { isStub } = await import('../lib/agent/context-trim.js');
  const ok = (what, v) => { if(!v) { console.log(`FAIL test-loop-control: ${what}`); process.exit(1); } };
  const cov = createCoverage();
  const body = '(lines 1-100 of 300)\n' + 'x\n'.repeat(99);

  cov.add({ path: 'a.js', start: 1, end: 100 }, body);
  ok('live read covers its range', cov.covers({ path: 'a.js', start: 10, end: 20 }));
  const stub = { role: 'tool', name: 'read_file', content: '(output elided to save context: read_file a.js 1-100)' };
  ok('stub is recognised', isStub(stub));
  cov.clear();
  ok('cleared coverage after elision: no repeat', !cov.covers({ path: 'a.js', start: 10, end: 20 }));
}
