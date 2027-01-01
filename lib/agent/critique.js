/* critique: one row per bounded prompt that says how its run went and what to change in the prompt.
 *
 * ```js
 * const row = critiqueRow({ spec, turn, messages, from });   // turn = the turnRow of the run
 * row.change = await supervisor.critique(row);               // one concrete change, '' when the model gives none
 * appendCritique(row);                                       // ~/.cache/phalanx/critiques.jsonl
 * ```
 *
 * The facts come from the run (turn row, messages); the supervisor's model only
 * writes `change`. failure classes: none, rumination, wrong-anchor,
 * scope-creep, budget, blocked (doc/19_TANDEM-TRIAD.md "Learning loop").
 */
import { WRITE_TOOLS } from './modes.js';
import { isAssistant, isToolResult, toolCallsOf } from '../data/message.js';

/** the files the worker wrote in messages[from..], as the tool calls name them */
export function writtenPaths(messages, from = 0) {
  const out = new Set();

  for(const m of messages.slice(from))
    for(const c of isAssistant(m) ? toolCallsOf(m) : []) {
      const p = String(c.args?.path ?? c.args?.file ?? '').replace(/^\.\//, '');
      if(p && WRITE_TOOLS.has(c.name)) out.add(p);
    }

  return [...out];
}

/**
 * gateResult: whether the gate command ran and passed.
 *
 *   returns  true (the last run of it exited 0), false (it ran and failed), null (it never ran)
 */
export function gateResult(messages, from, gate) {
  const g = String(gate ?? '').trim();
  if(!g) return null;
  const calls = new Map();
  let result = null;

  for(const m of messages.slice(from)) {
    if(isAssistant(m)) for(const c of toolCallsOf(m)) if(c.name === 'run_command' && String(c.args?.command ?? c.args?.cmd ?? '').includes(g)) calls.set(c.id, true);
    if(isToolResult(m) && calls.has(m.toolCallId)) result = /^\(exit 0\b/.test(String(m.content ?? '')) || !/^\(exit \d+/.test(String(m.content ?? '')) && !/^(error|\(declined)/.test(String(m.content ?? ''));
  }

  return result;
}

/** failure class of a run: the first that applies, 'none' when it went well */
export function classify({ turn, spec, written, gate }) {
  const allowed = new Set([...(spec.files ?? []), ...(spec.create ?? [])]);
  const stop = turn.stop;

  if(stop === 'repeat' || stop === 'stale' || stop === 'waste' || stop === 'no-change') return 'rumination';
  if(stop === 'budget' || (spec.tokenCap && (turn.tokens?.prompt ?? 0) + (turn.tokens?.completion ?? 0) > spec.tokenCap)) return 'budget';
  if(written.some(p => !allowed.has(p))) return 'scope-creep';
  if(turn.editFailed > 0 && !turn.edits) return 'wrong-anchor';
  if(stop === 'error' || stop === 'interrupted' || stop === 'gate' || stop === 'round-limit' || gate === false) return 'blocked';

  return 'none';
}

/** the row for one bounded prompt's run */
export function critiqueRow({ spec, turn, messages = [], from = 0, at = Date.now() }) {
  const written = writtenPaths(messages, from);
  const gate = gateResult(messages, from, spec.gate);
  const failure = classify({ turn, spec, written, gate });
  const done = failure === 'none' && (spec.gate ? gate === true : spec.review === true);

  return {
    v: 1,
    at,
    promptId: spec.id,
    goal: String(spec.goal ?? '').slice(0, 200),
    models: turn.models ?? [],
    outcome: done ? 'done' : failure === 'none' ? 'unverified' : turn.nudges > 0 && failure === 'blocked' ? 'nudged' : failure === 'blocked' ? 'blocked' : 'failed',
    failure,
    gate,
    rounds: turn.rounds ?? 0,
    nudges: turn.nudges ?? 0,
    stop: turn.stop,
    tokens: (turn.tokens?.prompt ?? 0) + (turn.tokens?.completion ?? 0),
    tokenCap: spec.tokenCap,
    written,
    outside: written.filter(p => !(spec.files ?? []).includes(p) && !(spec.create ?? []).includes(p)),
    change: '',
  };
}

/** what the supervisor's model is asked at the end of a prompt's run */
export function critiquePrompt(row) {
  return [
    'You supervised a worker model that executed one bounded prompt. In ONE line of at most 200 characters,',
    'say the single most useful change to the prompt so the next run goes better (a missing anchor, a tighter file list,',
    'a clearer stop condition, a lower cap). If the run went well and nothing needs changing, answer: NONE.',
    '',
    `prompt: ${row.promptId} - ${row.goal}`,
    `outcome: ${row.outcome}, failure: ${row.failure}, stop: ${row.stop}, gate: ${row.gate}`,
    `rounds: ${row.rounds}, nudges: ${row.nudges}, tokens: ${row.tokens} of cap ${row.tokenCap}`,
    `files written: ${row.written.join(', ') || '(none)'}${row.outside.length ? `; outside the prompt: ${row.outside.join(', ')}` : ''}`,
  ].join('\n');
}

/** the model's reply as the `change` field: one clipped line, '' for NONE */
export const parseChange = reply => {
  const line = String(reply ?? '').trim().split('\n')[0].trim();
  return /^none\b/i.test(line) ? '' : line.slice(0, 200);
};
