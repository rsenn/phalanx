/* tandem-loop: planner, worker, reviewer, round and round until the goal is done.
 *
 * ```js
 * const r = await runTandem({ goal, planner, reviewer, runWorker });
 * // { done: true, tasks: [{ id, goal, ok, written, gate, stop, report }], why: '' }
 * ```
 *
 *   string    goal       what the user wants
 *   object    planner    { ask(prompt, ms) => reply }: one bounded prompt per call, or DONE
 *   object    reviewer   { ask(prompt, ms) }, optional: watches every worker run
 *   Function  runWorker  (spec, watch) => { report, messages } in a fresh conversation
 *
 *   returns  { done, tasks, why }: done false hands back to the user, why says why
 */
import { parseBoundedPrompt, MAX_TOKEN_CAP } from './bounded-prompt.js';
import { gateResult, parseChange, writtenPaths } from './critique.js';
import { makeWatch } from './watch.js';
import { unbacked } from './hallucination.js';

const clip = (v, n) => String(v ?? '').slice(0, n);
const PLAN_MS = 300000; /* a local model loads and writes slowly */

/** what the planner is asked for the next bounded prompt; `errors`: why its last answer was refused */
export function planPrompt(goal, tasks, errors = [], lessons = []) {
  return [
    'You plan work for a worker model. Only the worker has tools. It sees nothing but your prompt: name exact files, functions and anchors.',
    `GOAL: ${clip(goal, 2000)}`,
    ...tasks.map(t =>
      [
        `TASK ${t.id} ${t.ok ? 'DONE' : 'FAILED'}: ${clip(t.goal, 200)}`,
        `  written: ${t.written.join(', ') || '(nothing)'}${t.gate === null ? '' : `, gate ${t.gate ? 'passed' : 'failed'}`}${t.stop ? `, stopped by the reviewer: ${clip(t.stop, 200)}` : ''}`,
        ...(t.amendments.length ? [`  the reviewer amended it: ${clip(t.amendments.join('; '), 400)}`] : []),
        ...(t.unbacked?.length ? [`  its report is not backed by the log: ${clip(t.unbacked.join('; '), 400)}`] : []),
        `  report: ${clip(t.report, 600)}`,
      ].join('\n'),
    ),
    ...(lessons.length ? [`LESSONS about this worker, follow them: ${clip(lessons.join('; '), 1200)}`] : []),
    ...(errors.length ? [`Your last answer was refused: ${errors.join('; ')}`] : []),
    `Answer with the next small task as one JSON object: {"id","goal","files":[paths it may write],"create":[new files],"tools":["read_file","edit_file","write_file","grep","run_command",...],"gate":"command that exits 0 when done","tokenCap":100000..${MAX_TOKEN_CAP},"notes"}. The harness runs the gate itself; it must really test the change. Without a gate set "review": true.`,
    'When the goal is reached answer only: DONE',
  ].join('\n');
}

/* the reviewer's say on a prompt before the worker gets it */
export function specPrompt(goal, spec, lessons = []) {
  return [
    'You review the task a planner wrote for a worker model, before the worker gets it. The worker sees nothing else.',
    `GOAL: ${clip(goal, 1000)}`,
    `TASK: ${clip(JSON.stringify(spec), 2000)}`,
    ...(lessons.length ? [`LESSONS about this worker: ${clip(lessons.join('; '), 800)}`] : []),
    'Answer OK when it is clear, small and its gate really tests it. Otherwise answer with the whole corrected JSON object.',
  ].join('\n');
}

/* what to remember after a task */
export function lessonPrompt(task) {
  return [
    'You reviewed a worker model on one task. In ONE line of at most 200 characters, say what the next task prompt',
    'for this worker should do differently. If nothing, answer: NONE.',
    `task: ${clip(task.goal, 300)}`,
    `result: ${task.ok ? 'done' : 'failed'}${task.gate === null ? '' : `, gate ${task.gate ? 'passed' : 'failed'}`}${task.stop ? `, stopped: ${clip(task.stop, 200)}` : ''}`,
    ...(task.unbacked?.length ? [`not backed by the log: ${clip(task.unbacked.join('; '), 400)}`] : []),
    `report: ${clip(task.report, 600)}`,
  ].join('\n');
}

export async function runTandem({ goal, planner, reviewer = null, lessons = null, runWorker, exists, maxTasks = 8, maxFailures = 3, maxRefused = 3, stopped = () => false, onState = () => {} }) {
  const tasks = [];
  const end = (done, why = '') => (onState({ role: null, tasks }), { done, tasks, why });
  let failures = 0;

  while(tasks.length < maxTasks) {
    let spec = null;
    let errors = [];

    for(let n = 0; !spec; n++) {
      if(stopped()) return end(false, 'stopped by the user');
      if(n >= maxRefused) return end(false, `the planner gave no usable task: ${errors.join('; ')}`);

      onState({ role: 'planner', tasks });
      const reply = await planner.ask(planPrompt(goal, tasks, errors, lessons?.list() ?? []), PLAN_MS);
      if(/^\s*DONE\b/.test(reply)) return end(true);

      const parsed = parseBoundedPrompt(reply, { exists });
      if(parsed.ok) spec = parsed.spec;
      else errors = reply.trim() ? parsed.errors : [`no answer${planner.lastError ? `: ${planner.lastError}` : ""}`];
    }

    if(stopped()) return end(false, 'stopped by the user');

    /* an amended prompt goes through the same checks, a bad one is dropped */
    let amended = false;
    if(reviewer) {
      onState({ role: 'reviewer', tasks, spec });
      const parsed = parseBoundedPrompt(await reviewer.ask(specPrompt(goal, spec, lessons?.list() ?? []), PLAN_MS), { exists });
      if(parsed.ok) [spec, amended] = [parsed.spec, true];
    }

    const watch = makeWatch({ spec, reviewer });
    onState({ role: 'worker', tasks, spec, watch, amended });
    const { report = '', messages = [] } = await runWorker(spec, watch);
    const gate = gateResult(messages, 0, spec.gate);
    const findings = unbacked({ report, messages, spec, exists });
    const empty = findings.includes('claims a change, nothing was written');
    const ok = !watch.stop && (spec.gate ? gate === true : !empty);

    tasks.push({ id: spec.id, goal: spec.goal, ok, written: writtenPaths(messages), gate, stop: watch.stop, amendments: watch.amendments, unbacked: findings, report });
    failures = ok ? 0 : failures + 1;
    if(reviewer && lessons) lessons.add(parseChange(await reviewer.ask(lessonPrompt(tasks.at(-1)), PLAN_MS)));
    if(failures >= maxFailures) return end(false, `${failures} tasks in a row failed`);
  }

  return end(false, `the limit of ${maxTasks} tasks was reached`);
}
