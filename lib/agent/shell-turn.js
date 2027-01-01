/**
 * shell-turn: the turn that a background shell's exit starts by itself.
 *
 * ```js
 * bgShells.onEnqueue = () => repl.restoreQueue(['/bg --notify']);   // idle: runs now, busy: after the turn
 * await runShellExitTurn(client);                                    // the queued line lands here
 * ```
 *
 * The events become one user message and the tool loop runs on it, as for a typed prompt. When a typed
 * prompt got there first (runPromptTurn delivers pending events before its own message) nothing is left
 * and no turn starts.
 */
import { PrintError } from '../tui/chat-repl.js';
import { repairTurn } from '../failover/turn-repair.js';
import { note } from '../look.js';
import { runtime } from '../session/runtime.js';
import { askUser, forEach } from './approvals.js';
import { runToolLoop } from './tool-loop.js';
import { bgShells } from './state.js';
import { formatShellEvents } from './shell-events.js';
import { userMessage } from '../data/message.js';

/** line queued by the wake-up; /bg --notify is not for typing */
export const WAKE_LINE = '/bg --notify';

/**
 * the idle wake-up: an exit event queues WAKE_LINE on the REPL, once at a time
 *
 *   object  shells  a BackgroundShells
 *   object  repl    restoreQueue(lines): runs a line now when idle, behind the running turn when busy; queue: the waiting lines
 */
export function wakeOnShellExit(shells, repl) {
  shells.onEnqueue = () => {
    /* one wake line waits at a time; a queue that was cleared (Esc ×3, /stop, /queue clear) leaves nothing stuck */
    if(repl.queue.includes(WAKE_LINE)) return;

    repl.restoreQueue([WAKE_LINE]);
  };
}

/**
 * delivers the pending exit events and lets the model react
 *
 *   object  client  the chat client
 *
 *   returns  true when a turn ran
 */
export async function runShellExitTurn(client) {
  const { agent, confirmRun, opts, saveSession } = runtime;
  const events = bgShells.takeEvents();
  if(!events.length) return false;

  runtime.stopRequested = false;
  const text = formatShellEvents(events);
  /* request '' : not a task, so the edit checks and nudges of the loop leave this turn alone */
  const turnMsg = userMessage(text, { request: '', shellExit: events.map(e => e.id) });

  console.log(note(`${events.length === 1 ? `background shell ${events[0].id} ${events[0].state}` : `${events.length} background shells ended`}: telling the model`, 'info'));
  agent.log.prompt(text, []);
  agent.messages.push(turnMsg);

  try {
    await runToolLoop(client, agent.messages, opts, agent.log, confirmRun, askUser, agent.abortRef, forEach);
  } catch(e) {
    PrintError(e);
    repairTurn(agent.messages, turnMsg, { sideEffects: true, reason: e.message });
  }

  saveSession();
  return true;
}
