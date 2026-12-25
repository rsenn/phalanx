/**
 * task: one job from its prompt to the last `continue` after it
 * (doc/17_ARCHITECTURE.md "Checked or not, tasks, /ledger").
 *
 * ```js
 * beginTask('fix the parser');   // runtime.task = { id: 'm1k2-4f', ... }
 * beginTask('continue');         // the same task, the same check state
 * ```
 *
 * The task and its check state are kept in the session's state.json, so a
 * restart goes on with them.
 */
import { runtime } from './runtime.js';
import { loadSessionState } from './session-cache.js';
import { createCheckState } from '../agent/check-state.js';
import { isBareContinue, taskFileOf } from '../agent/loop-control.js';
import { shellIsShish } from '../run-command.js';

const GOES_ON = /^\s*(continue|go on|go ahead|proceed|carry on|keep going|yes\b|y$|ok\b|okay\b|do it|please do|next\b|retry|try again|again$|\d+$)/i;
const CORRECTS = /^\s*(no\b[,. !]|wrong|you (didn|haven|did not|have not|forgot|broke|missed)|that'?s (not|wrong)|still\b|it (still|doesn|does not))/i;

/** true when the prompt goes on with the task before it */
export const continuesTask = prompt => {
  const text = String(prompt ?? '').trim();

  return isBareContinue(text) || text.length < 4 || (text.length < 200 && (GOES_ON.test(text) || CORRECTS.test(text)));
};

const tracker = saved => createCheckState({ pipefail: shellIsShish(), saved });

/* the task of the last run of this session, once; a /clear leaves null */
function restore() {
  if(runtime.task !== undefined || !runtime.cacheKey) return;

  const { check, ...task } = (runtime.cacheKey && loadSessionState(runtime.cacheKey)?.task) || {};

  runtime.task = task.id ? task : null;
  runtime.checkState = tracker(check);
}

/** makes `prompt` the current task, or goes on with the one before it */
export function beginTask(prompt) {
  restore();
  /* `pending`: /task run made the task, this is its first prompt */
  if(runtime.task && (runtime.task.pending || continuesTask(prompt))) {
    delete runtime.task.pending;
    return runtime.task;
  }

  const id = `${Date.now().toString(36)}-${Math.floor(Math.random() * 1296).toString(36)}`;

  runtime.task = { id, startedAt: Date.now(), prompt: String(prompt).slice(0, 200), job: taskFileOf(prompt) };
  runtime.checkState = tracker();
  return runtime.task;
}

/** forgets the task: the conversation it belonged to is gone */
export function endTask() {
  runtime.task = null;
  runtime.checkState = tracker();
}

/** what state.json keeps, undefined while nothing is known */
export const savedTask = () => (runtime.task === undefined ? undefined : runtime.task && { ...runtime.task, check: runtime.checkState?.toJSON() });

/** a task the harness judges: `job` is renamed `job.done` when `gate` exits 0 */
export function beginGatedTask(job, gate) {
  restore();
  endTask();
  runtime.task = { id: `${Date.now().toString(36)}-run`, startedAt: Date.now(), prompt: `run ${job}`, job, gate, pending: true };
  return runtime.task;
}

/** the current task, restored from state.json when nothing ran yet */
export function currentTask() {
  restore();
  return runtime.task;
}
