/* selector plugins: registration, completion and validation of a scope */
import { Selector } from '../lib/selector.js';
import { ModelSelector, ollamaNames, ollamaPlugin } from '../lib/selector/model.js';

const same = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-selector-plugins: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

same(ollamaNames('NAME  ID\nqwen3:8b  a1\nllama3:latest  b2\n'), ['qwen3:8b', 'llama3:latest'], 'list output');

/* a subclass's registration stays its own */
class Local extends ModelSelector {}
let names = ['qwen3:8b', 'llama3:latest'];
Local.register('box', ollamaPlugin(() => names));
same([ModelSelector.plugins.has('box'), Selector.plugins.size, Local.plugins.has('ollama')], [false, 0, true], 'own registry');

const ctx = { providers: new Set(['groq']), caps: ['tools'], models: ['glm', 'gpt'] };
const error = (t, c = ctx) => Local.parse(t, c).error;

same(String(Local.parse('box/qwen3:8b,llama3 -tools', ctx)), 'box/qwen3:8b,llama3 -tools', 'known names, :latest left out');
same(error('box/qw*'), undefined, 'a mask that matches');
same(error('box/nope'), '"nope": not in box (qwen3:8b, llama3:latest)', 'unknown name');
same(error('box/nope', { providers: new Set(['box']) }), undefined, 'served elsewhere too');
same(error('groq/anything'), undefined, 'no plugin, no check');

same(Local.complete('box/qw', ctx), ['box/qwen3:8b'], 'items of the scope');
same(Local.complete('box/qwen3:8b,ll', ctx), ['box/qwen3:8b,llama3:latest'], 'next of a comma list');
same(Local.complete('bo', ctx), ['box/'], 'scope');
same(Local.complete('g', ctx), ['groq/', 'glm', 'gpt'], 'scopes and items');
same(Local.complete('-t', ctx), ['-tools'], 'filter');

names = null;
same([error('box/nope'), Local.complete('box/q', ctx)], [undefined, []], 'list unknown');

console.log('ok test-selector-plugins');
