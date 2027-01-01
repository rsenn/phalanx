/* sync: how far an agent has seen the session (doc/38_AGENT-SYNC.md)
 *
 * ```js
 * const mark = markOf(messages);            // { msg: 41, at: 1798... }
 * messagesSince(messages, mark).length;     // 0, later 2, ...
 * behindLine(160);                          // '» 160 messages came in ...'
 * ```
 *
 * pure but for the numbering of new messages
 */
import { stampMessages } from '../session/message-id.js';
import { isSystem } from '../data/message.js';

/* the mark of an agent that has seen all of `messages`, null for none */
export function markOf(messages) {
  stampMessages(messages);

  const last = messages.findLast(m => !isSystem(m));

  return last ? { msg: last.id, at: last.at ?? Date.now() } : null;
}

/* the messages after `mark`, all of them for a null one */
export function messagesSince(messages, mark) {
  stampMessages(messages);

  const all = messages.filter(m => !isSystem(m));
  if(!mark) return all;

  /* a cleared context numbers from the start again: then the times tell */
  const numbered = all.some(m => m.id >= mark.msg);

  return all.filter(m => (numbered ? m.id > mark.msg : m.at > mark.at));
}

/* the mark at time `at`, null when no message is that old */
export function markAt(messages, at) {
  stampMessages(messages);

  const last = messages.findLast(m => !isSystem(m) && m.at <= at);

  return last ? { msg: last.id, at } : null;
}

/* when the agent `id` last answered, from the transcript's JSON lines; null
 * when it never did
 */
export function lastReplyAt(transcript, id) {
  const reply = new RegExp(`^\\s*${id} ◀━━ planner`);
  const lines = String(transcript ?? '').split('\n');

  for(let i = lines.length - 1; i >= 0; i--) {
    if(!lines[i].includes(`${id} ◀`) && !lines[i].includes('\\u25c0')) continue;

    try {
      const row = JSON.parse(lines[i]);

      if(reply.test(String(row.text).replace(/\x1b\[[0-9;]*m/g, ''))) return row.at;
    } catch(e) {}
  }

  return null;
}

const count = n => `${n} message${n === 1 ? '' : 's'}`;

/* what an agent is told first when it missed `n` messages */
export const behindLine = n => `» ${count(n)} came in to this session since your last exchange with it; you have not seen them.`;

/* the state of one agent, as shown: '' never synced is spelled out */
export const syncText = behind => (behind === null ? 'never synced' : behind ? `${count(behind)} behind` : 'in sync');

/* the recap of `report` (turnReport of the missed messages), cut to
 * `budget` characters from the start
 */
export function recapText(report, n, budget) {
  if(!report) return '';

  const cut = report.length - budget,
    head = `» Recap: ${count(n)} of the session you have not seen${cut > 0 ? `; the first ${cut} characters are left out` : ''}.`,
    at = report.indexOf('\n\n', report.indexOf('\n\n') + 2),
    rules = at < 0 ? report : report.slice(0, at),
    body = at < 0 ? '' : report.slice(at + 2);

  return `${head}\n\n${rules}\n\n${cut > 0 ? body.slice(cut) : body}`;
}
