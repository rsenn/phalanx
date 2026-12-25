/**
 * triage-handoff: the pure parts of `/triage handoff` (doc/12_TRIAGE.md, "/triage handoff"): the reproduction of an
 * incident, the local model's three-line reading, and the block handed to a stronger model.
 *
 * ```js
 * reproFor(incident)                 // { kind: 'tool'|'command'|'none', text }
 * readingPrompt(incident)            // what the local model is asked, for one incident
 * parseReading('SYMPTOM: a\nCAUSE?: b\nCHECK: c')  // { symptom, cause, check } or null
 * buildTriageHandoff({ scope, table, items })            // the markdown block
 * ```
 */

/** kinds that are loop behaviour: no single call fails */
const LOOP_KINDS = new Set(['duplicate', 'overlap', 'read-only-streak', 'nudge', 'interrupted', 'token-spike', 'stop-gate']);

const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * How to run the failing call again: a command for run_command, a 4-line script for another tool, nothing for loop behaviour.
 *
 * @param {object} inc one incident of `triage.js --json`
 * @returns {{kind: 'tool'|'command'|'none', text: string}}
 */
export function reproFor(inc) {
  const call = inc.call;

  if(LOOP_KINDS.has(inc.worst?.kind))
    return { kind: 'none', text: `no single-call repro (${inc.worst.kind} is loop behaviour): replay the request on ${inc.model} in a scratch copy of the project: ${JSON.stringify(inc.request)}` };

  if(!call?.name) return { kind: 'none', text: 'no single-call repro: the incident has no tool call' };
  if(call.name === 'run_command' && typeof call.args?.command === 'string') return { kind: 'command', text: `cd ${q(inc.root ?? '.')} && sh -c ${q(call.args.command)}` };

  return {
    kind: 'tool',
    text: ["import { executeTool } from './lib/agent/tool-requests.js';", `const out = await executeTool(${JSON.stringify(call.name)}, ${JSON.stringify(call.args ?? {})}, ${JSON.stringify(inc.root ?? '.')});`, 'console.log(String(out).slice(0, 2000));'].join('\n'),
  };
}

/** the prompt for the local model: the incident as short facts, three labelled lines wanted */
export function readingPrompt(inc) {
  return `You read one incident of a coding-agent session log. Answer with exactly three lines and nothing else:
SYMPTOM: what went wrong, one sentence
CAUSE?: your guess why, one sentence (write unknown if you cannot tell)
CHECK: the one file or function of the agent harness to look at first

request: ${inc.request}
problem: ${inc.worst.kind}${inc.worst.note ? ` (${inc.worst.note})` : ''}
failing call: ${inc.call ? `${inc.call.name} ${JSON.stringify(inc.call.args).slice(0, 300)}` : 'none'}
result: ${inc.result || '(none)'}
around it:
${inc.slice.join('\n')}`;
}

/** { symptom, cause, check } from the model's answer, null unless all three labelled lines are there */
export function parseReading(text) {
  const get = label => new RegExp(`^\\s*\\**${label}\\**\\s*:\\s*(.+)$`, 'mi').exec(String(text ?? ''))?.[1]?.trim();
  const symptom = get('SYMPTOM');
  const cause = get('CAUSE\\?');
  const check = get('CHECK');

  return symptom && cause && check ? { symptom, cause, check } : null;
}

/**
 * The block for the stronger model.
 *
 * @param {object} h
 * @param {string} h.scope   one line: how many sessions and turnarounds
 * @param {string} h.table   the clean-against-failed table
 * @param {{incident: object, reading: object|null}[]} h.items
 * @param {string} [h.model] the local model that wrote the readings
 */
export function buildTriageHandoff({ scope, table, items, model = 'a local model' }) {
  const out = [
    '<handoff source="phalanx /triage handoff">',
    'Investigate why the sessions below went wrong and what in the phalanx harness lets it happen (tool guards, prompt rules, loop limits). The facts and the reproductions come from the session logs; the "local reading" lines were written by a small model: treat them as a hint, not a finding. Run a reproduction before you trust it.',
    '',
    `## Scope\n${scope}`,
    '',
    `## Clean vs failed\n${table}`,
    '',
    `## Incidents (${items.length})`,
  ];

  for(const { incident: i, reading } of items) {
    const r = reproFor(i);
    out.push(
      '',
      `### ${i.id}: ${i.session} turn ${i.turn}, ${i.worst.kind}`,
      `request: ${JSON.stringify(i.request)}`,
      `model ${i.model}; ${i.rounds} rounds, ${i.calls} calls, ${i.tokens} tokens; marks ${Object.entries(i.kinds).map(([k, n]) => `${k}${n > 1 ? ` x${n}` : ''}`).join(', ')}`,
      `failing call: ${i.call ? `${i.call.name} ${JSON.stringify(i.call.args).slice(0, 200)}` : 'none'}`,
      `result: ${i.result ? JSON.stringify(i.result.slice(0, 300)) : '(none)'}`,
      reading ? `local reading (${model}, unverified):\n  symptom: ${reading.symptom}\n  cause?: ${reading.cause}\n  check: ${reading.check}` : `local reading: no usable reading from ${model}`,
      r.kind === 'none' ? `repro: ${r.text}` : `repro (${r.kind === 'tool' ? 'save in the project root as repro.mjs, run qjsm repro.mjs' : 'shell'}):\n\`\`\`${r.kind === 'tool' ? 'js' : 'sh'}\n${r.text}\n\`\`\``,
      i.reproOutput ? `repro output (already captured by triage):\n\`\`\`\n${i.reproOutput}\n\`\`\`` : null,
      `around the incident:\n${i.slice.map(l => `  ${l}`).join('\n')}`,
    );
  }

  out.push('', '</handoff>');
  return out.join('\n');
}
