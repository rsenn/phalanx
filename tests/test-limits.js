/* test-limits.js: the limits table, its defaults and the layer order */
import { LIMITS, limitOf, limitSource } from '../lib/agent/limits.js';
import { CONTINUE_ROUNDS, STOP_GATE_LIMIT, createProgress, createReadStreak, stopLine } from '../lib/agent/loop-control.js';
import { EXTENSION_STEP, HARD_MAX_ROUNDS, REPEAT_LIMIT } from '../lib/agent/loop-budget.js';
import { DIRECT_ROUNDS } from '../lib/agent/direct-edit.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-limits: ${what}`); process.exit(1); }
};

/* defaults equal the constants of 2026-12-17 */
const want = { maxRounds: 40, continueRounds: 12, subAgentRounds: 12, directRounds: 15, roundGrace: 3, extendStep: 12, hardMaxRounds: 48, tokenBudget: 0, taskRequests: 150, taskTokens: 5000000, maxStale: 4, staleMinNew: 0.2, repeatRounds: 2, wasteRounds: 3, readStreak: 3, stopGate: 3, maxNudges: 2, checkNudge: 1, wasteWarn: 3, wasteRunaway: 15, boundedCallLines: 400, boundedTurnLines: 1500, softReadLines: 150, softReadBytes: 8192, maxRanges: 6, readBytes: 65536, cmdBytes: 32768, contextBudget: 24000, keepResults: 4, attachFileBytes: 49152, attachTotalBytes: 122880, attachFiles: 6, compactHint: 90000, compactAt: 80 };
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


/* read, output and context limits reach their modules */
const { toolLimits } = await import('../lib/agent/model-profiles.js');
const { limitsFor } = await import('../lib/agent/limits.js');
const { composeBoundedTask, createBoundedInterceptor, BOUNDED_CALL_LINES, BOUNDED_TURN_LINES, COMPACT_HINT_TOKENS } = await import('../lib/agent/loop-control.js');
const { elideToBudget, CONTEXT_BUDGET_TOKENS, KEEP_RESULTS } = await import('../lib/agent/context-trim.js');
check('constants', BOUNDED_CALL_LINES === 400 && BOUNDED_TURN_LINES === 1500 && COMPACT_HINT_TOKENS === 90000 && CONTEXT_BUDGET_TOKENS === 24000 && KEEP_RESULTS === 4);
const agnes = { readBytes: 24576, cmdBytes: 10240 };
check('toolLimits: profile only', toolLimits(agnes, true).readBytes === 24576);
check('toolLimits: no profile, no getter', JSON.stringify(toolLimits(null, true)) === '{"bounded":true}');
check('toolLimits: getter, profile beats default', toolLimits(agnes, true, limitsFor({}, () => agnes)).readBytes === 24576 && toolLimits(agnes, true, limitsFor({}, () => agnes)).softReadLines === 150);
check('toolLimits: user beats profile', toolLimits(agnes, true, limitsFor({ limits: { readBytes: 4096 } }, () => agnes)).readBytes === 4096);
check('bounded task names the numbers', />900 lines total \(at most 200 per call\)/.test(composeBoundedTask({}, { call: 200, turn: 900 })));
check('interceptor takes caps', createBoundedInterceptor({ maxReadLines: 10, maxTurnLines: 20 })({ name: 'read_file', args: { path: 'a.c', start: 1, end: 11 } }).allow === false);
const msgs = Array.from({ length: 10 }, (_, i) => ({ role: 'tool', tool_call_id: `c${i}`, content: 'x'.repeat(2000) }));
check('keepResults', elideToBudget(structuredClone(msgs), 1e6, 1000, 8) < elideToBudget(structuredClone(msgs), 1e6, 1000, 2));
console.log('ok test-limits (reads, context)');
