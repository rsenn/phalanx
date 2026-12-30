/* test-model-likely.js: /model likely [N] draws the likely routes again, and says why it cannot */
import { exit } from 'std';
import { likelyCommand } from '../lib/commands/model-key.js';
import { runtime } from '../lib/session/runtime.js';
import { modelName } from '../lib/gateway/state.js';

let failed = 0;
const check = (name, ok) => {
  if(ok) return;
  failed++;
  console.log('FAIL', name);
};

const said = [],
  log = console.log;
let raw = '';

async function run(arg) {
  said.length = 0;
  console.log = (...a) => said.push(a.join(' '));
  try {
    await likelyCommand(arg);
  } finally {
    console.log = log;
  }
  raw = said.join('\n');
  return raw.replace(/\x1b\[[\d;]*m/g, '');
}

check('a bad N', (await run('likely x')).includes('usage: /model likely [N]'));
check('no gateway', (await run('likely')).includes('need a freellmapi gateway'));

runtime.gateway = { enabled: true, isBridge: true };
check('a chat-bridge', (await run('likely')).includes('need a freellmapi gateway'));

const ids = ['alpha', 'beta', 'gamma'];
runtime.gateway = { enabled: true, hasLimits: false, models: async () => [], modelsCached: () => ids.map(id => ({ id })) };
runtime.gatewayRef = runtime.gateway;
runtime.availability = null;
runtime.tui = null;
runtime.exploration = { fresh: () => true, needsDeep: () => false, get: () => null, find: () => null, pending: new Set() };
runtime.deepFor = () => () => 0;

const two = await run('likely 2');
check(`N rows: ${two}`, two.includes('likely routes · 2 best rated') && ids.filter(id => two.includes(id)).length === 2);
check('names in their strength colour (in a terminal)', raw && raw.includes(modelName('alpha')));
check('8 without N', (await run('likely')).includes('likely routes · 3 best rated'));

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
