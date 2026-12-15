/* test-loop-budget.js: round budget that follows progress, waste that follows repeats */
import { EXTENSION_STEP, HARD_MAX_ROUNDS, SOFT_MAX_ROUNDS, callKey, classifyRound, extendNote, isLoopWaste, isReadLimitRefusal, shouldExtendBudget, wasteLine } from '../lib/agent/loop-budget.js';
import { stopLine } from '../lib/agent/loop-control.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-loop-budget: ${what}`);
};
const REFUSAL = 'read limit reached (120 lines per turn) - edit the file or run a command instead.';

/* a run of rounds against the cap the way runToolLoop drives it: [{calls, outputs, repeats, wrote, stale}] */
function run(rounds, { maxRounds = SOFT_MAX_ROUNDS, explicit = false } = {}) {
  const kinds = [];
  let edits = 0;
  let cap = maxRounds;
  let note = '';

  for(let round = 0; round < rounds.length; round++) {
    if(isLoopWaste({ recent: kinds })) return { stop: 'waste', rounds: round, cap, kinds, note };
    if(round >= cap - 1) {
      const next = explicit ? 0 : shouldExtendBudget({ rounds: round, maxRounds: cap, recent: kinds, edits });
      if(!next) return { stop: 'limit', rounds: round, cap, kinds, note };
      cap = next;
      note = extendNote(cap, kinds, edits);
    }
    kinds.push(classifyRound(rounds[round]));
    if(rounds[round].wrote) edits++;
  }

  return { stop: 'done', rounds: rounds.length, cap, kinds, note };
}
const read = i => ({ calls: [{ name: 'read_file', args: { path: `f${i}.js`, start: 1, end: 50 } }], outputs: [`line a${i}\nline b${i}\nline c${i}`], repeats: 0 });
const edit = i => ({ calls: [{ name: 'edit_file', args: { path: `f${i}.js` } }], outputs: ['edited'], repeats: 0, wrote: true });
const same = { calls: [{ name: 'grep', args: { pattern: 'x', path: 'lib' } }], outputs: ['(no matches)'], repeats: 1, stale: true };

check('constants', SOFT_MAX_ROUNDS === 12 && EXTENSION_STEP === 12 && HARD_MAX_ROUNDS === 48);
check('callKey sorts keys', callKey({ name: 'a', args: { b: 1, a: 2 } }) === callKey({ name: 'a', args: { a: 2, b: 1 } }));
check('read refusal is recognised', isReadLimitRefusal(REFUSAL) && isReadLimitRefusal('error: read_file requires start and end (<=120 lines total). Read limit reached - edit the file or run a command instead.') && !isReadLimitRefusal('(no matches)'));

/* classification */
check('no calls', classifyRound({ calls: [] }) === 'noTool');
check('new call', classifyRound(read(1)) === 'newInfo');
check('edit', classifyRound(edit(1)) === 'newInfo');
check('repeat', classifyRound(same) === 'repeat');
check('refusal only', classifyRound({ calls: [{ name: 'read_file', args: {} }], outputs: [REFUSAL], repeats: 0 }) === 'readLimitRedirect');
check('refusal then sed', classifyRound({ calls: [{ name: 'read_file', args: {} }, { name: 'run_command', args: {} }], outputs: [REFUSAL, 'text'], repeats: 0 }) === 'newInfo');

/* 25 distinct reads + 2 edits at cap 12: extended, never withdrawn */
const long = [...Array.from({ length: 25 }, (_, i) => read(i)), edit(1), edit(2)];
const r1 = run(long);
check('25 reads + 2 edits complete', r1.stop === 'done' && r1.rounds === 27);
check('cap grew to 36', r1.cap === 36 && /^round limit extended to 36 \(progress: \d+ new-info rounds?, \d+ edits?\)$/.test(r1.note));

/* hard cap stops a productive loop */
const endless = Array.from({ length: 80 }, (_, i) => read(i));
const r2 = run(endless);
check('hard cap 48', r2.stop === 'limit' && r2.cap === 48 && r2.rounds === 47);

/* explicit --max-rounds: honored, no extension */
const r3 = run(Array.from({ length: 20 }, (_, i) => read(i)), { maxRounds: 5, explicit: true });
check('explicit 5', r3.stop === 'limit' && r3.cap === 5 && r3.rounds === 4);

/* repeats stop the loop at three */
const r4 = run([read(1), same, same, same, read(2)]);
check('3 identical calls stop', r4.stop === 'waste' && r4.rounds === 4);
check('no extension while wasting', shouldExtendBudget({ rounds: 11, maxRounds: 12, recent: ['newInfo', 'repeat', 'repeat', 'repeat'] }) === 0);
check('pathless grep (no matches) x4', run([same, same, same, same]).stop === 'waste');

/* a read-limit refusal and the sed after it are not waste */
const redirect = { calls: [{ name: 'read_file', args: {} }], outputs: [REFUSAL], repeats: 0 };
check('redirects do not count', !isLoopWaste({ recent: ['repeat', 'readLimitRedirect', 'repeat', 'readLimitRedirect', 'newInfo'] }) && !isLoopWaste({ recent: [redirect, redirect, redirect].map(classifyRound) }));
check('redirect between repeats is skipped', isLoopWaste({ recent: ['repeat', 'readLimitRedirect', 'repeat', 'repeat'] }));

/* no-tool turns count */
check('noTool counts', isLoopWaste({ recent: ['noTool', 'noTool', 'noTool'] }) && isLoopWaste({ recent: ['repeat', 'noTool', 'repeat'] }));
check('a new round resets', !isLoopWaste({ recent: ['repeat', 'repeat', 'newInfo'] }));

/* extension needs progress */
check('only repeats and nothing new: no extension', shouldExtendBudget({ rounds: 11, maxRounds: 12, recent: ['newInfo', 'repeat', 'repeat'] }) === 0);
check('one new round and no edit: no extension', shouldExtendBudget({ rounds: 11, maxRounds: 12, recent: ['repeat', 'repeat', 'newInfo'] }) === 0);
check('an edit earns it', shouldExtendBudget({ rounds: 11, maxRounds: 12, recent: ['repeat', 'newInfo'], edits: 1 }) === 24);
check('not before the cap', shouldExtendBudget({ rounds: 3, maxRounds: 12, recent: ['newInfo', 'newInfo'] }) === 0);
check('40 extends to 48 only', shouldExtendBudget({ rounds: 39, maxRounds: 40, recent: ['newInfo', 'newInfo'] }) === 48);

/* texts */
check('waste line', wasteLine(3) === 'waste: 3 consecutive turns with no new information (repeated or failed calls)');
const stop = o => stopLine({ round: 3, maxRounds: 40, repeatRounds: 0, maxRepeat: 2, staleRounds: 0, stalled: false, ...o });
check('stopLine waste', stop({ wasted: true }).startsWith('stopped: loop waste: 3 rounds with no new information') && !stop({ wasted: true }).includes('--max-rounds'));

console.log('test-loop-budget: ok');
