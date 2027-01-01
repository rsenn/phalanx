/* harness-command: the main model's tool for the agent commands.
 *
 * ```js
 * await proposeCommand('/review bridge:deepseek chat=https://chat.deepseek.com/a/chat/s/be7c');
 * // 'queued: ...'  after the user agreed
 * ```
 *
 * the line is queued as if typed, so it runs when the turn has ended
 */
import { parseAgent } from '../planner/agent-options.js';
import { runtime } from '../session/runtime.js';

const ALLOWED = /^\/(agent|say|review|planner|monitor)(?=\s|$)/;

/* why `command` is not run, or '' */
function refusal(command, agents) {
  if(/[\r\n]/.test(command)) return 'one command line per call';
  if(!ALLOWED.test(command)) return 'only /agent, /say, /review, /planner and /monitor';
  if(/^\/agent\s+delete\b/.test(command)) return '/agent delete removes the web chat, only the user types it';
  if(/^\/agent\s+say\b|^\/say\b/.test(command)) return '';

  const model = /\sbridge:[\w-]+/.exec(command)?.[0].trim(),
    holder = model && [...(agents ?? [])].find(([, a]) => a.model === model)?.[0];

  return holder ? `${holder} already uses ${model}: name ${holder} instead, or /agent close ${holder} first` : '';
}

/* ask the user, then queue the command.
 *
 *   string  command  one slash command line
 *
 *   returns  the tool result for the model
 */
export async function proposeCommand(command) {
  const line = String(command ?? '').trim(),
    why = refusal(line, runtime.planners);

  if(why) return `error: ${why}`;
  if(!runtime.repl?.choose) return 'error: nobody to ask here, the user has to type it';

  return agree(line, 'Run this command?');
}

/* a reviewer chat's `agent` call: /agent for its own model, if the user
 * agrees.
 *
 *   string  model    the chat's own, bridge:SITE or MODEL
 *   string  options  name=value words of /agent; no role= means reviewer
 *
 *   returns  the result for the chat
 */
export async function proposeAgent(model, options) {
  const words = String(options ?? '').trim(),
    role = /(^|\s)role=/.test(words) ? '' : ' role=reviewer',
    line = `/agent ${model}${role}${words ? ` ${words}` : ''}`,
    r = parseAgent(line.slice('/agent '.length));

  if(/[\r\n]/.test(line)) return 'error: options are one line';
  if(/(^|\s)(chat|name)=/.test(words)) return 'error: you reconfigure yourself, chat= and name= stay';
  if(!r.ok || r.action !== 'start' || r.model !== model) return `error: ${r.errors.join('; ') || 'options are name=value words of /agent'}`;
  if(!runtime.repl?.choose) return 'error: nobody to ask here';

  return agree(line, 'The reviewer wants to be set up as an agent. Run this?');
}

async function agree(line, question) {
  const k = await runtime.repl.choose(question, ['Run it', 'No'], { message: line });

  if(k !== 0) return '(declined by user - not run)';

  runtime.repl.restoreQueue([line]);

  return 'queued: it runs after your turn and its output goes to the screen, not to you. End your turn now.';
}
