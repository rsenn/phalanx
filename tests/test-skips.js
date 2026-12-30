/* test-skips.js: skips end early when the gateway says the model is usable again */
import { stripAnsi } from 'terminal';
import { releaseRecovered } from '../lib/gateway/skips.js';
import { modelSkip, scopedTitle } from '../lib/commands/model-skip.js';
import { runtime } from '../lib/session/runtime.js';
import { skippedModels, modelScope } from '../lib/gateway/state.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-skips: ${what}`);
};
const now = 1e12;
const skip = (reason, since = now - 60000, until = now + 600000) => ({ reason, since, until });
const av = (at, blocked) => ({ at, byModel: new Map(Object.entries(blocked).map(([k, b]) => [k, { blocked: b }])) });

const s = new Map([
  ['a', skip('rate limited')],
  ['b', skip('rate limited')],
  ['c', skip('manual')],
  ['d', skip('quota used up', now - 2000)],
  ['e', skip('no longer available')],
  ['f', skip('provider exhausted', now - 60000, now - 1)],
  ['g', skip('rate limited')],
]);
const out = releaseRecovered(s, av(now, { a: false, b: true, c: false, d: false, e: false, f: false }), now);

check('recovered model released', out.join() === 'a' && !s.has('a'));
check('still blocked stays', s.has('b'));
check('manual skip stays', s.has('c'));
check('picture too fresh to trust', s.has('d'));
check('gone model stays', s.has('e'));
check('expired skip dropped, not reported', !s.has('f') && !out.includes('f'));
check('unknown to the gateway stays', s.has('g'));
check('no availability: only expiry', releaseRecovered(new Map([['x', skip('rate limited')]]), null, now).length === 0);
/* the automatic /model skip skips the model in use when the model list cannot be fetched, and keeps a
 * gateway session off local Ollama models */
const printed = [];
const log = console.log;
console.log = (...a) => printed.push(stripAnsi(a.join(' ')));

const client = { model: 'agnes-2.5-flash', listModels: () => Promise.reject(new Error('timed out')) };
runtime.opts = { provider: 'openai', model: 'agnes-2.5-flash' };
runtime.gateway = { enabled: true, hasLimits: false };
runtime.skipError = 'no response after 90s (no first token)';
runtime.repl = { setPromptName() {}, choose: async () => 0 };

await modelSkip('skip', client, { known: null, remote: null });
console.log = log;

check(`no "no model matches": ${printed.join('|')}`, !printed.some(l => l.includes('no model matches')));
check('the model in use is skipped', skippedModels.has('agnes-2.5-flash'));
check(`no switch without a list: ${client.model}`, client.model === 'agnes-2.5-flash');
check('it says why it stays', printed.some(l => l.includes('model list')));

check('a title without a scope', scopedTitle('Which?') === 'Which?');
modelScope.names = ['a', 'b'];
modelScope.set = new Set(modelScope.names);
check('a title says the scope', scopedTitle('Which?') === 'Which? (limited to 2 models by /model scope)');
modelScope.set = null;

console.log('test-skips: ok');
