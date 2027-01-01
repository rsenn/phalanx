/**
 * loop-control: the two rules that decide when the tool loop must not go on (doc/17_ARCHITECTURE.md "Loop control").
 *
 * ```js
 * isQuestion('Why does X fail? Fix it.')       // false, one sentence is an order
 * shouldNudge({ request, reply, ... })         // send the model back to work?
 * const p = createProgress({ limit: 4 });
 * p.result(output, { write: false });          // once per tool result of a round
 * p.endRound();                                // stale: no write, under 20% new lines
 * p.stalled();                                 // limit stale rounds in a row
 * shouldRetryItem({ stopped, wrote, messages }) // run a for_each item again?
 * itemMissed({ wrote, messages })               // the item named something that does not exist?
 * stopLine({ repeatRounds, ... })              // why the harness ends the loop, '' if it does not
 * const g = createStopGate();                  // the same tool failing 3 times in a row
 * g.result('edit_file', output);                // once per tool result: the tool that tripped, else null
 * const c = createCoverage();                   // read_file ranges already seen
 * c.add({ path: 'a.c' }, output);               // a whole file was read
 * c.covers({ path: 'a.c', start: 5, end: 9 }); // true: lines 5-9 are inside it
 * ```
 */

import { isInScratch } from '../session/scratchpad.js';
import { limitOf } from './limits.js';
import { isAssistant, isToolResult, isUser, toolCallsOf } from '../data/message.js';

const VERBS = 'add|insert|change|fix|refactor|rename|remove|delete|write|create|update|implement|replace|document|comment|convert|rewrite';

/** the verbs of a request to modify code or files, anywhere in it (for "every/each/all" requests, see edit-check.js) */
export const CHANGE_REQUEST = /\b(add|insert|change|fix|refactor|rename|remove|delete|write|create|update|implement|replace|document|comment|convert|rewrite)\b/i;

/**
 * a change verb used as an order: at the start of a sentence, a line or a list item, or after please / you / then / to /
 * should ...; "files which implement it" and "a function to document" are descriptions, not orders
 */
export const CHANGE_ORDER = new RegExp(`(?:^|[.!?;:\\n]\\s*|\\b(?:please|you|then|now|and|also|just|first|finally|lets?|let's|to|should|must|need to|needs to)\\s+)(?:${VERBS})\\b`, 'i');

/** phrases that mark a report-only task: no code changes wanted */
export const REPORT_ONLY = /\b(do not|don't|do NOT)\s+(make|do|perform)\s+(any\s+)?(code\s+)?changes?\b|\b(just|only)\s+(read|investigate|analyze|inspect|examine|look)\b|\breport\s+(your\s+)?findings?\b|\binvestigation\s+only\b|\bno\s+(code\s+)?changes?\b|\b(read|analysis|inspection)\s+only\b|\banswer\s+only\b|\b(do not|don't)\s+(edit|modify|write|change)\b/i;

const POLITE_ORDER = /^(please\b|(can|could|would|will)\s+you\b)/i;
const ASKS = /^(how|why|what|which|where|when|who|whose|is|are|does|do|did|should)\b/i;

/** a sentence that asks and does not order: `can you add x?` is an order */
const sentenceAsks = s => !POLITE_ORDER.test(s) && (/\?$/.test(s) || ASKS.test(s));

/**
 * True when every sentence of the request is a question.
 *
 * @param {string} text what was typed
 */
export function isQuestion(text) {
  const sentences = String(text ?? '')
    .split(/(?<=[.?!])\s+|\n+/)
    .map(s => s.trim())
    .filter(Boolean);

  return sentences.length > 0 && sentences.every(sentenceAsks);
}

/** true if the request orders a change of files: the verbs, no report-only phrase, not a question */
export const wantsChange = text => CHANGE_ORDER.test(text) && !REPORT_ONLY.test(text) && !isQuestion(text);

/**
 * Whether a reply without tool calls is sent back to work.
 *
 * @param {object} s
 * @param {string} s.request   the last thing the user typed
 * @param {string} s.reply     the reply that has no tool calls
 * @param {number} s.nudges    nudges sent so far this turn
 * @param {number} s.max       the limit of nudges
 * @param {boolean} s.wrote    a file was written during this loop
 * @param {boolean} s.final    this was the tools-withdrawn round
 * @param {string} s.mode      the harness mode, plan never nudges
 */
/** a reply that says there is nothing (left) to change: `already in place`, `no changes needed`, `nothing to change` */
export const CONCLUDED = /\b(already (in place|implemented|done|applied|present|fixed)|no changes? (is |are )?(needed|required|necessary)|nothing (left )?to (change|do|fix))\b/i;

