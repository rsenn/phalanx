/* test-thinking-level.js: an explicit think setting reaches each provider's request; a 400 on the field is retried once without it */
import * as std from 'std';
import { chatRound } from '../lib/agent/chat-round.js';
import { thinkFields } from '../lib/clients/openai-client.js';
import { thinkConfig } from '../lib/clients/gemini-client.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-thinking-level: ${what}`);
};

const seen = [];
const fake = (extra = {}, failFirst = null) => {
  let n = 0;
  return { model: 'm1', abort() {}, ...extra, chat: async (m, o) => { seen.push(o); if(failFirst && n++ < failFirst.times) throw failFirst.err(); return { content: 'ok' }; } };
};
const round = (client, opts, chatOptions = {}) => chatRound(client, [{ role: 'user', content: 'hi' }], { quiet: true, noFailover: true, stream: false, ...opts }, { current: null }, chatOptions);

const main = async () => {
  /* (a) chat-round forwards the setting; detect keeps the tier default */
  seen.length = 0;
  await round(fake(), { think: 'off' });
  check('off -> think:false', seen[0].think === false);
  await round(fake(), { think: 'high' });
  check('high -> think:high', seen[1].think === 'high');
  await round(fake(), { think: 'detect' });
  check('detect leaves it', seen[2].think === undefined);
  await round(fake(), { think: 'auto' });
  check('auto leaves it', seen[3].think === undefined);
  await round(fake(), {});
  check('unset leaves it', seen[4].think === undefined);

  /* (b) OpenAI-compatible table */
  check('openai off', thinkFields('openai', false).reasoning_effort === 'none');
  check('openai on', thinkFields('openai', true).reasoning_effort === 'high');
  check('openrouter low', thinkFields('openrouter', 'low').reasoning_effort === 'low');
  check('groq omits', Object.keys(thinkFields('groq', 'off')).length === 0 && Object.keys(thinkFields('groq', false)).length === 0);
  check('gateway (not in table) omits', Object.keys(thinkFields('freellm', true)).length === 0);
  check('openai auto omits', Object.keys(thinkFields('openai', 'auto')).length === 0);

  /* (c) Gemini */
  check('gemini high', thinkConfig('high').generationConfig.thinkingConfig.thinkingLevel === 'high');
  check('gemini true -> high', thinkConfig(true).generationConfig.thinkingConfig.thinkingLevel === 'high');
  check('gemini keeps generationConfig', thinkConfig('low', { temperature: 0.2 }).generationConfig.temperature === 0.2);
  check('gemini auto omits', Object.keys(thinkConfig('auto')).length === 0 && Object.keys(thinkConfig(false)).length === 0);

  /* (d) a 400 naming the field: one retry without it, then success */
  seen.length = 0;
  const bad = () => Object.assign(new Error('HTTP 400: Unknown name "thinkingLevel"'), { status: 400 });
  const r = await round(fake({}, { times: 1, err: bad }), { think: 'high' });
  check('retry succeeded', r.content === 'ok');
  check('two calls', seen.length === 2);
  check('first had the field', seen[0].think === 'high');
  check('retry dropped it', seen[1].think === 'auto');
  seen.length = 0;
  let thrown = false;
  try { await round(fake({}, { times: 5, err: bad }), { think: 'high' }); } catch(e) { thrown = true; }
  check('second failure falls through', thrown && seen.length === 2);

  /* (e) the Ollama client takes think per call */
  const src = std.loadFile('lib/clients/ollama-client.js');
  check('ollama chat takes think', /async chat\(messages, \{ think = this\.think/.test(src) && /async chatStream\(messages, \{ think = this\.think/.test(src));
};
main().then(() => console.log('test-thinking-level: ok'), e => { console.log(e.message); std.exit(1); });
