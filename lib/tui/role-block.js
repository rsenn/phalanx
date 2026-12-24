/* role-block: who plays which role of a tandem and what each is doing, a block of the Status pane.
 *
 *   object  triad  { workerModel, architectModel, supervisorModel }, null: no block
 *   object  state  { active: 'planner'|'worker'|'reviewer'|null, since, task, tokens, window } of a run
 *
 *   returns  the lines, e.g. '● worker    qwen3:4b  working 38s · 12k tokens · 34% ctx'
 */
import { fmtMs, fmtNum } from '../session/usage-stats.js';

const DOING = { planner: 'planning', worker: 'working', reviewer: 'reviewing' };

export function roleLines(triad, state, { width = 40, now = Date.now() } = {}) {
  if(!triad) return [];

  const roles = [['planner', triad.architectModel], ['worker', triad.workerModel], ['reviewer', triad.supervisorModel]].filter(([, model]) => model);
  if(!roles.length) return [];

  const lines = roles.map(([role, model]) => {
    const on = state?.active === role;
    /* the reviewer watches while the worker works */
    const watching = role === 'reviewer' && state?.active === 'worker';
    let doing = on ? `${DOING[role]} ${fmtMs(now - state.since)}` : watching ? 'watching' : 'idle';

    if(role === 'worker' && state?.tokens) doing += ` · ${fmtNum(state.tokens)} tokens${state.window ? ` · ${Math.min(100, Math.round((100 * (state.prompt ?? 0)) / state.window))}% ctx` : ''}`;

    const name = model.length > width - 30 && width > 40 ? `${model.slice(0, width - 31)}…` : model;
    return `${on ? '\x1b[1;32m●' : watching ? '\x1b[33m◐' : '\x1b[2m○'}\x1b[0m ${role.padEnd(9)} ${name}  \x1b[2m${doing}\x1b[0m`;
  });

  return ['\x1b[1m⚑ roles\x1b[0m', ...lines, ...(state?.active && state.task ? [`  \x1b[2m${state.task.slice(0, Math.max(0, width - 3))}\x1b[0m`] : []), ''];
}
