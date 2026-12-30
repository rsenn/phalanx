/* test-auto-proxy.js: one failed gateway request of the automatic proxy routing is quiet, a second one in a
 * row is shown once, a success starts over */
import { setenv } from 'std';
import { runtime } from '../lib/session/runtime.js';
import { setSink } from '../lib/events.js';
import { autoProxy } from '../lib/gateway/auto-proxy.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-auto-proxy: ${what}`);
    process.exit(1);
  }
};
setenv('XDG_CACHE_HOME', `/tmp/phalanx-test-auto-proxy-${Date.now()}`);

const shown = [];
setSink(ev => shown.push(ev));
let stalled = true;
Object.assign(runtime, {
  opts: {},
  availability: { byModel: new Map() },
  direct: new Map(),
  ipLimitedAt: new Map(),
  gateway: {
    enabled: true,
    hasLimits: true,
    api: async () => {
      if(stalled) throw new Error('timeout after 10000 ms');
      return [];
    },
  },
});
const failures = () => shown.filter(ev => /routing failed/.test(ev.text)).length;

await autoProxy();
check('one stall is quiet', failures() === 0);
await autoProxy();
await autoProxy();
await autoProxy();
check(`repeated: shown once, got ${failures()}`, failures() === 1);
stalled = false;
await autoProxy();
stalled = true;
await autoProxy();
check('after a success one stall is quiet again', failures() === 1);
console.log('test-auto-proxy: ok');
process.exit(0);
