/**
 * /task: a job the harness judges, not the model
 * (doc/17_ARCHITECTURE.md "Checked or not, tasks, /ledger").
 *
 *   /task                            the current task and its check state
 *   /task run FILE check=CMD       do the job in FILE; CMD decides
 *   /task check                      run the current task's CMD again
 *
 * FILE is renamed `FILE.done` only when CMD exits 0. A failure goes back
 * to the model twice. Without `check=` nothing is renamed.
 */
import { usageOf } from './declared.js';
import { note } from '../look.js';
import { fileMode } from '../match.js';
import { rename } from 'quickjs:os';
import { runtime } from '../session/runtime.js';
import { runCommand } from '../run-command.js';
import { logTurn } from '../session/persist.js';
import { underRoot } from '../agent/state.js';
import { gateFault } from '../agent/bounded-prompt.js';
import { checkLabel } from '../agent/check-state.js';
import { beginGatedTask, currentTask } from '../session/task.js';
import { runPromptTurn } from '../agent/turn.js';

const RETRIES = 2;
const TAIL = 2000;
const GATE_TIMEOUT_MS = 10 * 60e3;
const USAGE = usageOf('/task');

const say = (text, kind) => void console.log(note(text, kind));
const stopped = () => !!(runtime.stopRequested || runtime.repl?.abortSource);

/** `run FILE check=CMD` as { file, gate }, null when it is not that */
export const parseRun = arg => {
  const m = /^run\s+(\S+)(?:\s+check=(.+))?$/s.exec(arg);
  return m ? { file: m[1], gate: m[2]?.trim().replace(/^(['"])((?:(?!\1).)*)\1$/s, '$2') ?? '' } : null;
};

/* runs the gate; on exit 0 the job file is renamed. { status, output } */
async function judge(task, client) {
  const { opts } = runtime;

  say(`check: ${task.gate}`);
  const { output, status } = await runCommand(task.gate, { cwd: opts.root, timeoutMs: GATE_TIMEOUT_MS, pipefail: true, isStopped: () => runtime.stopRequested });

  runtime.checkState?.judged(task.gate, status);
  /* the turn rows are written already: this one gives the task its verdict */
  logTurn(client, runtime.usageSession, { type: 'gate', at: Date.now(), taskId: task.id, cmd: task.gate.slice(0, 200), exit: status });
  if(status !== 0) return { status, output };

  const from = underRoot(opts.root, task.job);
  const to = `${from}.done`;

  if(fileMode(to) !== 0) say(`check passed, ${task.job}.done is there already: ${task.job} left as it is`, 'warn');
  else if(rename(from, to) !== 0) say(`check passed, but ${task.job} could not be renamed`, 'warn');
  else say(`check passed: ${task.job} -> ${task.job}.done`, 'ok');

  task.done = true;
  return { status, output };
}

export async function cmdTask(prompt, client) {
  const { opts, saveSession } = runtime;
  const arg = prompt.slice('/task'.length).trim();
  const task = currentTask();

  if(!arg) {
    if(!task) return say('no task yet: the next prompt starts one');

    const snap = runtime.checkState?.snapshot();
    return say(`task ${task.id}: ${task.prompt}\n  check: ${task.gate || 'none given'}\n  state: ${(snap && checkLabel(snap)) || 'no code changed'}${task.done ? ', done' : ''}`);
  }

  if(arg === 'check') {
    if(!task?.gate) return say('this task has no check command (/task run FILE check=CMD)', 'warn');

    const { status, output } = await judge(task, client);
    if(status !== 0) say(`check failed (exit ${status})\n${output.slice(-TAIL)}`, 'warn');
    return saveSession();
  }

  const run = parseRun(arg);
  if(!run) return say(USAGE, 'warn');

  const { file, gate } = run;

  if(fileMode(underRoot(opts.root, file)) === 0) return say(`no such file: ${file}`, 'warn');
  if(fileMode(underRoot(opts.root, `${file}.done`)) !== 0) return say(`${file}.done exists already: rename or remove it first`, 'warn');
  if(gateFault(gate)) return say(`check=: ${gateFault(gate)}`, 'warn');

  if(!gate) {
    say('no check=: the job runs, but nothing will mark it done', 'warn');
    return void (await runPromptTurn(`execute the task in @${file}. Do not rename it.`, client));
  }

  const job = beginGatedTask(file, gate);
  let next = `execute the task in @${file}. Do not rename it: the harness runs \`${gate}\` after your turn and marks it done.`;

  for(let attempt = 0; attempt <= RETRIES; attempt++) {
    /* a retry carries the check's output: too long to read as a `continue` */
    runtime.task = job;
    job.pending = true;
    if(!(await runPromptTurn(next, client)) || stopped()) return say(`${file} is not marked done: the turn did not finish (/task check runs the check)`, 'warn');

    const { status, output } = await judge(job, client);

    if(status === 0) return saveSession();
    say(`check failed (exit ${status})`, 'warn');
    next = `continue: the check \`${gate}\` failed with exit ${status}. Fix the cause; do not rename ${file}. Its output ends:\n${output.slice(-TAIL)}`;
  }

  say(`${file} is not marked done after ${RETRIES + 1} tries`, 'warn');
  saveSession();
}

/* /done and /failed: the user's own verdict on the last task, which the
 * ledger takes over any check's */
export function cmdOutcome(prompt) {
  const verdict = prompt.slice(1).trim();
  const task = currentTask();

  if(!task || !runtime.usageSession) return void console.log(note(`/${verdict}: there is no task to mark`, 'warn'));
  logTurn(runtime.client, runtime.usageSession, { type: 'outcome', at: Date.now(), taskId: task.id, verdict });
  console.log(note(`marked ${verdict}: ${String(task.prompt).replace(/\s+/g, ' ').slice(0, 60)} (/ledger counts it so)`, 'ok'));
}
