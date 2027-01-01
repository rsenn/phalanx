/* the report of the running session: what /report, /agent's report:, /handoff
 * and /brief report are made from (doc/26_REPORT.md).
 */
import { loadFile } from 'std';
import { buildReport, turnsHolding } from './report.js';
import { readTurns } from './persist.js';
import { sessionName } from './session-name.js';
import { runtime } from './runtime.js';
import { listSavedSessions, sessionDir } from './session-cache.js';
import { findSession } from '../boot/resume-id.js';
import { stampMessages } from './message-id.js';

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

/* the report of a session as it was saved, running or not.
 *
 *   string  id    its key or name (/sessions)
 *   number  last  turns wanted, Infinity: all
 *
 *   returns  the report, or { error }; the session's files are only read
 */
export function savedReport(id, { last = 1 } = {}) {
  const found = findSession(id, listSavedSessions());
  if(!found) return { error: `no saved session ${id} (/sessions lists them)` };

  let data = null;

  try {
    data = JSON.parse(loadFile(`${sessionDir(found.key)}/session.json`));
  } catch(e) {}

  if(!Array.isArray(data?.messages)) return { error: `${id}: no readable session.json` };

  stampMessages(data.messages, { at: null });

  return buildReport(data.messages.slice(data.baseMessageCount | 0), { last, rows: readTurns({ session: found.key }), session: found.name || found.key });
}
