/* test-summary-model.js: model= of /brief, /handoff and /compact takes a model of any provider */
import './own-cache.js';
import { summaryTarget, summaryClient, asSummarizer } from '../lib/failover/summary-model.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-summary-model: ${what} ${JSON.stringify(got) ?? ''}`);
};
const installed = ['qwen3:4b', 'mistral:7b', 'lfm3:latest'];
const gw = { provider: 'openai', label: 'freellm', baseUrl: 'http://gw/v1', apiKeyEnv: 'FREELLMAPI_KEY' };

let t = summaryTarget('mistral:7b', gw, installed);
check('an installed tag is local, not the mistral provider', t.local && !t.fault, t);
t = summaryTarget('lfm3', gw, installed);
check(':latest may be left out', t.local && !t.fault, t);
t = summaryTarget('ollama:qwen3:4b', gw, installed);
check('ollama: is stripped', t.local && t.model === 'qwen3:4b', t);
t = summaryTarget('ollama/nope', gw, installed);
check('a missing ollama: model is a fault', t.local && /not installed/.test(t.fault), t);
for(const spec of ['groq:llama-3', 'gemini:gemini-2.5-flash', 'bridge:deepseek', 'freellm:auto', 'auto', 'kilo/qwen3'])
  check(`${spec} is remote`, !summaryTarget(spec, gw, installed).local);
t = summaryTarget('nope', { provider: 'ollama' }, installed);
check('an ollama session checks a bare name', t.local && /not installed/.test(t.fault), t);
check('ollama not answering is no fault', !summaryTarget('nope', { provider: 'ollama' }, null).fault);

const local = await summaryClient('qwen3:4b', gw, installed);
check('no client for a local model', local.client === null && local.model === 'qwen3:4b', local);

let sent;
await asSummarizer({ chat: async (m, o) => (sent = { m, o }) }).chat({ system: 'S', messages: [{ role: 'user', content: 'U' }] });
check('the system message goes first', sent.m.length === 2 && sent.m[0].role === 'system' && sent.m[1].content === 'U' && sent.o.think === false, sent);

console.log('test-summary-model: ok');
process.exit(0);
