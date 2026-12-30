/* test-delegate-providers.js: a sub-agent or planner model of any provider goes to that provider's endpoint */
import './own-cache.js';
import { subAgentClientPlan, providerPrefix } from '../lib/agent/delegate-tools.js';
import { roleClient } from '../lib/agent/supervisor-client.js';
import { PROVIDER_NAMES } from '../lib/agent/provider-prefix.js';
import { PROVIDERS } from '../lib/clients/openai-client.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-delegate-providers: ${what} ${JSON.stringify(got) ?? ''}`);
};
const freellm = { provider: 'openai', label: 'freellm', baseUrl: 'http://gw/v1', apiKeyEnv: 'FREELLMAPI_KEY' };
let p = subAgentClientPlan(freellm, 'groq:llama-3');
check('an alias gets its own url and key', p.kind === 'openai' && p.model === 'llama-3' && p.over.label === 'groq' && p.over.apiKeyEnv === 'GROQ_API_KEY' && p.over.baseUrl === undefined && /groq/.test(p.over.defaultBaseUrl), p);
p = subAgentClientPlan(freellm, 'gemini:gemini-2.5-flash');
check('gemini from a gateway session', p.kind === 'gemini' && p.model === 'gemini-2.5-flash', p);
p = subAgentClientPlan({ provider: 'gemini' }, 'freellm:auto');
check('the gateway from a gemini session', p.kind === 'openai' && p.over.label === 'freellm' && !!p.over.baseUrl, p);
p = subAgentClientPlan({ provider: 'ollama' }, 'openai:gpt-4o-mini');
check('openai from an ollama session', p.kind === 'openai' && p.over.apiKeyEnv === 'OPENAI_API_KEY', p);
p = subAgentClientPlan(freellm, 'bridge:deepseek');
check('a chat site', p.kind === 'bridge' && p.model === 'deepseek', p);
p = subAgentClientPlan(freellm, 'freellm:qwen3');
check("the session's own provider keeps its endpoint", p.kind === 'openai' && p.model === 'qwen3' && !p.over, p);
check('every alias is a prefix', Object.keys(PROVIDERS).every(n => PROVIDER_NAMES.includes(n)));
check('an ollama tag is no provider', providerPrefix('qwen3:4b') === null && providerPrefix('kilo/qwen3') === null);
const c = await roleClient('groq:llama-3', { ...freellm, apiKey: undefined }).catch(e => e);
check('the client is built for groq', c.model === 'llama-3' || /GROQ_API_KEY/.test(c.message), c.message ?? c.model);

console.log('test-delegate-providers: ok');
process.exit(0);
