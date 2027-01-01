/**
 * edit-check: rules that refuse a write before it happens (doc/17_ARCHITECTURE.md "Edit checks").
 *
 * ```js
 * repeatsChange('add a comment to every function')      // true
 * isCommentOnly('document the function')                // true
 * editRejection({ tool: 'insert_above', args, request, canForEach: true, usedForEach: false, nudged: false })
 *   // null, or { text: 'error: ...', nudge: true }
 * ```
 */

import { CHANGE_REQUEST, COMPACT_HINT_TOKENS, CONTINUE_ROUNDS, continueStatus, createCoverage, createProgress, createReadStreak, createStopGate, isBareContinue, itemMissed, shouldNudge, shouldRetryItem, stopGateText, stopLine, wantsChange } from './loop-control.js';
import { isUser } from '../data/message.js';

/** an `insert_above` text longer than this is refused (a guess: a function's doc block is 10 to 20 lines) */
export const MAX_INSERT_LINES = 40;

const WRITES = new Set(['insert_above', 'edit_file', 'replace_declaration', 'write_file']);

/* several targets: `every exported function`, `all 12 files`, `each of them`,
 * or a quantifier beside a glob or two file names; `all the flags` in one
 * README is not */
const TARGETS = /\b(?:every|each|all)\s+(?:of\s+)?(?:(?:the|these|those|my|its|our)\s+)?(?:\d+\s+)?(?:[\w-]+\s+){0,2}?(?:function|file|method|class(?:es)?|module|header|script|example|command|director(?:y|ies)|folder|project|struct|type|export|item|entr(?:y|ies)|page|component|binding|source|one|them)s?\b|\b(?:all\s+\d+|them\s+all)\b/i;
const NAMED = /\*\.\w+|\w\.[a-z]{1,4}\b.*?(?:,|\band\b)\s*\S*\w\.[a-z]{1,4}\b/i;

/* a request that orders one change over many things: the quantifier and
 * the change verb stand in one sentence
 */
export const repeatsChange = text =>
  String(text ?? '')
    .split(/(?<=[.!?])\s+|\n\s*(?=\n|[A-Z])/)
    .some(s => /\b(every|each|all)\b/i.test(s) && CHANGE_REQUEST.test(s) && (TARGETS.test(s) || NAMED.test(s)));
/** a bounded task spec enumerates its own edits (TARGET FILE / BOUNDED EDITS / [Edit N]): for_each would not help, so the repeat nudge must stay off */
export const isBoundedSpec = text => /\bBOUNDED EDITS\b|\bTARGET FILE:|\bEXACT VERIFICATION COMMAND\b|\[Edit \d+/.test(String(text ?? ''));

/* words of a job that writes a report, not comments into source */
const REPORTS = /[\w>}-]+\.(?:md|txt)\b|\bREADME\b|\b(report|summary|project)\b/i;

/* a task that only adds comments to source: `document {item}`, not
 * `document this project in <name>.md` */
export const isCommentOnly = task =>
  /\b(comment|document|documentation)\b/i.test(task) &&
  !/\b(replace|rename|change|fix|remove|delete|refactor|rewrite|update|convert)\b/i.test(task) &&
  (/\bcomments?\b/i.test(task) || !REPORTS.test(task));

/** a line that is a comment or blank, in C, C++, JS, shell or Python style */
export const isCommentLine = line => /^\s*(?:$|\/\/|\/\*|\*|#)/.test(line);

/**
 * Why a write is refused, null when it may go ahead.
 *
 * @param {object} s
 * @param {string} s.tool         the tool being called
 * @param {object} s.args         its arguments
 * @param {string} [s.request]    what the user typed this turn
 * @param {boolean} s.canForEach  for_each is offered in this loop
 * @param {boolean} s.usedForEach for_each was called in this loop
 * @param {boolean} s.nudged      the for_each refusal was given already
 * @param {string} [s.item]       the item of a for_each run (if set, we're already inside a for_each iteration)
 * @param {boolean} [s.commentOnly] the task only adds comments
 * @returns {{text: string, nudge: boolean}|null}
 */
export function editRejection({ tool, args = {}, request, canForEach, usedForEach, nudged, item, commentOnly }) {
  if(!WRITES.has(tool)) return null;

  if(canForEach && !usedForEach && !nudged && !item && !isBoundedSpec(request) && repeatsChange(request)) return { nudge: true, text: 'error: this request repeats over many things - list every item and call for_each once (task = the change for one item) instead of editing one by one. Nothing was changed.' };

  if(tool !== 'insert_above') return null;

  const text = String(args.text ?? '');
  const lines = text.replace(/\n$/, '').split('\n');

  if(lines.length > MAX_INSERT_LINES) return { nudge: false, text: `error: the text is ${lines.length} lines, more than ${MAX_INSERT_LINES} - insert only what the task asks for, not a copied block. Nothing was changed.` };

  if(commentOnly) {
    const bad = lines.find(l => !isCommentLine(l));
    if(bad !== undefined) return { nudge: false, text: `error: this task only adds comments, but the text has a line that is not a comment: ${bad.trim().slice(0, 80)}. Nothing was changed.` };
  }

  if(item && /^[A-Za-z_]\w*$/.test(item) && !new RegExp(`\\b${item}\\b`).test(String(args.anchor ?? ''))) return { nudge: false, text: `error: this item is ${item}, but the anchor does not contain it - anchor on the line that declares ${item}. Nothing was changed.` };

  return null;
}

/** the reminder sent when a round ends without a change */
export const NUDGE = `You have not changed anything yet. Do not print file contents or code in your reply - make the change with a tool call now: for_each if the job repeats over many things, otherwise insert_above or edit_file (read_file first if you need to see the code).`;

/** True if the conversation's latest user request (not a nudge) orders a change of code or files, a question does not (lib/agent/loop-control.js). */
export function asksForChange(messages) {
  const users = messages.filter(m => isUser(m) && m.content !== NUDGE);
  const last = users[users.length - 1];
  const text = last?.request ?? last?.content ?? '';
  /* `request` is what was typed; `content` also carries attached file
     contents, whose code ("add", "update", ...) must not read as a request */
  return wantsChange(text);
}

/* Least privilege for a batch item: a task that is only about adding comments
   gets insert_above but not edit_file/write_file. Measured with qwen3.5:4b:
   given edit_file it "inserts" by replacing a multi-line span and silently
   drops or duplicates the declarations in it (path_parentlen/path_dirlen
   vanished from a header); insert_above cannot destroy anything. */
export function omitToolsFor(task) {
  return isCommentOnly(task) ? ["edit_file", "replace_declaration", "write_file", "run_command", "yield_control"] : ["yield_control"];
}
