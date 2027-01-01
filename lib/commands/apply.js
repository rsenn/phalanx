/**
 * apply: `/apply DIR|TASK-FILE` and its detection in a typed request (doc/33_APPLY.md).
 *
 * ```js
 * await cmdApply('/apply handoff/x', client);
 * const line = await applyFirst('Read handoff/x/prompt.txt and follow it.');
 * // null: the script did everything; else the line for the model, with what failed
 * ```
 */
import { loadFile } from 'std';
import { stat } from 'quickjs:os';
import { runtime } from '../session/runtime.js';
import { approve } from '../agent/approvals.js';
import { runPromptTurn } from '../agent/turn.js';
import { underRoot } from '../agent/state.js';
import { destructiveGit } from '../agent/git-guard.js';
import { runCommand } from '../run-command.js';
import { note, patchDiff } from '../look.js';
import { recordChange } from '../session/changes-store.js';
import { openQueue, planCommands, applyQueue } from '../apply/apply-run.js';
import { isoDate } from '../apply/apply-block.js';

const NAMED = /^(?:(?:execute|read|follow|run|resume|do)\b.*?)?@?([^\s@'"]*(?:prompt\.txt|\btask[\w.-]*\.(?:md|txt)))\b/i;

const tail = (text, n = 6000) => (text.length > n ? `...\n${text.slice(-n)}` : text);

/* the handoff a path names: the directory or its prompt.txt for the queue, a task file for that one */
function handoffAt(path) {
  const full = underRoot(runtime.opts.root, path.replace(/\/+$/, ''));
  const dir = (stat(full)[0]?.mode & 0o170000) === 0o040000 ? full : full.replace(/\/[^/]*$/, '');
  const name = full.slice(dir.length + 1);
  return loadFile(`${dir}/status.md`) === null ? null : { dir, only: name.startsWith('task') ? name : null };
}

/* the script's writes go to the changes pane, one entry per file */
function showChanges(unified) {
  for(const { path, diff } of patchDiff(unified)) recordChange({ title: `apply ${path}`, diff, at: Date.now() });
  if(runtime.split?.mode === 'diff') runtime.tui?.drawPane();
}

/* runs the scripted tasks; null when none ran (no block, or declined) */
async function apply({ dir, only }) {
  let queue;

  try {
    queue = openQueue(dir, only);
  } catch(e) {
    return void console.log(note(e.message, 'warn'));
  }

  if(!queue.tasks.length) return null;

  const plan = planCommands(queue).join('\n');
  const refused = destructiveGit(queue.tasks.flatMap(t => t.block.steps.map(s => s.run)).join('\n'));
  if(refused) return void console.log(note(`not run: ${refused}`, 'warn'));

  const names = queue.tasks.map(t => t.id).join(' ');
  if(!(await approve('apply', `scripted tasks: ${names}`, plan, 'Run these without the model?', ['Yes', 'Yes, whole session', 'No']))) return null;

  return applyQueue(queue, {
    run: runCommand,
    log: line => console.log(note(line)),
    changed: showChanges,
    date: isoDate(),
    scratch: runtime.scratchPadDir,
    isStopped: () => runtime.stopRequested,
  });
}

const handover = ({ done, failed, rest }) =>
  [
    done.length && `The harness applied these handoff tasks by script and marked them done: ${done.join(', ')}.`,
    failed && `Task ${failed.id} failed in the script at: ${failed.what}\nFinish it by its task file (look at git status first) or mark it blocked. Output:\n\n${tail(failed.output)}`,
    `Left in the queue: ${rest.join(', ')}.`,
  ]
    .filter(Boolean)
    .join('\n\n');

/* after a run: what the model gets, null when nothing is left or the user stopped */
function followUp(result, request) {
  if(runtime.stopRequested) return null;
  if(!result.failed && !result.rest.length) return void console.log(note(`all tasks done: ${result.done.join(', ')}`)) ?? null;
  return `${request}\n\n${handover(result)}`;
}

export async function applyFirst(line) {
  const path = line.match(NAMED)?.[1];
  const at = path && handoffAt(path);
  if(!at) return line;

  const result = await apply(at);
  return result ? followUp(result, line) : line;
}

export async function cmdApply(prompt, client) {
  const arg = prompt.slice('/apply'.length).trim().replace(/^@/, '');
  const at = arg && handoffAt(arg);
  if(!at) return void console.log(note('/apply DIR|TASK-FILE: a handoff directory with status.md', 'warn'));

  const result = await apply(at);
  if(!result) return void console.log(note('nothing ran: no task with a handoff block is next, or declined'));

  const next = followUp(result, at.only ? `execute ${at.dir}/${at.only}` : `Read ${at.dir}/prompt.txt and follow it.`);
  if(next) await runPromptTurn(next, client);
}
