/* loop-budget.js: round budget that follows progress, waste that follows repeats.
 *
 * A round that brings new information (a new call with a new result, an
 * edit, a test run) is progress. Only repeats, failures retried unchanged
 * and turns without a tool call are waste.
 */
import { callSig } from './loop-control.js';
import { limitOf } from './limits.js';

/* defaults from limits.js: progress extends the cap by extendStep up to hardMaxRounds */
export const EXTENSION_STEP = limitOf('extendStep');
export const HARD_MAX_ROUNDS = limitOf('hardMaxRounds');
export const REPEAT_LIMIT = limitOf('wasteRounds');

/* the refusal of the 120-line read limit, guidance and not a stall */
const READ_LIMIT = /^(error: )?read limit reached|\bread limit reached \(\d+ lines/;

/* canonical call key: tool name + args with sorted keys */
export const callKey = callSig;

/** whether a tool result is the 120-line read refusal */
export const isReadLimitRefusal = output => READ_LIMIT.test(String(output ?? '').trim()) || /Read limit reached - edit the file/.test(String(output ?? ''));

/**
 * Name: classifyRound - what one finished round was
 *
 *   classifyRound({ calls, outputs, repeats, wrote, stale })
 *
 *   object[]  calls    the tool calls of the round, `{name, args}`
 *   string[]  outputs  their results, same order
 *   number    repeats  calls that repeated an earlier call
 *   boolean   wrote    a file was changed
 *   boolean   stale    almost nothing in the results was new
 *
 *   returns  'newInfo' | 'repeat' | 'noTool' | 'readLimitRedirect'
 *
 * A read refused by the 120-line limit is set aside: a round of only
 * refusals is `readLimitRedirect`, a refusal next to a working `sed` is
 * judged by the working call.
 */
export function classifyRound({ calls = [], outputs = [], repeats = 0, wrote = false, stale = false } = {}) {
  if(!calls.length) return 'noTool';
  if(wrote) return 'newInfo';

  const kept = calls.map((c, i) => [c, outputs[i]]).filter(([, o]) => !isReadLimitRefusal(o));
  if(!kept.length) return 'readLimitRedirect';
  if(repeats >= kept.length || stale) return 'repeat';

  return 'newInfo';
}

/** progress: the round brought something new */
export const isProductiveRound = kind => kind === 'newInfo';

/**
 * Name: isLoopWaste - whether the last rounds only repeated or did nothing
 *
 *   isLoopWaste({ recent: ['newInfo', 'repeat', 'repeat', 'noTool'] })  // true
 *
 *   string[]  recent   round kinds, oldest first
 *   boolean   bounded  false (/bounded off): never waste, the detector is part of the bounded guard
 *
 * `readLimitRedirect` rounds are skipped, a `newInfo` round ends the run.
 */
export function isLoopWaste({ recent = [], limit = REPEAT_LIMIT, bounded = true } = {}) {
  if(!bounded || !(limit > 0)) return false;

  const kinds = recent.filter(k => k !== 'readLimitRedirect');

  return kinds.length >= limit && kinds.slice(-limit).every(k => k === 'repeat' || k === 'noTool');
}

/**
 * Name: shouldExtendBudget - the new round cap when progress earns one
 *
 *   shouldExtendBudget({ rounds: 11, maxRounds: 12, recent, edits: 1 })  // 24
 *
 *   number    rounds         rounds done
 *   number    maxRounds      the current cap
 *   number    hardMaxRounds  never go past this (default HARD_MAX_ROUNDS)
 *   string[]  recent         round kinds, oldest first
 *   number    edits          rounds that changed a file
 *
 *   returns  the new cap, or 0 for no extension
 *
 * Extends when the last rounds were productive (an edit, or two new-info
 * rounds in the last four) and the run is not wasting.
 */
export function shouldExtendBudget({ rounds, maxRounds, hardMaxRounds = Math.max(HARD_MAX_ROUNDS, maxRounds), extendStep = EXTENSION_STEP, wasteRounds = REPEAT_LIMIT, recent = [], edits = 0 }) {
  if(rounds < maxRounds - 1 || maxRounds >= hardMaxRounds) return 0;
  if(isLoopWaste({ recent, limit: wasteRounds })) return 0;

  const last = recent.filter(k => k !== 'readLimitRedirect').slice(-4);
  const fresh = last.filter(isProductiveRound).length;
  if(!(edits > 0 || fresh >= 2) || !isProductiveRound(last.at(-1))) return 0;

  return Math.min(maxRounds + extendStep, hardMaxRounds);
}

/** the one line for an extension: `round limit extended to 24 (progress: 11 new-info rounds, 1 edit)` */
export function extendNote(cap, recent = [], edits = 0) {
  const n = recent.filter(isProductiveRound).length;

  return `round limit extended to ${cap} (progress: ${n} new-info round${n === 1 ? '' : 's'}, ${edits} edit${edits === 1 ? '' : 's'})`;
}

/** the loop-waste line, `n` consecutive turns */
export const wasteLine = n => `waste: ${n} consecutive turns with no new information (repeated or failed calls)`;
