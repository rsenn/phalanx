import { note } from '../look.js';
import { runtime } from '../session/runtime.js';
import { runPromptTurn } from '../agent/turn.js';
import { isAssistant } from '../data/message.js';

/* the line a reply ends the goal with */
export const GOAL_MET = /^\W*GOAL MET\W*$/m;

/* turns a goal gets, and how often the same reply in a row means it is stuck */
export const GOAL_TURNS = 100;
const SAME_REPLIES = 3;

const say = (text, kind) => void console.log(note(text, kind));

const rules = goal => `Goal: ${goal}\nWork until it is met; the harness sends you back after every turn until then. When it is, check that with tools and end your reply with the line GOAL MET. Never write that line otherwise.`;

const lastReply = messages => String(messages.findLast(m => isAssistant(m) && m.content)?.content ?? '');

/* the goal of this run of the harness and how it ended */
let last = null;

/* /goal TEXT: prompts turn after turn until a reply ends with GOAL MET.
 *
 *   string    prompt  the command line
 *   object    client  the chat client
 *   function  turn    runs one prompt, true when it ran to its end
 *
 *   stops too on Esc or /stop, a failed turn, a repeated reply or GOAL_TURNS
 */
export async function cmdGoal(prompt, client, turn = runPromptTurn) {
  const goal = prompt.slice('/goal'.length).trim();

  if(!goal) return say(last ? `goal: ${last.goal}\n  ${last.state} after ${last.turns} turns` : 'no goal yet: /goal TEXT');

  last = { goal, turns: 0, state: 'running' };
  const end = (state, kind) => say(`goal ${(last.state = state)} after ${last.turns} turns`, kind);
  let next = rules(goal);
  let reply = null;
  let same = 0;

  while(last.turns < GOAL_TURNS) {
    last.turns++;
    const ran = await turn(next, client);

    if(runtime.stopRequested) return end('stopped', 'warn');
    if(!ran) return end('not met, the turn failed', 'warn');

    const text = lastReply(runtime.agent.messages);

    if(GOAL_MET.test(text)) return end('met', 'ok');
    same = text === reply ? same + 1 : 1;
    reply = text;
    if(same >= SAME_REPLIES) return end(`not met, the same reply ${SAME_REPLIES} times`, 'warn');

    /* `continue:` keeps it one task with the first turn */
    next = `continue: the goal is not met yet.\n${rules(goal)}`;
  }

  end('not met, out of turns', 'warn');
}
