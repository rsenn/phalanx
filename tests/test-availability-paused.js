/* test-availability-paused.js: a 429 "keys paused" blocks the model until the gateway's retryAtMs */
import { recordLocalFailure, applyShadowBlocks } from '../lib/gateway/availability.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-availability-paused: ${what}`);
};
const now = Date.now();
const entry = () => ({ blocked: false, status: 'ready', until: null, kinds: [], blocks: [] });
const byModel = new Map([['m', entry()], ['n', entry()]]);

recordLocalFailure('m', { status: 429, message: '22 keys are paused by provider free limits', retryAtMs: now + 8 * 3600e3 }, now);
recordLocalFailure('n', { status: 429, message: 'rate limit' }, now);
applyShadowBlocks(byModel, now);
check('ready model becomes limited', byModel.get('m').blocked && byModel.get('m').status === 'exhausted');
check('back time is the gateway one', byModel.get('m').until === now + 8 * 3600e3);
check('plain 429 stays one minute', byModel.get('n').until === now + 60e3);
console.log('test-availability-paused: ok');