/* `I have added the flag`, `All tasks are done`; not `I have completed the analysis` */
const DONE_CLAIM = /\bI(?:'ve| have)?\s+(?:now\s+|successfully\s+)?(?:completed|finished|implemented|added|updated|fixed|created|modified|applied|made|written|wrote|removed|renamed|refactored|replaced)\b(?!\s+(?:no|none|nothing)\b)(?!\s+(?:the|my|an?|this)\s+(?:\w+\s+)?(?:analysis|review|investigation|reading|exploration|search)\b)|\ball\s+(?:of\s+)?(?:the\s+)?(?:instructions|tasks|changes|edits|steps|fixes)\s+(?:(?:have|has)\s+been|are|were)\s+(?:now\s+)?(?:completed?|done|applied|implemented|made)\b/i;

/**
 * claimsDone: whether a reply says work was done, so a turn that changed nothing is sent back or marked.
 *
 *   claimsDone('I have completed all instructions.')  // true
 *   claimsDone('The fix is already in place.')        // false
 *
 *   string  request  what the user typed; a question or a report-only task claims nothing
 *   string  reply    the model's text
 */
export const claimsDone = (request, reply) => !isQuestion(request) && !REPORT_ONLY.test(String(request ?? '')) && !CONCLUDED.test(String(reply ?? '')) && DONE_CLAIM.test(String(reply ?? ''));

/** the message that sends a turn back whose reply claims work that was not done */
export const DONE_NUDGE = '(you said the work is done, but this turn only read and nothing was changed or run: make the change with a tool call now, or say that you made none)';

export const shouldNudge = ({ request, reply, nudges, max, wrote, final, mode }) => !final && mode !== 'plan' && nudges < max && !wrote && wantsChange(request) && !/\?\s*$/.test(String(reply ?? '')) && !CONCLUDED.test(String(reply ?? ''));

/* a reply whose end announces an action: `Now I will write the files:`, `Let me run the tests.` */
const ANNOUNCE = /\b(let me|let's|i(?:'ll| will)|i(?:'m| am) going to|now i(?:'ll| will)|next,? i(?:'ll| will))\s+(?:now\s+|first\s+)?(write|create|edit|update|modify|add|apply|implement|fix|run|commit|make|build|rename|move|delete|remove|read|check|look|start|do)\b/i;

/**
 * announcedAction: whether a reply with no tool call ends by saying what it is about to do, so the turn would end
 * with the action not done.
 *
 *   announcedAction('Found it. Now I will write the files:')  // true
 *   announcedAction('Done: the files are written.')           // false
 *
 *   string  reply  the model's text
 *
 *   returns  true when the last 200 characters announce an action and are not a question
 */
export const announcedAction = reply => {
  const tail = String(reply ?? '').trim().slice(-200);
  return tail.length > 0 && !/\?\s*$/.test(tail) && (ANNOUNCE.test(tail.split(/\n\n/).pop()) || OFFER.test(tail.split(/\n\n/).pop()) || PLAN_END.test(String(reply ?? '').trim().slice(-600)));
};

/* a reply that only offers or plans: `I can edit X, build and test`, `I would ...`, or a numbered plan at its end */
const OFFER = /\bI(?:'ll| will| can| could| would| should| need to| must)\s+(?:now\s+|first\s+|then\s+)?(write|create|edit|update|modify|add|apply|implement|fix|run|commit|make|build|rename|move|delete|remove|read|check|look|start|do|test)\b/;
const PLAN_END = /(?:^|\n)\s*(?:\d+[.)]|[-*])\s+\S[^\n]*(?:\n\s*(?:\d+[.)]|[-*])\s+\S[^\n]*){1,}\s*$/;

/* words right before a file that make it the job: `execute @x.txt` */
const HANDS_OVER = /\b(execute|do|run|work (?:on|through)|perform|carry out|follow)\s+(?:the\s+)?(?:(?:job|tasks?|steps?|instructions)\s+)?(?:(?:in|of|from)\s+)?$/i;

/* the job file a request hands over, '' when there is none: a `task*` or
 * `improve*` name, or a file the prompt says to execute (or consists of).
 * Any other .txt is data: a list the job reads is never renamed `.done`
 *
 *   taskFileOf('execute @x.txt')                  // 'x.txt'
 *   taskFileOf('list the projects in @rust.txt')  // ''
 */
export const taskFileOf = request => {
  const text = String(request ?? '');

  for(const m of text.matchAll(/(@)?(?<![\w./-])((?:[\w.-]*\/)*[\w.-]+\.(?:tmp|txt))\b/g)) {
    const [whole, at, path] = m;

    if(/^(task|improve)[-_.]/i.test(path.slice(path.lastIndexOf('/') + 1))) return path;
    if(at && (text.trim() === whole || HANDS_OVER.test(text.slice(0, m.index)))) return path;
  }

  return '';
};

/* the job file a request hands over when it was renamed to `.done` already,
 * else ''
 *
 *   finishedTask('execute @task-1.txt', p => p === 'task-1.txt.done') // 'task-1.txt'
 */
export const finishedTask = (request, exists) => {
  const task = taskFileOf(request);
  return task && !exists(task) && exists(`${task}.done`) ? task : '';
};

/**
 * unfinishedJob: whether a reply with no tool call stops a job that is not done: the prompt names a job file
 * (`improve-3-x.tmp`) and neither `improve-3-x.tmp.done` exists nor does the reply say it is finished or ask.
 *
 *   string    request     the user's prompt
 *   string    reply       the model's text
 *   Function  exists      (path) => boolean, relative to the project root
 *
 *   returns  the task file name when the model should be sent back to work, else ''
 */
export const unfinishedJob = (request, reply, exists) => {
  const task = taskFileOf(request);
  const text = String(reply ?? '');

  if(!task || /\?\s*$/.test(text.trim()) || CONCLUDED.test(text) || /\b(blocked|cannot continue|need your|waiting for you)\b/i.test(text)) return '';
  return !exists(`${task}.done`) && (OFFER.test(text.slice(-400)) || PLAN_END.test(text) || text.trim().length < 400) ? task : '';
};

/** true when the request names a task file (@?file.tmp|.txt) — a "task-file turn" */
export const isTaskFile = request => taskFileOf(request) !== '';

/** the effective per-turn token cap for a task-file turn: min(opts.tokenBudget, taskFileTokenBudget=200000) when budgeted */
export const taskFileBudget = (taskFile, opts = {}) => {
  const cap = 200000;
  if(!taskFile) return opts.tokenBudget > 0 ? opts.tokenBudget : 0;
  const budget = opts.tokenBudget > 0 ? opts.tokenBudget : Infinity;
  return Math.min(budget, cap);
};

/* what the session had spent when each task file was first worked on */
const taskStarts = new Map();

/* tokens spent on `taskFile`: the session's `total` less what it was when the file was first seen */
export const taskFileSpent = (taskFile, total) => {
  if(!(taskStarts.get(taskFile) <= total)) taskStarts.set(taskFile, total);
  return total - taskStarts.get(taskFile);
};

/** the message for a job whose task file is not done: what to do next and how it ends */
export const jobNudge = task => `(the task file ${task} is not marked done: make the next step with a tool call; when every step is finished, rename it to ${task}.done and commit)`;

/** sent as a user message after such a reply; starts with ( so it is not taken for a prompt */
export const ANNOUNCED_NUDGE = '(you said what you are about to do but made no tool call: make the call now, or say that you are done)';

/** true if a tool result of the conversation is an error, a declined call is the user's choice and is not */
export const hadToolError = messages => messages.some(m => isToolResult(m) && /^error/.test(String(m.content ?? '')));

/**
 * Whether a for_each item that wrote nothing is run once more in a fresh conversation: only after a tool error,
 * a run without one was a complete answer or a refusal and would be repeated as it was.
 *
 * @param {object} s
 * @param {boolean} s.stopped   the user stopped the batch
 * @param {boolean} s.wrote     the item changed a file
 * @param {object[]} s.messages the conversation of the item
 */
export const shouldRetryItem = ({ stopped, wrote, messages }) => !stopped && !wrote && wantsChange(messages.filter(m => isUser(m)).at(-1)?.content ?? '') && hadToolError(messages);

/**
 * Whether a for_each item missed: it wrote nothing, a tool result says not found, and no read_file returned content.
 * The batch stops at the first miss (the list probably holds invented items).
 *
 * @param {object} s
 * @param {boolean} s.wrote     the item changed a file
 * @param {object[]} s.messages the conversation of the item
 */
export function itemMissed({ wrote, messages }) {
  const tools = messages.filter(m => isToolResult(m));
  const notFound = c => /^(\(not found:|error: .*not found|\(no matches\))/.test(String(c ?? '').trim());

  return !wrote && tools.some(m => notFound(m.content)) && !tools.some(m => m.name === 'read_file' && !notFound(m.content) && !/^error/.test(String(m.content ?? '')));
}

/**
 * The one line that says why the harness ends the loop, empty if it does not.
 *
 * @param {object} s
 * @param {number} s.round        0-based number of the coming round
 * @param {number} s.maxRounds
 * @param {number} s.repeatRounds rounds in a row made only of repeated calls
 * @param {number} s.maxRepeat    the limit of those
 * @param {number} s.staleRounds  rounds in a row without news
 * @param {boolean} s.stalled     the stale limit is reached
 * @param {boolean} [s.wasted]    the last rounds only repeated or did nothing (loop-budget.js)
 * @param {boolean} [s.withdraw]  the tools are withdrawn for the closing answer (off: they stay offered)
 * @param {number} [s.grace]      extra rounds the closing answer may use while the tools stay offered
 * @param {boolean} [s.final]     the loop really ends now: without it a grace round at the plain round limit keeps the tools offered instead of reporting the round limit
 */
export function stopLine({ round, maxRounds, repeatRounds, maxRepeat, staleRounds, stalled, wasted = false, wasteRounds = limitOf('wasteRounds'), withdraw = false, grace = limitOf('roundGrace'), final = round >= maxRounds - 1 }) {
  const repeated = maxRepeat > 0 && repeatRounds >= maxRepeat;
  const why = repeated ? `the same calls repeated for ${repeatRounds} rounds` : stalled ? `no new information for ${staleRounds} rounds` : wasted ? `loop waste: ${wasteRounds} rounds with no new information (repeated or failed calls)` : final ? `round limit (${maxRounds}) reached` : '';

  return why && `stopped: ${why} - ${withdraw ? 'tools withdrawn, the model answers from what it has' : `tools stay offered, at most ${grace} more rounds to wrap up`}; say "continue" to go on${!repeated && !stalled && !wasted ? ', or raise the limit (/limits shows and sets it)' : ''}`;
}

/** how many failures of one tool in a row halt the turn */
export const STOP_GATE_LIMIT = limitOf('stopGate');

/** the line appended to the last result when the first trip of a turn goes on instead of stopping */
export const stopGateRetryText = (tool, n = STOP_GATE_LIMIT) => `[harness] ${tool} failed ${n} times in a row: the error is above. Change the approach (look at the exact text or the exact error first); one more run of failures stops the turn.`;

/** the message the model gets when the gate trips */
export const stopGateText = (tool, n = STOP_GATE_LIMIT) => `STOP GATE TRIGGERED: You have failed ${tool} ${n} times in a row. The turn has been halted to save tokens. Review the last error, re-read the target file with read_file or check lines with sed/grep to ensure old_string matches exactly, or ask the user for help.`;

/**
 * A result that counts as a failure for the stop gate: `error...`, a command killed by the time limit, or a shell that
 * could not run it (exit 126/127: not executable, not found; a raw wait status of 32256/32512 too). Any other exit code
 * is the command's own answer (grep: 1), not a failure of the tool.
 * A cached result that wraps a prior error counts as a failure; a cached success does not.
 */
export function isFailure(output) {
  const s = String(output ?? '');
  // Pre-write edit rejections (from editRejection) are not failures - they're guidance.
  // Also "read limit reached" and "just edited this file" are guidance, not errors.
  if(/^error: (this request repeats over many things|the text is \d+ lines|this task only adds comments|this item is |read_file requires start and end|read limit reached|you just edited this file)/i.test(s)) return false;
  // Repeated/duplicate call skips are guidance, not failures - the model is being told to try something different.
  if(/^error: you already made this exact/.test(s)) return false;
  // Cached result: check if it wraps an error or a failing exit code
  if(/^\(cached result from earlier/.test(s)) {
    // If the cached output contains "error:" (case-insensitive) after the prefix, it's a cached failure
    if(/error:/i.test(s)) return true;
    // Also check for failing exit codes within the cached output (exit 126/127 or timed out)
    const m = /\(exit (\d+)(, timed out)?\)/.exec(s);
    if(m) {
      const code = +m[1] > 255 ? +m[1] >> 8 : +m[1];
      if(!!m[2] || code === 126 || code === 127) return true;
    }
    return false;
  }
  if(/^error/i.test(s)) return true;

  const m = /^\(exit (\d+)(, timed out)?\)/.exec(s);
  if(!m) return false;

  const code = +m[1] > 255 ? +m[1] >> 8 : +m[1];
  return !!m[2] || code === 126 || code === 127;
}

/**
 * Circuit breaker: counts results in a row where the same tool failed (isFailure(); a declined call is the user's
 * choice). Any success, or a failure of another tool, starts the count again.
 *
 * @param {number} [limit] failures in a row that trip it
 */
export function createStopGate(limit = STOP_GATE_LIMIT) {
  let tool = null;
  let n = 0;
  let grace = 1;

  return {
    /** @returns {string|null} the tool name when this result is the `max`-th (default `limit`) failure in a row, else null */
    result(name, output, max = limit) {
      if(!isFailure(output)) {
        tool = null;
        n = 0;
        return null;
      }

      n = name === tool ? n + 1 : 1;
      tool = name;

      return max > 0 && n >= max ? name : null;
    },

    reset() {
      tool = null;
      n = 0;
    },

    /** whether the first trip of the turn may still go on (once): the model gets the error and one more try */
    graceLeft: () => grace > 0,

    /** uses the grace and starts the count again */
    spendGrace() {
      grace--;
      tool = null;
      n = 0;
    },
  };
}

const NOT_FILE = /^(error|\(declined|\(not found|\(cannot read|\(.+ is not a regular file)/;

/** the lines a read_file result holds: { a, b, total } (total is undefined for a truncated read), null if it is no file text */
function spanOf(args, output) {
  const text = String(output ?? '');
  const head = /^\(lines (\d+)-(\d+) of (\d+)\)\n/.exec(text);

  if(head) return { a: +head[1], b: +head[2], total: +head[3] };
  if(args.start || args.end || NOT_FILE.test(text)) return null;

  const cut = text.lastIndexOf('\n... (truncated at ');

  if(cut >= 0) return { a: 1, b: text.slice(0, cut).split('\n').length - 1 };

  const total = text.split('\n').length;

  return { a: 1, b: total, total };
}

/**
 * Remembers which lines of which files the model has read, to tell a read that only repeats lines it has.
 * Forget everything when a file or the world may have changed.
 */
export function createCoverage() {
  const spans = new Map();
  const key = path => String(path ?? '').replace(/^\.\//, '');

  return {
    /** records the result of a read_file call */
    add(args, output) {
      const span = spanOf(args ?? {}, output);

      if(span) spans.set(key(args.path), [...(spans.get(key(args.path)) ?? []), span]);
    },

    /** true if `args` ask for a range that lies inside one earlier read of the same path */
    covers(args) {
      if(!args?.start && !args?.end) return false;

      const s = Math.max(1, +args.start || 1);

      return (spans.get(key(args.path)) ?? []).some(({ a, b, total }) => {
        const e = Math.min(+args.end || total || Infinity, total ?? Infinity);

        return e !== Infinity && s >= a && e <= b;
      });
    },

    clear: () => spans.clear(),
  };
}

/** duplicate-call key: tool name + args with sorted top-level keys, so a reordered identical call matches */
export const callSig = tc => {
  const a = tc?.args ?? {};
  return String(tc?.name ?? '') + JSON.stringify(a, Object.keys(a).sort());
};

/* a path as the model spells it: `lib/`, `./lib` and `lib` are the same directory */
const normPath = p => String(p ?? '.').replace(/^(\.\/)+/, '').replace(/\/+$/, '') || '.';

/**
 * isFuzzyRepeatCall: whether a grep or list_directory call asks what the previous one asked, up to spelling.
 *
 *   isFuzzyRepeatCall({ name: 'grep', args: { pattern: 'x', path: 'lib/' } }, { name: 'grep', args: { pattern: 'x', path: './lib', context: 2 } })  // true
 *
 *   object  prev, next  { name, args } of two calls
 *
 *   returns  true for grep (same pattern and path, context ignored) or list_directory (same dir) again
 */
export const isFuzzyRepeatCall = (prev, next) => {
  if(!prev || !next || prev.name !== next.name) return false;
  const a = prev.args ?? {};
  const b = next.args ?? {};
  if(next.name === 'list_directory') return normPath(a.dir) === normPath(b.dir);
  if(next.name === 'grep') return String(a.pattern ?? '') === String(b.pattern ?? '') && normPath(a.path) === normPath(b.path);
  return false;
};

/** the non-blank trimmed lines of a tool result, `(empty)` for none */
const linesOf = output => {
  const lines = String(output ?? '')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);

  return lines.length ? lines : ['(empty)'];
};

/**
 * Counts rounds that brought nothing new.
 *
 * @param {object} [o]
 * @param {number} [o.limit]    stale rounds in a row that stop the loop, 0 = never
 * @param {number} [o.minNew]   share of new lines under which a round is stale
 */
export function createProgress({ limit = limitOf('maxStale'), minNew = limitOf('staleMinNew') } = {}) {
  const seen = new Set();
  let total = 0;
  let fresh = 0;
  let wrote = false;
  let stale = 0;

  return {
    /**
     * One tool result of the running round.
     *
     * @param {string} output
     * @param {{write?: boolean, repeat?: boolean}} [how]  write: a file was changed, repeat: the call was a repeat
     */
    result(output, { write = false, repeat = false } = {}) {
      if(write) wrote = true;

      for(const line of linesOf(output)) {
        total++;

        if(!seen.has(line)) {
          seen.add(line);
          if(!repeat) fresh++;
        }
      }
    },

    /** closes the round, true if it was stale */
    endRound() {
      const isStale = !wrote && total > 0 && fresh / total < minNew;

      stale = wrote || !isStale ? 0 : stale + 1;
      total = fresh = 0;
      wrote = false;

      return isStale;
    },

    /** the loop has had `limit` stale rounds in a row */
    stalled: (lim = limit) => lim > 0 && stale >= lim,

    /** stale rounds in a row so far */
    get staleRounds() {
      return stale;
    },
  };
}

/* the tools of a read-only round */
export const READ_ONLY = new Set(['list_directory', 'read_file', 'outline', 'grep']);

/** a request that asks for the edits in few turns: the read tools are withdrawn after the first hint, not the second */
export const FEW_TURNS = /\b(as few|fewest|fewer|least|minimal|minimum) (turns|rounds|steps|tool calls)\b|\bin (one|two|three|1|2|3) (turns?|rounds?)\b/i;

/* the commands of a script that only looks (no redirection, no `sed -i`) */
const LOOK = /^(cd|sed\s+-n|grep|egrep|rg|cat|head|tail|ls|wc|file|stat|nl|pwd|echo|find(?!.*(-delete|-exec|-fprint))|git\s+(diff|log|status|show|grep|ls-files|blame|branch(\s+-v+)?)|test|\[)(\s|$)/;

/**
 * isReadOnlyCommand: whether every command of a shell script only looks.
 *
 * ```js
 * isReadOnlyCommand("cd src && sed -n '200,280p' a.c | head"); // true
 * isReadOnlyCommand('sed -i s/a/b/ a.c');                      // false
 * ```
 *
 *   string  script  the run_command script
 *
 *   returns  true for sed -n, grep, cat, ls, git diff ... only
 */
export function isReadOnlyCommand(script) {
  const text = String(script ?? '').trim();
  if(!text || /(^|[^>&0-9])>|>>|\$\(|`/.test(text.replace(/2>&1|2>\/dev\/null|>\/dev\/null/g, ''))) return false;

  return text.split(/&&|\|\||;|\||\n/).map(c => c.trim()).filter(Boolean).every(c => LOOK.test(c));
}

/* a call that only looks: a read tool, or run_command with a looking script */
export const isReadOnlyCall = c => READ_ONLY.has(c.name) || (c.name === 'run_command' && isReadOnlyCommand(c.args?.command));

/**
 * Counts rounds made only of reads (list_directory, read_file, grep) and answers the `limit`-th in a row with one line
 * for the model; any other call starts the count again.
 *
 * @param {object} [o]
 * @param {number} [o.limit]  read-only rounds in a row that fire the hint
 * @param {boolean} [o.withdrawReads]  also cut the read tools after the hints (off: the hint only warns)
 */
export function createReadStreak({ limit = limitOf('readStreak'), withdrawReads = false, taskFile = false } = {}) {
  let rounds = 0;
  let hints = 0;
  let cut = false;
  const files = new Set();

  return {
    /** true while the read tools (READ_ONLY) are withdrawn: a change task read in two hinted streaks, or one when `eager` */
    withdrawn: () => cut,

    /** the note for a looking run_command refused while reads are withdrawn, else null */
    refuses: tc => (cut && (READ_ONLY.has(tc.name) || (tc.name === 'run_command' && isReadOnlyCommand(tc.args?.command))) ? '[harness] reading is withdrawn for this answer: edit the file, run a build or test, or answer in plain text. A sed/grep/cat of the same files gives the text you already have.' : null),

    /**
     * One finished round.
     *
     * @param {object[]} calls     its tool calls, `{name, args}`
     * @param {object} [o]
     * @param {boolean} [o.change] the task is a change (or plan mode): ask for the plan or the change
     * @param {boolean} [o.spawn]  spawn_agent is offered: suggest it for an analysis
     * @param {boolean} [o.hold]   a real change task (not plan mode): the reads may be withdrawn after the hint
     * @param {boolean} [o.eager]  the user asked for few turns: withdraw them after the first hint
     * @returns {string|null} the hint on the `limit`-th read-only round
     */
    round(calls, { change = false, spawn = false, hold = false, eager = false } = {}) {
      if(!calls.length || !calls.every(isReadOnlyCall)) {
        rounds = 0;
        hints = 0;
        cut = false;
        files.clear();
        return null;
      }

      for(const c of calls) if(c.name === 'read_file' && c.args?.path) files.add(String(c.args.path));
      if(!(limit > 0)) return null;
      const trigger = change ? Math.min(limit, 2) : limit;
      if(++rounds < trigger) return null;

      const text = `[harness] you have read ${files.size} file${files.size === 1 ? '' : 's'} in ${rounds} rounds and changed nothing: ${change ? 'write your plan or make the change now.' : `answer from what you have, or make the needed edit/run the check now.`}`;

      rounds = 0;
      files.clear();
      hints++;

      if(withdrawReads && hold && change && (eager || hints >= (taskFile ? 1 : 2))) {
        cut = true;

        return `${text} read_file, grep, list_directory and looking-only run_command (sed -n, grep, cat) are withdrawn for the next round: edit_file, insert_above, run_command, or answer.`;
      }

      return text;
    },
  };
}

/** rounds a turn that is a bare `continue` may run, at most */
export const CONTINUE_ROUNDS = limitOf('continueRounds');

/** one request whose prompt reaches this many tokens gets the /compact note */
export const COMPACT_HINT_TOKENS = limitOf('compactHint');

/** whether the prompt is only a request to go on: `continue`, `go on`, `carry on`, `keep going`, `proceed` */
export const isBareContinue = text => /^(continue|go on|carry on|keep going|proceed)[.!]?$/i.test(String(text ?? '').trim());

/**
 * The one line that tells a model what the earlier turns did, from the tool calls in `messages` ('' for none).
 *
 *   continueStatus(messages)   // '[harness] before this: 12 tool calls (read_file 9, grep 3), changed lib/a.js; go on from there, do not read again what you have'
 *
 * @param {object[]} messages the conversation; assistant messages carry `toolCalls: [{name, args}]`
 * @param {Set<string>} writeTools names of the tools that change files
 */
export function continueStatus(messages, writeTools) {
  const calls = messages.flatMap(m => (isAssistant(m) ? toolCallsOf(m) : []));
  if(!calls.length) return '';

  const counts = new Map();
  const changed = new Set();

  for(const c of calls) {
    counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
    if(writeTools.has(c.name) && c.args?.path) changed.add(String(c.args.path));
  }

  const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n, k]) => `${n} ${k}`).join(', ');
  const files = [...changed];
  const shown = files.slice(0, 5).join(', ') + (files.length > 5 ? ` and ${files.length - 5} more` : '');

  const lastWrite = messages.filter(m => isToolResult(m) && writeTools.has(m.name)).at(-1);
  const outcome = lastWrite ? `; the last write was ${/^error/.test(String(lastWrite.content ?? '')) ? 'REJECTED, check the file before you repeat it' : 'applied'}` : '';

  return `[harness] before this: ${calls.length} tool call${calls.length === 1 ? '' : 's'} (${top}), ${files.length ? `changed ${shown}` : 'changed nothing'}${outcome}; go on from there, do not read again what you have`;
}

/** the note for the tools-withdrawn round: no call can run, so the model must write its answer */
export const WITHDRAWN_NOTE = '[harness] tools are withdrawn for this answer: reply in plain text, do not write tool calls or ask to run anything. Say what is done, what is not, and what the user should do next.';

/**
 * The scratch files a turn left in the project root: write_file calls of `test_*.js|mjs`, `*.tmp`, `*.scratch.*`
 * outside tests/. Reported at turn end, never deleted.
 *
 * @param {object[]} messages the turn's messages; assistant messages carry `toolCalls: [{name, args}]`
 * @returns {string[]} the paths, once each
 */
export const scratchFiles = messages => {
  const out = new Set();

  for(const m of messages) {
    if(!isAssistant(m)) continue;
    for(const c of toolCallsOf(m)) {
      const p = String(c.args?.path ?? '').replace(/^\.\//, '');
      if(c.name === 'write_file' && p && !p.includes('/') && /^test_[\w.-]*\.m?js$|\.tmp$|\.scratch\./.test(p)) out.add(p);
    }
  }

  return [...out];
};

export const RUNTIME_NUDGE =
  'Runtime: qjsm only (never node, never bun). No package.json, no node_modules/which probes, no ESM/CJS guessing. Run `qjsm file.js` directly (use dynamic `import()` in `qjsm -e`). Never stub missing `.so` addons like `lws.so`. Fix relative imports in source, never via wrappers/symlinks.';

/** lines one read_file call may take in bounded mode, and all reads of a turn together */
export const BOUNDED_CALL_LINES = limitOf('boundedCallLines');
export const BOUNDED_TURN_LINES = limitOf('boundedTurnLines');

const boundedRules = (call, turn) => [
  `- Do NOT call \`read_file\` without \`start\`/\`end\`, and do NOT read >${turn} lines total (at most ${call} per call).`,
  '- Do NOT probe `package.json`, `which`, or `node --input-type=module`.',
  '- Use `command` (not `cmd`) in `run_command`.',
  '- Round 1: verify anchors only if needed (or go straight to `edit_file`).',
  '- Round 2: apply all edits via `edit_file`.',
  '- Round 3: run the EXACT verification block below in one `run_command` call.',
];

export function composeBoundedTask(spec = {}, { call = BOUNDED_CALL_LINES, turn = BOUNDED_TURN_LINES } = {}) {
  const edits = Array.isArray(spec.edits) ? spec.edits : [];
  const editsText = edits.length
    ? edits.map((e, i) => `  [Edit ${i + 1} — ${e.file}:${e.lines}] Replace: ${e.replace} With: ${e.with}`).join('\n')
    : '  (none)';
  return [
    `TASK: ${spec.task ?? ''}`,
    `TARGET FILE: ${spec.target ?? ''} (edit ONLY this file)`,
    'STRICT HARNESS RULES',
    ...boundedRules(call, turn).map(r => `  ${r}`),
    'BOUNDED EDITS:',
    editsText,
    `EXACT VERIFICATION COMMAND: ${spec.verify ?? ''}`,
  ].join('\n');
}

export function createBoundedInterceptor({ maxReadLines = BOUNDED_CALL_LINES, maxTurnLines = BOUNDED_TURN_LINES, scratchDir = '' } = {}) {
  let readLines = 0;
  const justEdited = new Set();

  return function interceptToolCall(tc, round = 0) {
    const name = tc?.name;
    const args = tc?.args ? { ...tc.args } : {};

    if(name === 'spawn_agent') {
      return { allow: false, args, nudge: 'error: spawn_agent is disabled in bounded mode -> use edit_file or run_command' };
    }

    if(name === 'read_file') {
      /* no range: the first lines, and the note says how to get the next ones (a refusal made models repeat the call) */
      let note = '';
      if(!Array.isArray(args.ranges) && (args.start == null || args.end == null)) {
        const left = maxTurnLines - readLines;
        const from = Math.max(1, Number(args.start) || 1);
        const to = from + Math.min(maxReadLines, Math.max(left, 1)) - 1;

        args.start = from;
        args.end = args.end == null ? to : Math.min(Number(args.end), to);
        note = `[harness] bounded mode: no start/end given, showing lines ${args.start}-${args.end} of at most ${maxReadLines} per call; the next range is start=${args.end + 1}.`;
      }
      const span = Array.isArray(args.ranges)
        ? args.ranges.reduce((sum, r) => sum + Math.max(0, Number(r?.[1] ?? 0) - Number(r?.[0] ?? 0) + 1), 0)
        : Math.max(0, Number(args.end) - Number(args.start) + 1);
      const exempt = /(^|\/)tests?\//.test(String(args.path ?? '')); // a failing test file may always be read
      if(span > maxReadLines || (!exempt && readLines + span > maxTurnLines)) {
        const left = Math.max(0, maxTurnLines - readLines);
        const why = span > maxReadLines ? `one call may read at most ${maxReadLines} lines, this asked for ${span}` : `${left} of ${maxTurnLines} lines left this turn, this asked for ${span}`;
        return { allow: false, args, nudge: `read limit reached (${maxTurnLines} lines per turn, ${maxReadLines} per call): ${why}. Read less (${left > 0 ? `start..end of at most ${left} lines` : 'nothing more'}), or use grep -n / sed -n in run_command, or edit with what you have.` };
      }
      if(justEdited.has(String(args.path ?? '')) && Number(args.start) === 1 && span >= 40) {
        return { allow: false, args, nudge: 'you just edited this file (snippet already shown) -> edit the next section or run verification' };
      }
      if(!exempt) readLines += span;
      return { allow: true, args, ...(note ? { note } : {}) };
    }

    if(name === 'run_command') {
      if(args.cmd !== undefined && args.command === undefined) {
        args.command = args.cmd;
        delete args.cmd;
      }
      const cmd = String(args.command ?? '');
      /* every /tmp path the command names has to lie in the session scratchpad */
      const outside = (cmd.match(/(?<![\w.$}\/-])\/tmp(?![\w.-])[^\s"'`;|&<>()=]*/g) ?? []).filter(p => !(scratchDir && !p.split('/').includes('..') && isInScratch(p, scratchDir)));
      if(outside.length && !cmd.includes('$REPO')) return { allow: false, args, nudge: `error: bare /tmp path; use the session scratchpad ${scratchDir} (or a path under $REPO)` };
      justEdited.clear();
      return { allow: true, args };
    }

    if(name === 'edit_file' || name === 'insert_above' || name === 'replace_declaration' || name === 'write_file') {
      const p = String(args.path ?? '');
      if(p && p.startsWith('/tmp/') && !(scratchDir && isInScratch(p, scratchDir))) {
        return { allow: false, args, nudge: `error: bare /tmp path; use the session scratchpad ${scratchDir} (or a path under $REPO)` };
      }
      if(p) justEdited.add(p);
      readLines = 0; // after a change the model may look at the result again
      return { allow: true, args };
    }

    return { allow: true, args };
  };
}
