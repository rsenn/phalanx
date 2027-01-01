/* tandem-run: /tandem run GOAL - runTandem() wired to the session: the role clients, the worker's loop, the lines shown. */
import { renderBoundedPrompt } from './bounded-prompt.js';
import { withReportRequest } from './report-request.js';
import { runTandem } from './tandem-loop.js';
import { lessonStore } from './lessons.js';
import { makeSupervisor, roleClient } from './supervisor-client.js';
import { runToolLoop } from './tool-loop.js';
import { formatSystemPrompt, systemNotes } from './state.js';
import { askUser } from './approvals.js';
import { executeTool } from './tool-requests.js';
import { fileMode } from '../match.js';
import { note } from '../look.js';
import { runtime } from '../session/runtime.js';
import { assistantMessage, systemMessage, userMessage, toolCall, toolResultMessage } from '../data/message.js';

/* goal: the line after `/tandem run`; client: the session's, used when the worker is its model */
export async function tandemRun(goal, client) {
  const { agent, confirmRun, opts, triad } = runtime;
  if(!triad?.architectModel) return void console.log(note('tandem run needs a planner: /tandem worker=M architect=M [supervisor=M]', 'warn'));

  const worker = !triad.workerModel || triad.workerModel === client.model ? client : await roleClient(triad.workerModel, opts);

  const runWorker = async (spec, watch) => {
    const text = renderBoundedPrompt(spec);
    const messages = [systemMessage(`${formatSystemPrompt(opts.root)}${systemNotes(opts.root, worker.model)}`), userMessage(withReportRequest(text, opts, 'workers'), { request: text })];
    const report = await runToolLoop(worker, messages, { ...opts, model: worker.model, watch }, agent.log, confirmRun, askUser, agent.abortRef, null);

    /* the harness runs the gate, the worker need not have run_command; asked like any command */
    if(spec.gate && !watch.stop && opts.mode !== 'plan' && !runtime.stopRequested) {
      const args = { command: spec.gate };
      const output = await executeTool('run_command', args, opts.root, confirmRun, askUser);
      console.log(note(`gate ${spec.gate}: ${String(output).split('\n')[0].slice(0, 120)}`));
      agent.log.toolResults(`run_command(${JSON.stringify(args)})\n${output}`);
      messages.push(assistantMessage('', { toolCalls: [toolCall(`gate-${spec.id}`, 'run_command', args)] }), toolResultMessage({ id: `gate-${spec.id}`, name: 'run_command' }, output));
    }

    return { report, messages };
  };

  let result;

  try {
    result = await runTandem({
      goal,
      planner: makeSupervisor({ model: triad.architectModel, opts, timeoutMs: 300000 }),
      reviewer: runtime.supervisor,
      lessons: lessonStore(worker.model),
      runWorker,
      exists: p => fileMode(`${opts.root}/${p}`) !== 0,
      stopped: () => runtime.stopRequested,
      onState: ({ role, spec, tasks, amended, watch }) => {
        /* what the Status pane's role block shows; tokens and context follow the worker's run */
        runtime.roleState = role && {
          active: role,
          since: Date.now(),
          task: spec ? `${spec.id}: ${spec.goal}` : '',
          get tokens() {
            return watch?.tokens ?? 0;
          },
          get prompt() {
            return watch ? (runtime.statsRef?.last()?.usage?.prompt ?? 0) : 0;
          },
          window: worker.model === client.model ? runtime.ctxWindowNow : 0,
        };
        runtime.tui?.drawPane();
        if(role === 'planner') console.log(note(`planner ${triad.architectModel}: planning task ${tasks.length + 1}`, 'architect'));
        else if(role === 'worker') console.log(note(`worker ${worker.model}: ${spec.id}${amended ? ' (amended by the reviewer)' : ''} - ${spec.goal}`));
      },
    });
  } finally {
    runtime.roleState = null;
    runtime.tui?.drawPane();
  }

  const failed = result.tasks.filter(t => !t.ok).length;
  console.log(note(`tandem ${result.done ? 'done' : `stopped: ${result.why}`} (${result.tasks.length} task${result.tasks.length === 1 ? '' : 's'}${failed ? `, ${failed} failed` : ''})`, result.done ? undefined : 'warn'));
  if(result.tasks.length) agent.messages.push(userMessage(`(tandem run of "${goal}": ${result.done ? 'done' : result.why}; ${result.tasks.map(t => `${t.id} ${t.ok ? 'ok' : 'failed'}, wrote ${t.written.join(' ') || 'nothing'}`).join('; ')})`));
}
