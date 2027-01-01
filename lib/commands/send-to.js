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
 * a command in SENDS returns its text, or nothing when it made none; one
 * that only shows something has what it prints taken (captured()), and that
 * is background for its reader, not a goal
 */
import { allAgents, knownAgent, sayTo } from '../planner/command.js';
import { runPromptTurn } from '../agent/turn.js';
import { resetJournal } from '../agent/file-edit.js';
import { runtime } from '../session/runtime.js';
import { out as stdout } from 'std';
import { stripAnsi } from 'terminal';
import { note } from '../look.js';
import { contentSize, describeContent } from '../content-kind.js';
import { emit } from '../events.js';
import { isMarkdown } from '../tui/markdown.js';

/* the commands that take to=TARGET */
export const SENDS = ['apply', 'brief', 'export', 'handoff', 'report', 'triage'];

/* the commands that only show something; a word after the name that takes
 * free text (a goal, a model's prompt) is no match
 */
const SHOWS = /^\/(?:(?:about|agents|bg|budget|config|context|delegate|diff|env|events|fallback|files|gateway|handoff-model|help|keys|last|ledger|limits|log|model|provider|queue|quota|requests|route|run|sessions|shortcuts|status|tools|uptime|usage)(?=\s|$)|agent list$|(?:goal|supervisor|system)$)/;

export const shows = line => SHOWS.test(line);

/* does the line take to= */
export const takesTo = line => SHOWS.test(line) || SENDS.includes(/^\/([\w-]+)/.exec(line)?.[1]);

/* run, and return what it printed, which is still shown */
export async function captured(run) {
  const { log } = console,
    { puts } = stdout,
    was = runtime.capturing;
  let text = '',
    logging = false;

  console.log = (...args) => {
    text += `${args.join(' ')}\n`;
    logging = true;
    try {
      log.apply(console, args);
    } finally {
      logging = false;
    }
  };
  stdout.puts = s => {
    if(!logging) text += s;
    return puts.call(stdout, s);
  };
  /* a command opens no live panel or pager then, it prints */
  runtime.capturing = true;
  try {
    await run();
  } finally {
    console.log = log;
    stdout.puts = puts;
    runtime.capturing = was;
  }
  return stripAnsi(text).trim();
}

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

/* the format of a text, '' for plain text: 'json', 'diff', 'markdown' or the
 * language most of its lines are in
 */
export function fenceType(text) {
  const { json, code } = describeContent(text);

  if(json) return 'json';

  const lines = text.split('\n').filter(l => l.trim()).length;
  const [lang, n = 0] = Object.entries(code).sort((a, b) => b[1] - a[1])[0] ?? [];
  const most = lang !== 'code' && n * 2 >= lines ? lang : '';

  /* a diff first: its lines can look like markdown lists */
  return most !== 'diff' && isMarkdown(text) ? 'markdown' : (most ?? '');
}

/* what the reader gets: where the text is from and the command line, then the
 * text, fenced with its format when it has one. the fence is longer than any
 * the text holds
 */
export function framed(line, text) {
  const type = fenceType(text),
    fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map(run => run.length + 1))),
    body = type ? `${fence}${type}\n${text}\n${fence}` : text;

  return `Output of a harness command the user ran: ${line}\n\n${body}`;
}

/* run the command once and send its result to each target, until Esc; an
 * unknown id stops before the work. what /brief made or a command showed is
 * background for its reader, the others are its goal
 */
export async function sendResult(to, client, make, { cmd = '', line = cmd, say = sayTo, ask = askMain, agents = allAgents } = {}) {
  if(!reachesMain(to) && !knownAgent(to)) return void console.log(note(`to=${to}: no agent ${to}; open one with /agent MODEL, /agent list shows them`, 'warn'));

  const text = await make();

  if(!text) return void console.log(note(`to=${to}: nothing to send`, 'warn'));

  const how = { brief: cmd === 'brief' || cmd === 'show' },
    message = framed(line, text);

  for(const id of targetsOf(to, agents)) {
    emit('send', `output of ${line} sent to ${id} · ${contentSize(text)}`);
    if(id === 'main') await ask(message, client, how);
    else await say(id, message, client, how);
    if(runtime.stopRequested) break;
  }
}
