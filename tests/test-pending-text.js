/* test-pending-text.js: what a stop would end, in words */
import { pendingText } from '../lib/tui/pending-text.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-pending-text: ${what}`);
};

check('nothing', pendingText() === '' && pendingText({ queued: 0, subAgents: 0 }) === '');
check('queued is not named', pendingText({ queued: 1 }) === '' && pendingText({ queued: 3 }) === '');
check('sub-agents only', pendingText({ subAgents: 1 }) === '1 sub-agent' && pendingText({ subAgents: 2 }) === '2 sub-agents');
check('peer runs', pendingText({ peerRuns: 1 }) === '1 delegated run' && pendingText({ queued: 1, subAgents: 2, peerRuns: 3 }) === '2 sub-agents, 3 delegated runs');
console.log('test-pending-text: ok');
