/* test-peer-runs.js: askPeer counts its open runs (the /stop hint) and settles even when the session is gone */
import { askPeer, peerRunsActive } from '../lib/agent/peer.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-peer-runs: ${what}`); process.exit(1); }
};

check('none at the start', peerRunsActive() === 0);
const p = askPeer({ sock: '/nonexistent/phalanx-peer.s', pid: 1 }, [], 'task', { timeoutMs: 500 });
const r = await p;
check('it settles with an error', r.ok === false);
check('none after', peerRunsActive() === 0);
console.log('ok test-peer-runs');
