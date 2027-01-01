/* planner-pane: the open planners as a block of the status pane.
 *
 *   Map     agents  id -> { id, model, chatName, status: { phase, since, task } | null }
 *   number  width   columns of the pane
 *
 *   returns  the lines, [] without a planner
 */
import { agentChip } from '../session/state.js';
import { fmtMs } from '../session/usage-stats.js';
import { syncText } from './sync.js';

const DOING = { planner: 'thinking', worker: 'worker runs', check: 'checking', ask: 'waits for you' };

export function plannerLines(agents, { width = 40, now = Date.now() } = {}) {
  if(!agents?.size) return [];

  const lines = ['\x1b[1m✦ planners\x1b[0m'];

  for(const { id, model, chatName, status, behind } of agents.values()) {
    const doing = status ? `\x1b[32m${DOING[status.phase] ?? status.phase}\x1b[0m \x1b[38;2;251;191;36m${fmtMs(now - status.since)}\x1b[0m` : '\x1b[2midle\x1b[0m';

    /* a narrow pane gives the chat name a line of its own */
    const beside = chatName && width - id.length - 5 - chatName.length >= 8;

    lines.push(`${agentChip(id)} \x1b[2m${model}${beside ? `  ${chatName}` : ''}\x1b[0m`);
    if(chatName && !beside) lines.push(`  \x1b[2m${chatName}\x1b[0m`);
    lines.push(`  ${doing}`);
    /* yellow for what it has not seen */
    if(behind !== undefined) lines.push(`  ${behind ? '\x1b[33m' : '\x1b[2m'}${syncText(behind)}\x1b[0m`);
    if(status?.task) lines.push(`  \x1b[2m${status.task.split('\n')[0]}\x1b[0m`);
  }

  return [...lines, ''];
}

/* what an open planner holds, counted from what was sent and read:
 * { turns: 7, size: '31k chars' }
 */
export function agentLoad({ session }) {
  const chars = session.messages.reduce((n, m) => n + String(m.content ?? '').length, 0);

  return { turns: session.messages.filter(m => m.role === 'assistant').length, size: `${chars < 1000 ? chars : `${Math.round(chars / 1000)}k`} chars` };
}

/* the open planners as lines of the context pane, [] without one */
export function agentContextLines(agents) {
  if(!agents?.size) return [];

  return ['', '\x1b[1magents\x1b[0m', ...[...agents.values()].map(a => `${agentChip(a.id)} ${agentLoad(a).turns} turns \x1b[2m${agentLoad(a).size} · /context ${a.id}\x1b[0m`)];
}
