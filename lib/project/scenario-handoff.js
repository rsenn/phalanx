/* scenario-handoff: one markdown file of a scenario-bench run, to paste
 * into a web chat.
 *
 * ```js
 * const md = handoffText({ opt, runs: [{ name: 'repair', id: 'a', pass: false, note: 'wrong: path', sent, out }] });
 * // md = '# scenario-bench: lfm3 ... | repair | a | 0/1 | wrong: path | ... ## repair a'
 * ```
 */
import { ABOUT } from './scenarios.js';

const SENT_CHARS = 2000;
const OUT_CHARS = 1200;

/* head and tail of a long text, with the number of characters left out */
export const clip = (text, max) => (text.length <= max ? text : `${text.slice(0, max >> 1)}\n[... ${text.length - max} characters left out ...]\n${text.slice(-(max >> 1))}`);
/* a fence longer than any in the text */
const fenced = text => {
  const fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map(f => f.length + 1)));
  return `${fence}\n${text}\n${fence}`;
};

/* the report: all results, then the first failing run of each case.
 *
 *   object  opt   the parsed options
 *   Array   runs  { model, name, id, pass, note, sent: the first request's messages, out }
 *
 *   returns  markdown
 */
export function handoffText({ opt, runs }) {
  const cases = new Map();
  for(const r of runs) {
    const key = `${r.name} ${r.id} ${r.model ?? opt.model}`;
    cases.set(key, [...(cases.get(key) ?? []), r]);
  }
  const names = [...new Set(runs.map(r => r.name))];
  const models = [...new Set(runs.map(r => r.model ?? opt.model))];
  const lines = [
    `# scenario-bench: ${models.join(', ')} on small coding-harness jobs`,
    '',
    `${models.length > 1 ? 'Small local models' : 'A small local model'} (${models.join(', ')}, via ollama, think ${opt.think ? 'on' : 'off'}, temperature ${opt.temperature}, window ${opt['num-ctx']}) ran jobs a coding harness could delegate. A program checked every answer.`,
    'Please say for each failing case whether the model, the prompt or the check is at fault, and how you would change the prompt or the harness.',
    '',
    '## Scenarios',
    '',
    ...names.map(n => `- ${n}: ${ABOUT[n]}`),
    '',
    '## Results',
    '',
    '| model | scenario | case | passed | notes |',
    '|---|---|---|---|---|',
    ...[...cases.values()].map(rs => `| ${rs[0].model ?? opt.model} | ${rs[0].name} | ${rs[0].id} | ${rs.filter(r => r.pass).length}/${rs.length} | ${[...new Set(rs.map(r => r.note).filter(Boolean))].join('; ')} |`),
  ];
  for(const [key, rs] of cases) {
    const bad = rs.find(r => !r.pass);
    if(!bad) continue;
    const sent = bad.sent.map(m => `[${m.role}]\n${m.content}`).join('\n\n');
    lines.push('', `## ${key}: ${bad.note || 'failed'}`, '', 'Sent:', fenced(clip(sent, SENT_CHARS)), '', 'Reply:', fenced(clip(bad.out || '(empty)', OUT_CHARS)));
  }
  return `${lines.join('\n')}\n`;
}
