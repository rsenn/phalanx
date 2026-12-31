/* the report of the running session: what /report, /agent's report:, /handoff
 * and /brief report are made from (doc/26_REPORT.md).
 */
import { buildReport, turnsHolding } from './report.js';
import { readTurns } from './persist.js';
import { sessionName } from './session-name.js';
import { runtime } from './runtime.js';

/* sessionReport: the report of the last `last` turns, Infinity: all.
 *
 * ```js
 * const text = workRecord(sessionReport({ last: Infinity }));
 * ```
 */
export function sessionReport({ last = 1, messages = runtime.agent.messages.slice(runtime.agent.baseMessageCount), picked } = {}) {
  let rows = readTurns({ session: runtime.usageSession });

  /* a selection: its turns, without planner runs, which have no message */
  if(picked) {
    messages = turnsHolding(messages, picked);
    rows = rows.filter(r => r.type !== 'agent-run');
  }

  return buildReport(messages, { last, rows, session: sessionName(runtime.opts), running: !!runtime.turnRunning });
}
