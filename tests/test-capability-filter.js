/* test-capability-filter.js: `+cap -cap` in a model specifier (lib/gateway/capabilities.js) */
import './own-cache.js';
import { exit } from 'std';
import { splitSpec, hasFilter, capsOk, excludesTools, noTools, capsList } from '../lib/gateway/capabilities.js';
import { matchesMask } from '../lib/failover/failover-mask.js';
import { modelPin } from '../lib/commands/model-pin.js';
import { cmdModel } from '../lib/commands/model.js';
import { modelScope } from '../lib/gateway/state.js';
import { runtime } from '../lib/session/runtime.js';

let failed = 0;
const check = (name, ok) => {
  if(ok) return;
  failed++;
  console.log('FAIL', name);
};

const catalog = [
  { id: 'deepseek-a', capabilities: { tools: true } },
  { id: 'deepseek-b', capabilities: { tools: false } },
];
runtime.gateway = runtime.gatewayRef = { modelsCached: () => catalog };
runtime.exploration = { spentUntil: () => null, get: id => (id === 'probed' ? { toolOk: true } : null) };

const s = splitSpec('deepseek* -tools +image');
check('split', s.name === 'deepseek*' && s.need.join() === 'img' && s.not.join() === 'tools');
check('filters alone', splitSpec('+tools').name === '*');
check('unknown word', /\+nope: not a capability/.test(splitSpec('a +nope').error));
check('a dash in a name is no filter', !hasFilter('deepseek-v4,gpt-4o') && hasFilter('a* -tools'));
check('tools from the catalog', capsOk('deepseek-a', splitSpec('+tools')) && capsOk('kilo/deepseek-b:free', splitSpec('-tools')));
check('tools from a probe', capsOk('probed', splitSpec('+tools')));

check('tools in the capability column', capsList('deepseek-a').join() === 'tools' && !capsList('deepseek-b').length);

check('mask +tools', matchesMask('deepseek* +tools', 'deepseek-a') && !matchesMask('deepseek* +tools', 'deepseek-b'));
check('mask -tools', matchesMask('deepseek* -tools', 'deepseek-b') && !matchesMask('deepseek* -tools', 'deepseek-a'));
check('each item its own', matchesMask('deepseek* -tools,deepseek-a', 'deepseek-a'));

check('every item -tools', excludesTools('a* -tools, b -tools') && !excludesTools('a* -tools, b') && !excludesTools(''));
check('no tools offered under such a pin', noTools({ failoverMask: '* -tools' }) && !noTools({}));

const said = [],
  log = console.log;
runtime.opts = { model: 'deepseek-b', provider: 'openai' };
runtime.saveSession = () => {};
runtime.tui = null;
runtime.availability = null;
console.log = (...a) => said.push(a.join(' '));
await modelPin('pin deepseek* -tools', { client: null, known: ['deepseek-a', 'deepseek-b'], remote: null });
console.log = log;
check(`the pin keeps its filters: ${said.join('|')}`, runtime.opts.failoverMask === 'deepseek* -tools');

/* /model SPEC: one pattern switches to a match, a list restricts to all matches */
const ids = ['deepseek-a', 'deepseek-b', 'deepseek-c'];
const client = { listModels: async () => ids.map(name => ({ name, available: true })) };
catalog.push({ id: 'deepseek-c', capabilities: { tools: false } });
runtime.gateway = runtime.gatewayRef = null;
runtime.gatewayRef = { modelsCached: () => catalog };
runtime.opts = { provider: 'openai', model: 'deepseek-a' };
runtime.cacheKey = 'test-capability-filter';
runtime.repl = { setPromptName: () => {} };
runtime.control = null;
runtime.agent = {};
runtime.rememberModel = () => {};
console.log = (...a) => said.push(a.join(' '));
await cmdModel('/model deepseek* -tools', client);
const one = runtime.opts.model;
await cmdModel('/model deepseek* -tools, deepseek-a', client);
console.log = log;
check(`a pattern switches to a match: ${one} ${said.join('|')}`, one === 'deepseek-b' || one === 'deepseek-c');
check(`a list takes all matches: ${modelScope.names}`, [...modelScope.names].sort().join() === 'deepseek-a,deepseek-b,deepseek-c');

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
