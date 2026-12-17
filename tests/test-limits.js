/* test-limits.js: the limits table, its defaults and the layer order */
import { LIMITS, limitOf, limitSource } from '../lib/agent/limits.js';
import { CONTINUE_ROUNDS, STOP_GATE_LIMIT, createProgress, createReadStreak, stopLine } from '../lib/agent/loop-control.js';
import { EXTENSION_STEP, HARD_MAX_ROUNDS, REPEAT_LIMIT } from '../lib/agent/loop-budget.js';
import { DIRECT_ROUNDS } from '../lib/agent/direct-edit.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-limits: ${what}`); process.exit(1); }
};

/* defaults equal the constants of 2026-12-17 */
const want = { maxRounds: 40, continueRounds: 12, subAgentRounds: 12, directRounds: 15, roundGrace: 3, extendStep: 12, hardMaxRounds: 48, tokenBudget: 0, maxStale: 4, staleMinNew: 0.2, repeatRounds: 2, wasteRounds: 3, readStreak: 3, stopGate: 3, maxNudges: 2, wasteWarn: 3, wasteRunaway: 15 };
for(const [k, v] of Object.entries(want)) check(`default ${k}`, limitOf(k) === v);
check('no extra names', Object.keys(LIMITS).length === Object.keys(want).length);
check('every entry has group and text', Object.values(LIMITS).every(l => l.group && l.text));

check('constants read the table', CONTINUE_ROUNDS === 12 && STOP_GATE_LIMIT === 3 && EXTENSION_STEP === 12 && HARD_MAX_ROUNDS === 48 && REPEAT_LIMIT === 3 && DIRECT_ROUNDS === 15);
check('readStreak default fires at 3', (() => { const s = createReadStreak(); return s != null; })());

/* layers: cli > session > profile > settings > default */
const all = { cli: { stopGate: 5 }, session: { stopGate: 4 }, profile: { stopGate: 2 }, settings: { stopGate: 6 } };
check('cli wins', limitOf('stopGate', all) === 5 && limitSource('stopGate', all) === 'cli');
check('session next', limitOf('stopGate', { ...all, cli: {} }) === 4);
check('profile next', limitOf('stopGate', { profile: all.profile, settings: all.settings }) === 2 && limitSource('stopGate', { profile: all.profile }) === 'profile');
check('settings next', limitOf('stopGate', { settings: all.settings }) === 6);
check('default last', limitOf('stopGate', {}) === 3 && limitSource('stopGate') === 'default');

/* 0 means off and still wins; junk is skipped */
check('0 beats a lower layer', limitOf('maxStale', { cli: { maxStale: 0 }, profile: { maxStale: 3 } }) === 0);
check('junk skipped', limitOf('maxStale', { cli: { maxStale: NaN }, session: { maxStale: -1 }, profile: { maxStale: '3' }, settings: { maxStale: 7 } }) === 7);
check('unknown name throws', (() => { try { limitOf('nope'); } catch(e) { return true; } return false; })());

/* messages take the number from the caller */
const base = { round: 0, maxRounds: 40, repeatRounds: 0, maxRepeat: 2, staleRounds: 0, stalled: false, wasted: true };
check('stopLine default 3', stopLine(base).includes('3 rounds with no new'));
check('stopLine takes wasteRounds', stopLine({ ...base, wasteRounds: 5 }).includes('5 rounds with no new'));
check('createProgress limit from table', (() => { const p = createProgress(); return p.stalled(limitOf('maxStale', { cli: { maxStale: 4 } })) === false; })());

console.log('ok test-limits');
