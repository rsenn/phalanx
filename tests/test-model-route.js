/* test-model-route.js: which gateway rows /proxy on|off sets, and to what */
import { rowsOfModel, setModelRoute } from '../lib/gateway/model-route.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-model-route: ${what}`);
};

const rows = [
  { modelDbId: 1, platform: 'google', modelId: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash' },
  { modelDbId: 2, platform: 'puter', modelId: 'google/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash (Puter)' },
  { modelDbId: 3, platform: 'groq', modelId: 'qwen', displayName: 'Qwen' },
];
const ids = m => rowsOfModel(rows, m).map(r => r.modelDbId).join();

check('every provider of the model', ids('gemini-3.8-flash') === '1,2');
check('platform/model is one row', ids('puter/google/gemini-3.8-flash') === '2');
check('an unknown model', ids('nothing') === '');

const sent = [];
const gateway = { api: async (path, opts) => (opts ? void sent.push([path, opts.method, JSON.stringify(opts.body)]) : rows) };

const done = await setModelRoute(gateway, 'gemini-3.8-flash', 'off');
check('the platforms are told', done.platforms.join() === 'google,puter');
check('off is a direct route', sent.length === 2 && sent[0].join(' ') === '/api/models/1 PATCH {"egress":{"mode":"direct"}}');

sent.length = 0;
await setModelRoute(gateway, 'qwen', 'on');
check('on uses the global proxy address', sent[0][2] === '{"egress":{"mode":"proxy","proxyUrl":""}}');

sent.length = 0;
await setModelRoute(gateway, 'qwen', 'inherit');
check('inherit clears the route', sent[0][2] === '{"egress":null}');

console.log('test-model-route: ok');
