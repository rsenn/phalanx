/**
 * pending-text: what a "stop everything" would end, in words.
 *
 * ```js
 * pendingText({ subAgents: 1, peerRuns: 1 }) // '1 sub-agent, 1 delegated run'
 * pendingText({ peerRuns: 1 })            // '1 delegated run'
 * pendingText({ queued: 2 })               // ''
 * ```
 *
 * Empty when there is nothing besides the running request, so the hint
 * "Ctrl-C again stops everything" is only shown when it would do more.
 */
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * @param {object} o
 * @param {number} [o.queued]     ignored: Ctrl-C never clears queued prompts
 * @param {number} [o.subAgents]  sub-agent requests in flight
 * @param {number} [o.peerRuns]   runs delegated to another session that have not answered
 * @returns {string}
 */
export function pendingText({ queued = 0, subAgents = 0, peerRuns = 0 } = {}) {
  const parts = [];
  if(subAgents > 0) parts.push(plural(subAgents, 'sub-agent'));
  if(peerRuns > 0) parts.push(plural(peerRuns, 'delegated run'));
  return parts.join(', ');
}
