/**
 * context-trim: what is cut from the history so each round re-sends less (doc/17_ARCHITECTURE.md, "Context trimming").
 *
 * ```js
 * elideOldTurns(messages);                  // results of turns before the last one become stubs
 * elideToBudget(messages, windowTokens);    // before every request: oldest results first until it fits
 * isStub(m);                                // a result already cut
 * ```
 *
 * Only `role: 'tool'` results of 200 chars or more are cut (by the budget, not those of `load_skill`); the assistant's text and the user's prompts stay, so the
 * conversation still reads. A stub says how long the result was and that the tool can be run again.
 */

import { limitOf } from './limits.js';
import { isSystem, isToolResult, isUser } from '../data/message.js';

/** tokens the history may take whatever the model's window is; the rest of a big window only costs per round */
export const CONTEXT_BUDGET_TOKENS = limitOf('contextBudget');
/** the newest tool results that are never cut by the budget (the model is working with them) */
export const KEEP_RESULTS = limitOf('keepResults');
/** chars per token of the estimate (code and logs) */
const CHARS_PER_TOKEN = 2.5;
const MIN_CHARS = 200;
const STUB_START = '(output elided to save context:';

export const isStub = m => typeof m?.content === 'string' && m.content.startsWith(STUB_START);

const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/* what the call asked, short: `read_file src/a.c 200-280`, `grep "x" lib` */
function callOf(call) {
  const a = call?.args ?? {};
  const what = a.path ?? a.pattern ?? a.command ?? '';
  const range = a.start !== undefined ? ` ${a.start}-${a.end ?? ''}` : '';

  return call ? `${call.name} ${clip(String(a.pattern && a.path ? `"${a.pattern}" ${a.path}` : what).replace(/\s+/g, ' '), 70)}${range}` : '';
}

/**
 * The stub of a cut result: which call it was, its size and first line,
 * so the model does not run the same search again.
 *
 *   (output elided to save context: 2420 chars; read_file src/a.c
 *   200-280, 81 lines, starts "static int tar_..." - use your notes)
 */
function stubOf(m, call) {
  const text = m.content;
  const lines = text.split('\n').filter(l => l.trim());
  const first = clip((lines[0] ?? '').trim(), 60);
  const what = callOf(call);

  return `${STUB_START} ${text.length} chars${what ? `; ${what}` : ''}, ${lines.length} lines${first ? `, starts "${first}"` : ''} - the same call gives the same text: use your notes, run it again only for text you need verbatim)`;
}

/* the call a tool result answers, by id */
const callsById = messages => {
  const map = new Map();
  for(const m of messages) for(const tc of m.toolCalls ?? m.tool_calls ?? []) map.set(tc.id, { name: tc.name ?? tc.function?.name, args: tc.args ?? {} });
  return map;
};
const totalChars = messages => messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0);

/* what the budget does not count: the instructions the task runs on */
const isFixed = m => isSystem(m) || isUser(m) || m.name === 'load_skill';

/* a line the user typed, not a nudge, a project scan, a summary or a note of the harness */
const isPrompt = m => isUser(m) && typeof m.content === 'string' && !/^(\(|\[(compacted|handoff)\]|You have not changed anything yet)/.test(m.content);

/**
 * The tool results of every turn before the last completed one are cut (the last turn's stay, a `continue` needs
 * them), and so is the data of their attachments. `messages` ends before the prompt that is running.
 *
 *   Array   messages  the conversation, changed in place
 *
 *   returns  how many results were cut
 */
export function elideOldTurns(messages) {
  let last = -1;
  for(let i = messages.length - 1; i >= 0; i--) if(isPrompt(messages[i])) { last = i; break; }

  let cut = 0;
  const calls = callsById(messages);
  for(let i = 0; i < last; i++) {
    const m = messages[i];
    if(m.attachments?.some(a => a.data)) m.attachments = m.attachments.map(({ data, ...rest }) => rest); /* a picture is not resent every round */
    if(!isToolResult(m) || typeof m.content !== 'string' || m.content.length < MIN_CHARS || isStub(m)) continue;

    m.content = stubOf(m, calls.get(m.toolCallId));
    cut++;
  }

  return cut;
}

/**
 * Before a request: when the history without the fixed load is over the budget (CONTEXT_BUDGET_TOKENS, or what
 * the window leaves beside that load), the oldest results are cut down to 70% of it, the newest KEEP_RESULTS stay. Cutting to 70% and not to the line
 * means the next cuts come many rounds later: every cut changes the prefix a provider's cache has seen.
 *
 *   Array   messages      the conversation, changed in place
 *   number  windowTokens  the model's context window
 *
 *   returns  how many results were cut
 */
export function elideToBudget(messages, windowTokens, budgetTokens = CONTEXT_BUDGET_TOKENS, keepResults = KEEP_RESULTS) {
  const fixed = totalChars(messages.filter(isFixed));
  const budget = Math.min(windowTokens * CHARS_PER_TOKEN - 8000 - fixed, budgetTokens * CHARS_PER_TOKEN);
  let total = totalChars(messages) - fixed;
  if(total <= budget) return 0;

  /* the cache breaks now anyway: the old turns go first, all of them */
  const prompt = messages.findLastIndex(isPrompt);
  const old = prompt > 0 ? elideOldTurns(messages.slice(0, prompt)) : 0;
  total = totalChars(messages) - fixed;

  const results = messages.filter(m => isToolResult(m) && typeof m.content === 'string' && m.content.length >= MIN_CHARS && !isStub(m) && !isFixed(m));
  const candidates = results.slice(0, Math.max(0, results.length - keepResults));
  let cut = old;
  const calls = callsById(messages);

  for(const m of candidates) {
    if(total <= budget * 0.7) break;

    const stub = stubOf(m, calls.get(m.toolCallId));
    total -= m.content.length - stub.length;
    m.content = stub;
    cut++;
  }

  return cut;
}

/* bytes one whole-file read may return: a quarter of the window, at most 160000
 *
 *   number  windowTokens  context window of the model that reads
 *
 *   returns  32768 tokens -> 20480 bytes; no window known -> 160000
 */
export const wholeReadBytes = windowTokens => (windowTokens > 0 ? Math.min(160000, Math.floor(windowTokens * CHARS_PER_TOKEN * 0.25)) : 160000);
