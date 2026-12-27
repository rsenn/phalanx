/* test-skip-unlisted: the automatic /model skip still skips the model in use when the gateway's model list
 * cannot be fetched, and does not switch a gateway session to a local Ollama model */
import { modelSkip } from '../lib/commands/model-skip.js';
import { runtime } from '../lib/session/runtime.js';
import { skippedModels } from '../lib/gateway/state.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-skip-unlisted: ${what}`);
};
const out = [];
const log = console.log;
console.log = (...a) => out.push(a.join(' '));

const client = { model: 'agnes-2.5-flash', listModels: () => Promise.reject(new Error('timed out')) };
runtime.opts = { provider: 'openai', model: 'agnes-2.5-flash' };
runtime.gateway = { enabled: true, hasLimits: false };
runtime.skipError = 'no response after 90s (no first token)';
runtime.repl = { setPromptName() {}, choose: async () => 0 };

await modelSkip('skip', client, { known: null, remote: null });
console.log = log;

check(`no "no model matches": ${out.join('|')}`, !out.some(l => l.includes('no model matches')));
check('the model in use is skipped', skippedModels.has('agnes-2.5-flash'));
check(`no switch without a list: ${client.model}`, client.model === 'agnes-2.5-flash');
check('it says why it stays', out.some(l => l.includes('model list')));
console.log('test-skip-unlisted: ok');
