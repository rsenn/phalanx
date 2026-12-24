/* test-takeover-hold.js: while a takeover candidate is assessed every tool loop waits, sub-agents' too */
import './own-cache.js';
import { holdAtStep } from '../lib/failover/takeover.js';
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-takeover-hold: ${what}`);
};

runtime.takeover = { gate: null };
check('nothing to wait for', holdAtStep() === null);
runtime.takeover.gate = Promise.resolve();
check('the gate, whoever asks', holdAtStep() === runtime.takeover.gate);

console.log('test-takeover-hold: ok');
process.exit(0);
