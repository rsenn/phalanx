/* test-subagent-pane.js: a running sub-agent is listed at the top of the status pane */
import './own-cache.js';
import { statusPane } from '../lib/tui/session-ui.js';
import { spawnAgent } from '../lib/agent/spawn-agent.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-subagent-pane: ${what} ${JSON.stringify(got) ?? ''}`);
};
const plain = () => statusPane(60).map(l => l.replace(/\x1b\[[\d;]*m/g, ''));

runtime.opts ??= {};
check('nothing listed when none runs', !plain().some(l => l.includes('sub-agents')));
runtime.subAgents.set('agent-1', { id: 'agent-1', kind: 'other', task: 'fix the sample', model: 'qwen3.8-27b', t0: Date.now() - 5000 });
const rows = plain();
const at = rows.findIndex(l => l.includes('sub-agents'));
check('listed near the top', at >= 0 && at < 8, rows.slice(0, 12));
check('with id, model, state and task', /agent-1.*qwen3\.8-27b/.test(rows[at + 1]) && /running 5/.test(rows[at + 2]) && rows[at + 3].includes('fix the sample'), rows.slice(at, at + 4));
runtime.subAgents.clear();

/* a run that ends, however it ends, leaves the list */
await spawnAgent(null, [], { root: '.', provider: 'openai', model: 'm' }, null, null, null, {}, null, { task: '' }).catch(() => {});
check('gone after the run', runtime.subAgents.size === 0);

console.log('test-subagent-pane: ok');
process.exit(0);
