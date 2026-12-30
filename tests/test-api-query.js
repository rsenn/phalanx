/* test-api-query.js: /gateway api builds the provider's own completion and model list calls. */
import { apiText, findTarget, providerApi } from '../lib/gateway/api-query.js';
import { directPlan, ownTarget } from '../lib/commands/model-api.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-api-query: ${what}`);
};

const data = {
  keys: [
    { id: 1, platform: 'groq', apiUrl: 'https://api.groq.com/openai/v1', keyless: false },
    { id: 2, platform: 'google', apiUrl: 'https://generativelanguage.googleapis.com/v1beta', keyless: false },
    { id: 3, platform: 'kilo', apiUrl: 'https://api.kilo.ai/api/gateway/v1', keyless: true },
    { id: 4, platform: 'cloudflare', apiUrl: null, keyless: false },
  ],
  chain: [
    { platform: 'groq', modelId: 'qwen/q-32b', displayName: 'Q 32B', enabled: true },
    { platform: 'google', modelId: 'gemini-x', displayName: 'Gemini X', enabled: true },
    { platform: 'kilo', modelId: 'free-one', displayName: 'Free One', enabled: true },
    { platform: 'cloudflare', modelId: '@cf/x', displayName: 'CF X', enabled: true },
  ],
  catalog: [],
};
const idOf = name => name.toLowerCase().replace(/\s+/g, '-');
const run = (words, current) => apiText(words, data, idOf, current);

const groq = run(['groq/qwen/q-32b']);
check('url', groq.includes('API URL: https://api.groq.com/openai/v1\n'));
check('completion', groq.includes("curl -sS 'https://api.groq.com/openai/v1/chat/completions' \\\n  -H \"Authorization: Bearer $GROQ_API_KEY\""));
check('body', groq.includes('"model":"qwen/q-32b"'));
check('model list', groq.includes("curl -sS 'https://api.groq.com/openai/v1/models'"));

const js = run(['groq/qwen/q-32b', 'fetch']);
check('fetch', js.includes('await fetch("https://api.groq.com/openai/v1/chat/completions"') && js.includes('`Bearer ${process.env.GROQ_API_KEY}`'));

const google = run(['google/gemini-x']);
check('google dialect', google.includes('/v1beta/models/gemini-x:generateContent') && google.includes('x-goog-api-key: $GOOGLE_API_KEY'));

const free = run([], 'kilo/free-one');
check('current model, keyless', free.includes('kilo/free-one') && free.includes('key: none needed') && !free.includes('Authorization'));

check('no url', run(['cloudflare/@cf/x']).startsWith('error:'));
check('unknown', run(['nosuch-model']).startsWith('error:'));
check('no model', run([]).startsWith('error: usage'));

/* /model api: the session's own provider */
const own = (opts, client) => providerApi(ownTarget(opts, client, 'm1'));
check('openai family', own({ provider: 'openai', label: 'cerebras', apiKeyEnv: 'CEREBRAS_API_KEY' }, { baseUrl: 'https://api.cerebras.ai/v1' }).includes('Bearer $CEREBRAS_API_KEY'));
const ollama = own({ provider: 'ollama' }, { host: 'localhost', port: 11434 });
check('ollama', ollama.includes('http://localhost:11434/api/chat') && ollama.includes('/api/tags') && !ollama.includes('Authorization'));
check('gemini', own({ provider: 'gemini' }, {}).includes('x-goog-api-key: $GEMINI_API_KEY'));

/* /model direct */
const plan = arg => directPlan(findTarget(arg, data, idOf).first);
const g = plan('groq/qwen/q-32b');
check('direct groq', g.provider === 'openai:groq' && g.keyName === 'GROQ_API_KEY' && g.urlName === 'GROQ_API_URL' && g.model === 'qwen/q-32b');
check('direct google is gemini', plan('google/gemini-x').provider === 'gemini');
check('key id is kept', findTarget('groq/qwen/q-32b', data, idOf).first.keyId === 1);
check('the gateway prefix is stripped', findTarget('freellm/groq/qwen/q-32b', data, idOf).first?.keyId === 1);

console.log('test-api-query: ok');
