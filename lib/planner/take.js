/* take: what a pasted planner reply asks for, listed without running it
 *
 * ```js
 * takeReply('```json\n{"accept": true}\n```', () => null);
 * // ['accept: true']
 * ```
 */
import { parseReply, callName, toSpec } from './protocol.js';
import { planReply } from './apply-reply.js';
import { forbidden, TRIED_BLOCK } from './session.js';
import { shellBlock } from './shell-recon.js';

const short = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);

/* the arguments of one call, without its name */
const argsOf = ({ read, tool, ...rest }) => short(Object.values(rest).join(' '));

/* one task: its goal, then files and check */
function taskLines(task, i) {
  const { spec } = toSpec(task, i + 1),
    files = spec.files.length ? spec.files.join(' ') : 'no files named';

  return [`${i + 1}. ${short(spec.goal) || 'no goal'}`, `   ${files}; ${spec.gate ? `check: ${short(spec.gate)}` : 'no check'}`];
}

/* the file blocks, dry-applied against the tree */
function patchLines(reply, read, check) {
  const { files, errors } = planReply(reply, read),
    out = [...files].map(([path, text]) => `${read(path) == null ? 'new' : 'edit'} ${path}, ${text.split('\n').length - 1} lines`);

  if(check) out.push(`check: ${short(check)}`);
  return [...out, ...errors.map(e => `not applicable: ${e}`)];
}

/* a reply -> the lines that list it.
 *
 *   string    reply  the reply's markdown
 *   function  read   path -> text, or null for no such file
 */
export function takeReply(reply, read) {
  const { kind, value, check, error } = parseReply(reply);

  if(error) return [error];
  if(kind === 'patch') return patchLines(reply, read, check);
  if(kind === 'tasks') return [`${value.length} task${value.length === 1 ? '' : 's'}`, ...value.flatMap(taskLines)];
  if(kind === 'calls')
    return value.map((c, i) => {
      const name = callName(c),
        bad = name === 'run_command' ? forbidden(String(c.command ?? ''), {}) : null;

      return `${i + 1}. ${name} ${argsOf(c)}${bad ? `  (refused: ${bad})` : ''}`;
    });

  return [`${kind}: ${short(typeof value === 'object' ? JSON.stringify(value) : value)}`];
}

/* what a reply still wants from the harness, listed; [] for prose and done
 *
 *   boolean  shell  sh blocks are taken as requests (tools=recon, heredoc)
 */
export function asksFor(reply, read, { shell = false } = {}) {
  const { kind } = parseReply(reply);

  if(kind === 'done') return [];
  if(kind || TRIED_BLOCK.test(reply)) return takeReply(reply, read);

  const script = shell ? shellBlock(reply) : null;

  return script ? ['shell block:', ...script.split('\n').slice(0, 10)] : [];
}
