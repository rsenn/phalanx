/* the report of the running session: what /report, /agent's report:, /handoff
 * and /brief report are made from (doc/26_REPORT.md).
 */
import { buildReport } from './report.js';
import { readTurns } from './persist.js';
import { sessionName } from './session-name.js';
import { runtime } from './runtime.js';

/* sessionReport: the report of the last `last` turns, Infinity: all.
 *
 * ```js
 * const text = workRecord(sessionReport({ last: Infinity }));
 * ```
 */
export function sessionReport({ last = 1, messages = runtime.agent.messages.slice(runtime.agent.baseMessageCount) } = {}) {
  const rows = readTurns({ session: runtime.usageSession });

  return buildReport(messages, { last, rows, session: sessionName(runtime.opts), running: !!runtime.turnRunning });
}
