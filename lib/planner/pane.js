/* planner-pane: the open planners as a block of the status pane.
 *
 *   Map     agents  id -> { id, model, status: { phase, since, task } | null }
 *   number  width   columns of the pane
 *
 *   returns  the lines, [] without a planner
 */
import { agentChip } from '../session/state.js';
import { fmtMs } from '../session/usage-stats.js';

const DOING = { planner: 'thinking', worker: 'worker runs', check: 'checking', ask: 'waits for you' };

export function plannerLines(agents, { width = 40, now = Date.now() } = {}) {
  if(!agents?.size) return [];

  const cut = (text, n) => (text.length > n ? `${text.slice(0, Math.max(0, n - 1))}…` : text);
  const lines = ['\x1b[1m✦ planners\x1b[0m'];

  for(const { id, model, status } of agents.values()) {
    const doing = status ? `\x1b[32m${DOING[status.phase] ?? status.phase}\x1b[0m \x1b[38;2;251;191;36m${fmtMs(now - status.since)}\x1b[0m` : '\x1b[2midle\x1b[0m';

    lines.push(`${agentChip(id)} \x1b[2m${cut(model, width - id.length - 3)}\x1b[0m`, `  ${doing}`);
    if(status?.task) lines.push(`  \x1b[2m${cut(status.task.split('\n')[0], width - 2)}\x1b[0m`);
  }

  return [...lines, ''];
}
