/* review-report: what /review tells the reviewer about the session.
 *
 * ```js
 * const files = touchedFiles(agent.messages, root);
 * const text = reviewMessage({ messages, files, patch, check, maxChars: 12000 });
 * ```
 */
import { checkLabel, checkOf } from '../agent/check-state.js';
import { WRITE_TOOLS } from '../agent/modes.js';
import { fitReply } from './fit-reply.js';
import { REVIEWER_START, rulesInForce } from './primed.js';
import { DEFAULT_INCLUDE } from './review-options.js';
import { isAssistant, isToolResult, isUser, hasToolCalls, reasoningOf, toolCallsOf } from '../data/message.js';

const one = (text, n) => {
  const s = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();

  return s.length > n ? `${s.slice(0, n)}…` : s;
};
const tail = (text, n) => String(text ?? '').trimEnd().split('\n').slice(-n).join('\n');
const argOf = (args = {}) => args.command ?? args.path ?? args.file ?? args.pattern ?? JSON.stringify(args);

/* the files the session's tool calls wrote, relative to root */
export function touchedFiles(messages, root, more = []) {
  const written = messages.flatMap(m => toolCallsOf(m).filter(c => WRITE_TOOLS.has(c.name) || c.name === 'shell_splice').map(c => c.args?.path ?? c.args?.file));
  const files = [...written, ...more].map(p => String(p ?? '').replace(`${root}/`, '').replace(/^\.\//, ''));

  return [...new Set(files.filter(p => p && p !== '?' && !p.startsWith('/') && !p.split('/').includes('..')))];
}

/* the turns as text, one line per tool call, and the checks that ran */
export function condenseTurns(messages, include = DEFAULT_INCLUDE) {
  const results = new Map(messages.filter(m => isToolResult(m)).map(m => [m.toolCallId, String(m.content ?? '')]));
  const turns = [],
    checks = [];

  for(const m of messages) {
    const said = isUser(m) ? String(m.request ?? m.content ?? '') : '';

    /* a harness note starts with a parenthesis and opens no turn */
    if(said && !said.startsWith('(')) turns.push({ ask: one(said, 400), calls: [], thought: [], reply: '' });

    const turn = turns.at(-1);
    if(!turn || !isAssistant(m)) continue;
    if(!hasToolCalls(m)) turn.reply = String(m.content ?? '').trim();
    if(reasoningOf(m)) turn.thought.push(reasoningOf(m).trim());

    for(const c of toolCallsOf(m)) {
      const out = results.get(c.id) ?? '',
        exit = /^\(exit (\d+)/.exec(out)?.[1];
      const how = exit !== undefined ? `exit ${exit}` : /^(error|\(declined|\(rejected)/.test(out) ? one(out, 80) : 'ok';

      turn.calls.push(`  ${c.name} ${one(argOf(c.args), 100)} -> ${how}`);
      if(c.args?.command && checkOf(c.args.command)) checks.push({ cmd: one(c.args.command, 200), how, out });
    }
  }

  /* the newest turn is what gets reviewed: its reply stays whole */
  const lines = (t, i) => {
    const newest = i === turns.length - 1,
      thought = t.thought.join('\n\n');

    return [
      ...(include.includes('prompts') ? [`USER: ${t.ask}`] : []),
      ...(include.includes('calls') ? t.calls : []),
      ...(include.includes('reasoning') && thought ? [newest ? `REASONING:\n${thought.slice(-4000)}` : `REASONING: ${one(thought, 600)}`] : []),
      ...(include.includes('replies') && t.reply ? [newest ? `REPLY:\n${t.reply}` : `REPLY: ${one(t.reply, 600)}`] : []),
    ];
  };

  return {
    turns: turns
      .map((t, i) => lines(t, i).join('\n'))
      .filter(Boolean),
    checks,
  };
}

/* what a monitoring planner is told: the turns in `messages`.
 *
 *   object[]  messages  what the conversation gained since the last report
 *   boolean   replies   what the model said
 *   boolean   tools     its tool calls, each with the start of its result
 *   boolean   acts      the answer may reach the model (act=ask|auto)
 *   boolean   header    say what is wanted of the reader
 *   object    max       characters of each reply, call, result and of
 *                       the reasoning (0: left out)
 *
 *   returns  the message, '' when there is nothing to tell
 */
export function turnReport(messages, { replies = true, tools = true, acts = false, header = true, max = {} } = {}) {
  const { reply = 4000, args = 200, result = 800, reasoning = 0 } = max;
  const results = new Map(messages.filter(m => isToolResult(m)).map(m => [m.toolCallId, String(m.content ?? '')]));
  const clip = (t, n) => {
    const s = String(t ?? '').trim();

    return s.length > n ? `${s.slice(0, n)}\n… ${s.length - n} more characters` : s;
  };
  const out = [];

  for(const m of messages) {
    const said = isUser(m) ? String(m.request ?? m.content ?? '') : '';

    if(said && !said.startsWith('(')) out.push(`USER: ${clip(said, 1500)}`);
    if(!isAssistant(m)) continue;
    if(reasoning && String(reasoningOf(m)).trim()) out.push(`REASONING: ${clip(reasoningOf(m), reasoning)}`);
    if(replies && String(m.content ?? '').trim()) out.push(`REPLY: ${clip(m.content, reply)}`);
    if(tools) for(const c of toolCallsOf(m)) out.push(`CALL ${c.name} ${one(argOf(c.args), args)}\n${clip(results.get(c.id), result)}`);
  }

  return out.length ? [...(header ? [acts ? ADVISE : WATCH] : []), ...out].join('\n\n') : '';
}

const WATCH = `» What the main model just did

You watch a coding agent. Below is its latest turn. Say in a few plain sentences what looks wrong or what you would do next, or just "ok". No JSON, nothing you say reaches the agent.`;

const ADVISE = `» What the main model just did

You watch a coding agent. Below is its latest work. If it is fine, answer just "ok". Else answer with one short instruction to the agent, in plain words: it may be sent to it as its next prompt. No JSON.`;

const ASK = `» Review the changes of this session

You review the work of a coding agent before it is committed. Below: what was asked and done, the checks that ran, and the diff. Look for bugs, changes nobody asked for, missing tests and a check that did not pass.

You have no tools and no code interpreter in this chat: your answer is plain text that a program reads.

Answer with one code block, fenced with \`\`\`\`, holding your verdict:
\`\`\`\`review
VERDICT: not approved

One or two sentences on the whole.

## GAP 1: what is wrong
severity: must
files: src/a.js, src/b.js
check: command that fails until fixed

- what to change
\`\`\`\`
severity is must (blocks the commit) or minor (only noted). When nothing blocks:
\`\`\`\`review
VERDICT: approved
COMMIT:
subject line

what and why
\`\`\`\`
on approval the harness commits the diff below with that message.`;

/* what a reviewer with recon may do beside its verdict */
export const CALLS = `After the verdict block you may suggest what follows. The user picks; you
are then told which, may look further, and hand it over:
\`\`\`json
{"calls": [{"read": "ask", "question": "What next?", "options": [
  {"label": "Fix the docs now", "do": "plan", "goal": "what to reach"},
  {"label": "Write the gaps as tasks", "do": "handoff"},
  {"label": "Leave it", "do": "none"}]}]}
\`\`\`
do is plan (a planner round with you for goal), handoff (task files) or none.
You may also reconfigure yourself as an agent of this session, e.g. to go
on reviewing its turns; the user is asked first, and this review ends with
it. In the same list of calls:
{"read": "agent", "options": "role=reviewer monitor=on"}
options are those of /agent: role=planner|monitor|reviewer monitor=on|off
act=show|ask|auto on=ask|turn|stop|failure mode=manual|auto
To look at the project first, answer instead with one \`\`\`json block:
{"calls": [{"read": "file", "path": "a.js", "from": 1, "to": 80}]}
  grep, outline and list work too`;

export const CALLS_AGAIN = 'The calls you were told of before still work.';

/* `message` without the list of calls when the chat has it: a review request
 * carried it and no planner rules came since.
 *
 *   object[]  messages  what this session sent the chat: { role, content }
 */
export function callsOnce(message, messages) {
  const first = CALLS.split('\n')[0],
    told = messages.findLast(m => isUser(m) && (String(m.content).includes(`\n${first}\n`) || rulesInForce([m]) === 'planner'));

  return told && rulesInForce([told]) !== 'planner' ? message.replace(CALLS, CALLS_AGAIN) : message;
}

/* what a chat connected as reviewer is told, with the newest turns.
 *
 *   object[]  messages  the conversation, without the system prompt and scan
 *   number    maxChars  size of one planner message
 */
export function reviewerBriefing({ messages, maxChars = 12000 }) {
  const { turns } = condenseTurns(messages),
    room = Math.max(1000, maxChars - CALLS.length - 600);
  const all = turns.slice(-6).join('\n\n') || 'nothing yet',
    /* the newest end stays */
    said = all.length > room ? `…${all.slice(-room)}` : all;

  return `» ${REVIEWER_START}

Planning is over: the planner rules and their JSON replies no longer apply.
Answer in plain text. /review requests will follow, with their own format.

## the newest turns of the main model
${said}

Say in a few sentences where the task stands and what is missing.

${CALLS}`;
}

/* the whole review request.
 *
 *   object[]  messages  the conversation, without the system prompt and scan
 *   string[]  files     what the diff covers
 *   string    patch     the diff, sent whole
 *   object    check     lib/agent/check-state.js snapshot, or undefined
 *   number    maxChars  size of one planner message
 *   number    history   newest turns reported, 0 for none
 *   string[]  include   of INCLUDE; `output` is what the checks printed
 *   string    note      the user's own words to the reviewer
 *   boolean   recon     it may ask for files and suggest what follows
 */
export function reviewMessage({ messages, files, patch, check, maxChars = 12000, history = Infinity, include = DEFAULT_INCLUDE, note = '', recon = true }) {
  const all = condenseTurns(messages, include),
    checks = all.checks,
    turns = history ? all.turns.slice(-history) : [];
  const output = include.includes('output') ? [15, 4, 0] : [0];
  const state = check ? checkLabel(check) : '';
  const last = n => turns.slice(-n).join('\n\n');
  const ran = lines => checks.slice(-6).map(c => `$ ${c.cmd} -> ${c.how}${lines ? `\n${tail(c.out, lines)}` : ''}`).join('\n') || 'no test or build ran';
  const items = [];

  if(turns.length) items.push({ title: 'turns', variants: [{ text: last(turns.length) }, { text: last(6), note: 'the last 6' }, { text: last(2), note: 'the last 2' }, { text: last(1), note: 'the last one' }], start: 0 });
  if(include.includes('checks')) items.push({ title: `checks${state ? ` (${state})` : ''}`, variants: output.map(n => ({ text: ran(n), note: n ? '' : 'status only' })), start: 0 });
  const room = Math.min(maxChars, Math.max(2000, maxChars * 2 - patch.length - ASK.length - CALLS.length - 1000));

  const said = note ? `\n\n## note from the user\n${note}` : '';

  const may = recon ? CALLS : 'You cannot look at the project: judge by what is below.';

  return `${ASK}\n${may}${said}\n\n${fitReply(items, room).text}\n## diff of ${files.join(', ')}\n${patch}`;
}
