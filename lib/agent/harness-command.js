/* harness-command: the main model's tool for the agent commands.
 *
 * ```js
 * await proposeCommand('/agent list');     // '[/agent list] ok\nagent-1 ...'
 * await proposeCommand('/review agent-1');  // 'queued: ...'
 * ```
 *
 * a quick command runs at once; another is queued as if typed, and what it
 * reports goes to the model as its next prompt
 */
import { modelFault, optionUsage, parseAgent, parseMonitor } from '../planner/agent-options.js';
import { runtime } from '../session/runtime.js';

const ALLOWED = /^\/(agent|say|review|planner|monitor)(?=\s|$)/;

/* the lines the model queued, not answered yet */
runtime.modelLines = new Set();

/* they only read, close or reconfigure, so their answer can be the tool result */
const QUICK = /^\/(?:agent\s+(?:list|show|close|set)(?=\s|$)|(?:agent\s+)?monitor$)/;
const REPLY_CHARS = 6000;

/* keeps a line of what a command says, while one of the model's runs */
export function commandNote(text, look) {
  runtime.commandNotes?.push({ text: String(text), failed: look === 'warn' });
}

/* what the model reads: '[/agent list] ok\nagent-1 ...', the end kept */
function answer(line, notes) {
  const text = notes.map(n => n.text).join('\n') || '(no output)';

  return `[${line}] ${notes.some(n => n.failed) ? 'failed' : 'ok'}\n${text.length > REPLY_CHARS ? `...\n${text.slice(-REPLY_CHARS)}` : text}`;
}

/* run(), with its commandNote()s gathered into `notes` */
async function noting(notes, run) {
  const outer = runtime.commandNotes;

  runtime.commandNotes = notes;
  try {
    return await run();
  } catch(e) {
    commandNote(e.message, 'warn');
    throw e;
  } finally {
    runtime.commandNotes = outer;
  }
}

/* runs a queued line; if the model asked for it, queues its answer.
 *
 *   string    line  as it was queued
 *   function  run   runs it
 */
export async function withReply(line, run) {
  if(!runtime.modelLines.delete(line)) return await run();

  const notes = [];

  try {
    return await noting(notes, run);
  } finally {
    if(!runtime.stopRequested) runtime.repl.restoreQueue([answer(line, notes)]);
  }
}

async function runAgentCommand(line) {
  const { cmdAgent, cmdMonitor } = await import('../planner/command.js');

  await (line.startsWith('/monitor') ? cmdMonitor : cmdAgent)(line, runtime.client);
}

const USAGE = () => `usage: /agent MODEL [name=value ...] | /agent list|show ID|close ID|set ID name=value | /say ID TEXT | /monitor [ID [on|off]]\noptions: ${optionUsage()}`;

/* what is wrong with the words of an /agent or /monitor line, or '' */
function syntaxFault(command) {
  const [, name, args] = /^\/(\w+)\s*([\s\S]*)$/.exec(command);

  if(name === 'monitor') return parseMonitor(args).errors.join('; ');
  if(name !== 'agent') return '';

  const r = parseAgent(args);

  if(r.action === 'dialog') return 'name a model or a subcommand';
  if(r.action === 'start' && r.model.startsWith('bridge:')) return r.errors.concat(modelFault(r.model) || []).join('; ');
  return r.errors.join('; ');
}

/* why `command` is not run, or '' */
function refusal(command, agents) {
  if(/[\r\n]/.test(command)) return 'one command line per call';
  if(!ALLOWED.test(command)) return 'only /agent, /say, /review, /planner and /monitor';
  if(/^\/agent\s+delete\b/.test(command)) return '/agent delete removes the web chat, only the user types it';
  const fault = syntaxFault(command);

  if(fault) return `${fault}\n${USAGE()}`;
  if(/^\/agent\s+(?:say|set|show|close|monitor|replay)\b|^\/say\b/.test(command)) return '';

  const model = /\sbridge:[\w-]+/.exec(command)?.[0].trim(),
    holder = model && [...(agents ?? [])].find(([, a]) => a.model === model)?.[0];

  return holder ? `${holder} already uses ${model}: name ${holder} instead, or /agent close ${holder} first` : '';
}

/* ask the user, then queue the command.
 *
 *   string  command  one slash command line
 *
 *   function  now   runs a quick command, replaced by tests
 *
 *   returns  the tool result for the model
 */
export async function proposeCommand(command, now = runAgentCommand) {
  const line = String(command ?? '').trim(),
    why = refusal(line, runtime.planners);

  if(why) return `error: ${why}`;
  if(!runtime.repl?.choose) return 'error: nobody to ask here, the user has to type it';

  if(!(await agreed(line, 'Run this command?'))) return DECLINED;

  if(QUICK.test(line)) {
    const notes = [];

    await noting(notes, () => now(line)).catch(() => {});
    return answer(line, notes);
  }

  runtime.modelLines.add(line);
  runtime.repl.restoreQueue([line]);

  return 'queued: it runs after your turn and its outcome comes to you as the next message. End your turn now.';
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

const DECLINED = '(declined by user - not run)';
const agreed = async (line, question) => (await runtime.repl.choose(question, ['Run it', 'No'], { message: line })) === 0;

/* for a web chat: no answer follows */
async function agree(line, question) {
  if(!(await agreed(line, question))) return DECLINED;

  runtime.repl.restoreQueue([line]);

  return 'queued: it runs after your turn and its output goes to the screen, not to you. End your turn now.';
}
