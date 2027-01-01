/* selector model: the grammar, matching and pure imports */
import * as std from 'std';
import { ModelSelector } from '../lib/selector/model.js';
import { maskRe, textMatcher } from '../lib/selector.js';

const same = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-selector-model: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

const providers = new Set(['kilo', 'groq', 'cerebras', 'together', 'openrouter']);
const caps = ['tools', 'img', 'aud', 'vid', 'imggen', 'vidgen', 'tts', 'stt', 'emb', 'dec', 'srch', 'fus'];

// mock capability lookup
const mockCaps = new Map([
  ['qwen3.8-27b', new Set(['tools', 'img'])],
  ['glm-4.5', new Set(['tools'])],
  ['gpt-4o', new Set(['tools', 'img', 'aud'])],
  ['claude-3.5-sonnet', new Set(['tools', 'img'])],
  ['llama-3.1-405b', new Set([])],
]);

const hasCap = (id, cap) => mockCaps.get(id)?.has(cap) ?? false;

const ctx = { providers, caps };
const env = { hasCap, platformsOf: (id) => mockCaps.has(id) ? ['cerebras'] : [] };
const list = ['kilo/qwen3.8-27b', 'groq/glm-4.5', 'cerebras/gpt-4o', 'together/claude-3.5-sonnet', 'openrouter/llama-3.1-405b'];

const text = t => String(ModelSelector.parse(t, ctx));
const pick = t => ModelSelector.parse(t, ctx).select(list, env).map(i => list[i]);
const error = (t, c = ctx) => ModelSelector.parse(t, c).error;

same(text('*'), '*', 'empty is *');
same(text(''), '*', 'empty string is *');
same(pick('*'), list, 'all models');

same(text('qwen*'), 'qwen*', 'single mask');
same(pick('qwen*'), ['kilo/qwen3.8-27b'], 'mask matches');

same(text('kilo/qwen*'), 'kilo/qwen*', 'provider + mask');
same(pick('kilo/qwen*'), ['kilo/qwen3.8-27b'], 'provider filters');

same(text('kilo/'), 'kilo/*', 'provider with empty = all from provider');
same(pick('kilo/'), ['kilo/qwen3.8-27b'], 'provider alone');

same(text('qwen*,glm*'), 'qwen*,glm*', 'two masks, no provider');
same(pick('qwen*,glm*'), ['kilo/qwen3.8-27b', 'groq/glm-4.5'], 'two masks, no provider filters');

same(text('+tools'), '* +tools', 'filter alone');
same(pick('+tools'), ['kilo/qwen3.8-27b', 'groq/glm-4.5', 'cerebras/gpt-4o', 'together/claude-3.5-sonnet'], '+tools');

same(text('-img'), '* -img', 'negative filter');
same(pick('-img'), ['groq/glm-4.5', 'openrouter/llama-3.1-405b'], '-img');

same(text('+tools -img'), '* +tools -img', 'both filters');
same(pick('+tools -img'), ['groq/glm-4.5'], '+tools -img');

same(text('kilo/+tools'), 'kilo/* +tools', 'provider with filter');
same(pick('kilo/+tools'), ['kilo/qwen3.8-27b'], 'provider + filter');

same(text('qwen* +img'), 'qwen* +img', 'mask with filter');
same(pick('qwen* +img'), ['kilo/qwen3.8-27b'], 'mask + filter');

same(error('unknown/qwen*'), '"unknown": unknown provider (kilo, groq, cerebras, together, openrouter)', 'bad provider');
same(error('+unknown'), '+unknown: not a capability (+tools +img +aud +vid +imggen +vidgen +tts +stt +emb +dec +srch +fus)', 'bad capability');

/* composing */
const s = ModelSelector.parse('qwen*', ctx);
same(String(s.withFilter('+tools', ctx)), 'qwen* +tools', 'composing filter');
same(String(s.withScope('groq', ctx)), 'groq/qwen*', 'composing scope');
same(String(s.withItem('glm*', ctx)), 'qwen*,glm*', 'composing item');
same(String(s.withFilter('+tools', ctx).without('qwen*')), '* +tools', 'without item');

/* matches */
same(ModelSelector.parse('qwen* +tools', ctx).matches('kilo/qwen3.8-27b', env), true, 'matches true');
same(ModelSelector.parse('qwen* +tools', ctx).matches('groq/glm-4.5', env), false, 'matches false (wrong model)');
same(ModelSelector.parse('qwen* -tools', ctx).matches('kilo/qwen3.8-27b', env), false, 'matches false (has tools)');

/* maskRe and textMatcher from base */
same(!!maskRe('qw?n*').test('Qwen3'), true, 'mask ignores case');
same(textMatcher('disk*full')('Disk is full'), true, 'text mask');
same(textMatcher('a*b')('a\nb'), false, 'text mask within a line');

/* lib/selector/model.js imports only from lib/selector* */
const dir = scriptArgs[0].replace(/[^/]*$/, '') || './';
for(const file of ['selector/model.js']) {
  const imports = [...std.loadFile(`${dir}../lib/${file}`).matchAll(/^(?:import|export)\b[^\n]*\bfrom\s+'([^']+)'/gm)].map(m => m[1]);
  same(imports.filter(from => from !== 'std' && !/^\.\.\/data\//.test(from) && !/^\.\.\/selector(\/|\.js)/.test(from) && !/^\.\/selector(\/|\.js)/.test(from)), [], `${file} is pure`);
}

console.log('test-selector-model: ok');