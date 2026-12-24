/* test-delegate-gemini.js: a Gemini session may delegate, to listed text models no stronger than its own */
import './own-cache.js';
import { delegationApplies } from '../lib/agent/state.js';
import { delegateCandidates } from '../lib/agent/delegate-candidates.js';
import { subAgentClientPlan } from '../lib/agent/delegate-tools.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-delegate-gemini: ${what} ${JSON.stringify(got) ?? ''}`);
};
const opts = { provider: 'gemini', model: 'gemini-2.5-flash' };

check('delegation applies', delegationApplies(opts) && !delegationApplies({ ...opts, noDelegate: true }) && !delegationApplies({ provider: 'bridge' }));

runtime.client = { listModels: async () => ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-embedding-001', 'gemini-2.5-flash-preview-tts', 'gemini-2.5-flash-image'].map(name => ({ name })) };
runtime.delegateCache = { at: 0, provider: null, ids: [] };
const ids = await delegateCandidates(opts);
check('text models, not the session model', ids.join() === 'gemini-2.5-flash-lite', ids);

const plan = subAgentClientPlan(opts, ids[0]);
check('asked of Gemini', plan.kind === 'gemini' && plan.model === ids[0], plan);

console.log('test-delegate-gemini: ok');
process.exit(0);
