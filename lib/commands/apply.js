/**
 * apply: `/apply DIR|TASK-FILE`, `/apply PASTE` (JSON tool calls, a shell script) and the
 * detection of a handoff in a typed request (doc/33_APPLY.md).
 *
 * ```js
 * await cmdApply('/apply handoff/x', client);
 * const line = await applyFirst('Read handoff/x/prompt.txt and follow it.');
 * // null: the script did everything; else the line for the model, with what failed
 * ```
 */
import { loadFile, getenv } from 'std';
import { stat } from 'quickjs:os';
import { runtime } from '../session/runtime.js';
import { approve } from '../agent/approvals.js';
import { runPromptTurn } from '../agent/turn.js';
import { underRoot } from '../agent/state.js';
import { destructiveGit } from '../agent/git-guard.js';
import { runCommand } from '../run-command.js';
import { note, patchDiff, numberedDiff } from '../look.js';
import { showPanel } from '../tui/session-ui.js';
import { stripAnsi } from 'terminal';
import { executeTool } from '../agent/tool-requests.js';
import { writablePath, writeFile, resetJournal } from '../agent/file-edit.js';
import { pasteCalls } from '../apply/paste-calls.js';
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

const WRITES = new Set(['write_file', 'edit_file', 'insert_above', 'replace_declaration']);

const dryrunPath = () => {
  const path = getenv('PHALANX_DRYRUN') ?? `${getenv('HOME')}/Sources/shish/tools/dryrun.js`;
  return loadFile(path) === null ? null : path;
};

/* a call as it is shown before and recorded after: a write over a file is a diff against it */
function callDiff({ name, args }) {
  if(name === 'run_command') return String(args.command);

  const old = args.path === undefined ? null : loadFile(underRoot(runtime.opts.root, args.path));
  if(name === 'write_file' && old !== null) return numberedDiff('edit_file', { old_string: old, new_string: args.content }, old, false);
  return numberedDiff(name, args, old ?? '', false) || JSON.stringify(args);
}

/* one call, as a model's; the only difference: write_file may replace a file, its diff was shown */
async function runCall({ name, args }) {
  const { root } = runtime.opts;

  if(name === 'write_file' && typeof args.content === 'string' && loadFile(underRoot(root, args.path ?? '')) !== null) {
    const full = writablePath(args.path, root);
    return full && writeFile(full, args.content) ? `wrote ${args.path}` : `error: cannot write ${args.path}`;
  }

  return executeTool(name, args, root, async () => true, async () => '', undefined, undefined, {});
}

/* pasted calls: shown, asked for once, then executed in order up to the first error */
async function applyPaste(text) {
  let parsed;

  try {
    parsed = await pasteCalls(text, { root: runtime.opts.root, scratch: runtime.scratchPadDir, run: runCommand, dryrun: dryrunPath() });
  } catch(e) {
    return void console.log(note(`/apply: ${e.message}`, 'warn'));
  }

  const { calls, why, skipped } = parsed;
  const refused = destructiveGit(calls.flatMap(c => (c.name === 'run_command' ? c.args.command : [])).join('\n'));
  if(refused) return void console.log(note(`not run: ${refused}`, 'warn'));
  if(why) console.log(note(`one command, as pasted: ${why}`));
  if(skipped.length) console.log(note(`not run, no call in it:\n${tail(skipped.join('\n'), 600)}`));

  return runCalls(calls, `pasted: ${calls.length} call${calls.length > 1 ? 's' : ''}`);
}

/* calls shown, asked for once, run in order up to the first error.
 *
 *   returns  each call with its output, undefined when nothing ran
 */
async function runCalls(calls, title) {
  const head = c => `${c.name} ${c.args.path ?? ''}`.trim();
  const ran = [];
  const detail = calls.map(c => `${head(c)}\n${callDiff(c)}`).join('\n\n');

  if(runtime.tui?.active) showPanel(title, detail, { type: 'warn' });
  else console.log(`${title}\n${stripAnsi(detail)}`);

  /* not approve(): pasted text is never allowed for the session */
  if((await runtime.repl.choose('Run these?', ['Yes', 'No'], { message: title, detail: stripAnsi(detail) })) !== 0) return void console.log(note('nothing ran'));

  resetJournal();

  for(const call of calls) {
    const writes = WRITES.has(call.name);
    const diff = writes ? callDiff(call) : null;
    const output = String(await runCall(call));

    console.log(note(head(call)));
    console.log(output);
    ran.push(`${head(call)}\n${output}`);
    if(/^(error|\(declined)/.test(output)) {
      console.log(note(`stopped at ${head(call)}`, 'warn'));
      break;
    }

    if(writes) {
      recordChange({ title: head(call), diff, at: Date.now() });
      if(runtime.split?.mode === 'diff') runtime.tui?.drawPane();
    }
  }
  return ran.join('\n\n');
}

/* files an agent wrote by here-document, as write_file calls: [{ path, content }] */
export function writeFiles(files, by) {
  return runCalls(
    files.map(({ path, content }) => ({ name: 'write_file', args: { path, content } })),
    `${by} writes ${files.length} file${files.length > 1 ? 's' : ''}`,
  );
}

/* `sending` (to=): the paste's results are returned, and one line is a paste */
export async function cmdApply(prompt, client, sending = false) {
  const text = prompt.slice('/apply'.length).trim();
  if(text.includes('\n') || /^(\{|\[|```|~~~|<)/.test(text) || (sending && text && !handoffAt(text.replace(/^@/, '')))) return applyPaste(text);

  const arg = text.replace(/^@/, '');
  const at = arg && handoffAt(arg);
  if(!at) return void console.log(note('/apply DIR|TASK-FILE: a handoff directory with status.md; or paste JSON tool calls or a shell script', 'warn'));

  const result = await apply(at);
  if(!result) return void console.log(note('nothing ran: no task with a handoff block is next, or declined'));

  const next = followUp(result, at.only ? `execute ${at.dir}/${at.only}` : `Read ${at.dir}/prompt.txt and follow it.`);
  if(next) await runPromptTurn(next, client);
}
