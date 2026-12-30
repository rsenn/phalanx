/* send-to: to=ID on a generating command sends what it made to that agent.
 *
 * ```js
 * await sendResult('agent-1', client, () => cmdReport('/report', client));
 * ```
 *
 * the command returns its text, or nothing when it made none
 */
import { knownAgent, sayTo } from '../planner/command.js';
import { note } from '../look.js';

/* the commands that take to=ID */
export const SENDS = ['brief', 'export', 'handoff', 'report', 'triage'];

/* run the command and send its result; an unknown id stops before the work.
 * what /brief made is background for the agent, the others are its goal
 */
export async function sendResult(id, client, make, { cmd = '', say = sayTo } = {}) {
  if(!knownAgent(id)) return void console.log(note(`to=${id}: no agent ${id}; open one with /agent MODEL, /agent list shows them`, 'warn'));

  const text = await make();

  if(!text) return void console.log(note(`to=${id}: nothing to send`, 'warn'));
  await say(id, text, client, { brief: cmd === 'brief' });
}
