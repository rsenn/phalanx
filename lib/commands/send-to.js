/* send-to: to=TARGET on a generating command sends what it made to a model.
 *
 * ```js
 * await sendResult('*', client, () => cmdReport('/report', client));
 * ```
 *
 * | TARGET    | who gets it                           |
 * | --------- | ------------------------------------- |
 * | main, @   | the session's model, as a prompt turn |
 * | *         | the session's model, then every agent |
 * | any other | that agent, as /say ID does           |
 *
 * the command returns its text, or nothing when it made none
 */
import { allAgents, knownAgent, sayTo } from '../planner/command.js';
import { runPromptTurn } from '../agent/turn.js';
import { resetJournal } from '../agent/file-edit.js';
import { runtime } from '../session/runtime.js';
import { note } from '../look.js';

/* the commands that take to=TARGET */
export const SENDS = ['brief', 'export', 'handoff', 'report', 'triage'];

const MAIN = ['main', '@'];

/* does the target include the session's model */
export const reachesMain = to => to === '*' || MAIN.includes(to);

/* the names a target stands for, 'main' for the session's model */
export const targetsOf = (to, agents = allAgents) => (to === '*' ? ['main', ...agents()] : MAIN.includes(to) ? ['main'] : [to]);

/* the session's model gets the text as a prompt of its own */
async function askMain(text, client, { brief = false } = {}) {
  resetJournal();
  await runPromptTurn(brief ? `Background about the project, not a task: say in one sentence that you have it.\n\n${text}` : text, client);
}

/* run the command once and send its result to each target, until Esc; an
 * unknown id stops before the work. what /brief made is background for its
 * reader, the others are its goal
 */
export async function sendResult(to, client, make, { cmd = '', say = sayTo, ask = askMain, agents = allAgents } = {}) {
  if(!reachesMain(to) && !knownAgent(to)) return void console.log(note(`to=${to}: no agent ${to}; open one with /agent MODEL, /agent list shows them`, 'warn'));

  const text = await make();

  if(!text) return void console.log(note(`to=${to}: nothing to send`, 'warn'));

  const how = { brief: cmd === 'brief' };

  for(const id of targetsOf(to, agents)) {
    if(id === 'main') await ask(text, client, how);
    else await say(id, text, client, how);
    if(runtime.stopRequested) break;
  }
}
