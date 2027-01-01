/* activity: what an open agent is doing and last said, for the popup's pane
 * (doc/38_AGENT-SYNC.md)
 *
 * ```js
 * noteMessage('agent-1', 'out', 'NEXT GOAL\nfix a.js');
 * notePhase('agent-1', { phase: 'planner', since: 1798, task: 'thinking' });
 * activityOf('agent-1');
 * // { phase, since, task, review: null, out: [1, 18], in: [0, 0], last: [...] }
 * ```
 *
 * `out` and `in` are [messages, characters]; in memory only
 */
const SHOWN = 4,
  CHARS = 200;

const agents = new Map();

function entry(id) {
  if(!agents.has(id)) agents.set(id, { phase: '', since: 0, task: '', review: null, out: [0, 0], in: [0, 0], last: [] });
  return agents.get(id);
}

/* one message of the exchange, `dir` 'out' to the chat or 'in' from it */
export function noteMessage(id, dir, text, at = Date.now()) {
  const a = entry(id),
    all = String(text);

  a[dir] = [a[dir][0] + 1, a[dir][1] + all.length];
  a.last = [...a.last, { dir, at, text: all.replace(/\s+/g, ' ').trim().slice(0, CHARS) }].slice(-SHOWN);
}

/* null: idle */
export function notePhase(id, status) {
  Object.assign(entry(id), { phase: status?.phase ?? '', since: status?.since ?? 0, task: String(status?.task ?? '').slice(0, CHARS) });
}

/* { files } of the review that runs, null once it ended */
export const noteReview = (id, review) => void (entry(id).review = review);

/* a run, review or replay of the agent is on: replies take effect */
export const noteActing = (id, acting) => void (entry(id).acting = acting);

export const dropActivity = id => void agents.delete(id);

export const activityOf = id => (agents.has(id) ? { ...agents.get(id) } : null);
