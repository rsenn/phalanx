/**
 * shell-events: what the model is told when background shells end.
 *
 * ```js
 * const text = formatShellEvents(bgShells.takeEvents());
 * messages.push({ role: 'user', content: text });         // the next turn's context
 * ```
 *
 * One event is a short block (id, command, state, exit code, elapsed, log path, tail lines); several that piled
 * up during a long turn are one message "N background shells exited:" with the tails cut to a total cap.
 * The model reads `logPath` with read_file for more.
 */

import { runtime } from '../session/runtime.js';
import { userMessage } from '../data/message.js';

const MAX_COMMAND = 200;

const secs = ms => `${(ms / 1000).toFixed(1)} s`;
const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

const VERB = { exited: 'exited', killed: 'was stopped before it finished', failed: 'did not run to completion' };

/* one event as lines; `tail` is how many tail lines to keep */
function block(e, tail) {
  const code = e.exitCode === null ? 'none' : String(e.exitCode);
  const lines = e.tail.slice(-tail);

  return [
    `- ${e.id}: ${clip(e.command, MAX_COMMAND)}`,
    `  state ${e.state}${e.reason ? ` (${e.reason})` : ''}, exit code ${code}, ${secs(e.elapsedMs)}`,
    ...(e.logPath ? [`  log: ${e.logPath}`] : []),
    ...(lines.length ? [`  last ${lines.length} line${lines.length === 1 ? '' : 's'}:`, ...lines.map(l => `    ${clip(l, 200)}`)] : ['  (no output)']),
  ];
}

/**
 * the user-role text for `events`
 *
 *   Array   events  shell-exit events, in exit order
 *   object  opts    tailLines per event (default 15), totalLines over all of them (default 60)
 *
 *   returns  the text, '' for no events
 */
export function formatShellEvents(events, { tailLines = 15, totalLines = 60 } = {}) {
  if(!events.length) return '';

  const each = Math.max(2, Math.min(tailLines, Math.floor(totalLines / events.length)));
  const head =
    events.length === 1
      ? `[harness] background shell ${events[0].id} ${VERB[events[0].state] ?? events[0].state}:`
      : `[harness] ${events.length} background shells exited:`;

  return [head, ...events.flatMap(e => block(e, each)), '(read the log file with read_file for more; run_command background: true starts another)'].join('\n');
}

/**
 * puts the pending exit events of `shells` into the conversation as one user message; true when it added one
 *
 *   Array   messages  the conversation
 *   object  shells    a BackgroundShells
 */
export function deliverShellEvents(messages, shells) {
  const events = shells.takeEvents();
  if(!events.length) return false;

  const content = formatShellEvents(events);

  runtime.checkState?.report(content); // a check that ran in the background
  messages.push(userMessage(content, { request: '', shellExit: events.map(e => e.id) }));
  return true;
}

/** the status-bar text: '2 bg', '' when none is active */
export function shellsStatus(shells) {
  const n = shells.active('bg').length;
  return n ? `${n} bg` : '';
}

/**
 * the answer of wait_background: one block per job, a still-running one marked
 *
 *   formatWait([{ id: 'bg-1', state: 'exited', exitCode: 0, ... }])
 */
export function formatWait(rows) {
  const blocks = rows.map(r =>
    r.state === 'unknown'
      ? [`- ${r.id}: no such background shell`]
      : r.timedOut
        ? [`- ${r.id}: ${clip(r.command, MAX_COMMAND)}`, `  STILL RUNNING after ${secs(r.elapsedMs)} (wait timed out)`, `  log: ${r.logPath}`, ...(r.tail.length ? ['  last lines so far:', ...r.tail.slice(-8).map(l => `    ${clip(l, 200)}`)] : [])]
        : block({ ...r, exitCode: r.exitCode ?? null }, Math.max(2, Math.floor(60 / rows.length))),
  );

  return blocks.flat().join('\n');
}
