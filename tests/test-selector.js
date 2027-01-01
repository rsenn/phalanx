/* test-selector.js: the model selector (lib/gateway/selector.js) */
import './own-cache.js';
import { exit } from 'std';
import { capsOk, capsList } from '../lib/gateway/capabilities.js';
import { parseSelector, formatSelector, matchesSelector, excludesTools, noTools } from '../lib/gateway/selector.js';
import { matchesMask } from '../lib/failover/failover-mask.js';
import { modelPin } from '../lib/commands/model-pin.js';
import { buildSelector } from '../lib/commands/selector-build.js';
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

const providers = new Set(['kilo', 'groq']);
const read = t => parseSelector(t, { providers, isModel: n => n === 'kilo/nvidia/x:free' });
const s = read('kilo,groq/qwen*, glm* -tools +image');
check('providers, models, filters', s.providers.join() === 'kilo,groq' && s.models.join() === 'qwen*,glm*' && s.need.join() === 'img' && s.not.join() === 'tools');
check('generated text reads back', formatSelector(s) === 'kilo,groq/qwen*,glm* +img -tools' && formatSelector(read(formatSelector(s))) === formatSelector(s));
check('filters alone', !read('+tools').models.length && formatSelector(read('+tools')) === '* +tools');
check('a model name with a slash is not split', read('kilo/nvidia/x:free').models.join() === 'kilo/nvidia/x:free' && !read('qwen/x').providers.length);
check('unknown word', /\+nope: not a capability/.test(read('a +nope').error));
check('filters go last', /at the end/.test(read('a -tools, b').error));
check('providers go once', /in front/.test(read('a,kilo/b').error));
check('no key in a selector', /picks the key/.test(read('kilo#7/*').error));
check('a dash in a name is no filter', !read('deepseek-v4,gpt-4o').not.length);
const served = { platformsOf: id => (id === 'qwen-a' ? ['kilo'] : ['other']) };
check('served by one of the providers', matchesSelector(read('k*/qwen*'), 'qwen-a', served) && !matchesSelector(read('k*/qwen*'), 'qwen-b', served));
check('tools from the catalog', capsOk('deepseek-a', read('+tools')) && capsOk('kilo/deepseek-b:free', read('-tools')));
check('tools from a probe', capsOk('probed', read('+tools')));

check('tools in the capability column', capsList('deepseek-a').join() === 'tools' && !capsList('deepseek-b').length);

check('mask +tools', matchesMask('deepseek* +tools', 'deepseek-a') && !matchesMask('deepseek* +tools', 'deepseek-b'));
check('mask -tools', matchesMask('deepseek* -tools', 'deepseek-b') && !matchesMask('deepseek* -tools', 'deepseek-a'));
check('filters cover the list', !matchesMask('deepseek-b,deepseek-a -tools', 'deepseek-a'));

check('a pin with -tools', excludesTools('a*,b -tools') && !excludesTools('a*,b') && !excludesTools(''));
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
runtime.cacheKey = 'test-selector';
runtime.repl = { setPromptName: () => {} };
runtime.control = null;
runtime.agent = {};
runtime.rememberModel = () => {};
console.log = (...a) => said.push(a.join(' '));
await cmdModel('/model deepseek* -tools', client);
const one = runtime.opts.model;
await cmdModel('/model scope deepseek*', client);
console.log = log;
check(`a pattern switches to a match: ${one} ${said.join('|')}`, one === 'deepseek-b' || one === 'deepseek-c');
check(`a list takes all matches: ${modelScope.names}`, [...modelScope.names].sort().join() === 'deepseek-a,deepseek-b,deepseek-c');

/* the dialog of /model next puts one together: toggle groq, type the models, pin */
const answers = [1, 1, 0, 2, 0, 1];
runtime.availability = { byModel: new Map([['qwen-a', { platforms: ['kilo'] }], ['qwen-b', { platforms: ['groq'] }]]) };
runtime.repl = { choose: async () => answers.shift(), ask: async () => 'qwen*' };
console.log = (...a) => said.push(a.join(' '));
const built = await buildSelector({ names: ['qwen-a', 'qwen-b'] });
console.log = log;
check(`the builder writes the command: ${built}`, built === '/model pin groq/qwen*');

console.log(failed ? `${failed} failed` : 'test-selector: ok');
exit(failed ? 1 : 0);
