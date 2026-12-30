/* task-budget: what a task has spent over all its turns, and when it is
 * enough to ask before going on.
 *
 * ```js
 * spend(task, statsRef.totals());        // every request round
 * const text = overBudget(task, lim);    // '' while inside
 * if(text && goOn) allow(task);          // the same again
 * ```
 *
 *   object    task    the current task; `used` and `seen` are kept on it
 *   object    totals  { requests, total }, counted up by this process
 *   function  lim     limitsFor(): taskRequests, taskTokens, 0 = off
 */
import { fmtMs, fmtNum } from '../session/usage-stats.js';

/* adds what `totals` grew by since the last call. totals that went back
 * come from a new process: they are only noted
 */
export function spend(task, totals) {
  task.used ??= { requests: 0, tokens: 0, allowances: 1 };
  const was = task.seen;

  if(was && totals.requests >= was.requests && totals.total >= was.tokens) {
    task.used.requests += totals.requests - was.requests;
    task.used.tokens += totals.total - was.tokens;
  }

  task.seen = { requests: totals.requests, tokens: totals.total };
}

/* the report of a task past a budget, else '' */
export function overBudget(task, lim, now = Date.now()) {
  const { requests, tokens, allowances } = task.used,
    maxRequests = lim('taskRequests') * allowances,
    maxTokens = lim('taskTokens') * allowances;

  if(!(maxRequests && requests >= maxRequests) && !(maxTokens && tokens >= maxTokens)) return '';

  const of = (n, max) => (max ? `${fmtNum(n)} of ${fmtNum(max)}` : fmtNum(n));

  return `task budget reached: ${of(requests, maxRequests)} requests, ${of(tokens, maxTokens)} tokens, ${fmtMs(now - task.startedAt)} since the task began`;
}

export const allow = task => void task.used.allowances++;
