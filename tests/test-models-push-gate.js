/* test-models-push-gate.js: the web model rows are rebuilt only when an input moved */
import { modelsPushGate, ownModelRows } from '../lib/agent/models-push-key.js';
import { runtime } from '../lib/session/runtime.js';
import { keyScope } from '../lib/gateway/state.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-models-push-gate: ${what}`);
};
const list = () => [{ name: 'a', available: true, status: 'ok' }, { name: 'b', available: true, status: 'ok' }];

runtime.availability = { at: 1 };
const g = modelsPushGate(1000);
check('first call is stale', g.stale(list(), 'x', 0) === true);
check('same inputs, fresh list objects: not stale', g.stale(list(), 'x', 500) === false);
check('model flag changed: stale', g.stale([{ name: 'a', available: false }, { name: 'b', available: true, status: 'ok' }], 'x', 600) === true);
check('current model changed: stale', g.stale(list(), 'y', 700) === true);
check('maxAge passed: stale', g.stale(list(), 'y', 1800) === true);
check('right after: not stale', g.stale(list(), 'y', 1900) === false);
runtime.availability = { at: 2 };
check('gateway refresh (new availability): stale', g.stale(list(), 'y', 2000) === true);
g.reset();
check('reset: stale', g.stale(list(), 'y', 2001) === true);
keyScope.models = new Set(['a']);
keyScope.label = 'kilo/a';
g.stale(list(), 'y', 2002);
keyScope.label = 'kilo/b';
check('another key mask of the same size: stale', g.stale(list(), 'y', 2003) === true);
const ollama = { capabilities: async () => ['completion', 'vision', 'tools'] };
const [row] = await ownModelRows(ollama, 'gemma4:e4b', 'ollama');
check('own row: the model in use, its caps', row.name === 'gemma4:e4b' && row.caps.join() === 'tools,img' && row.platforms.join() === 'ollama');
check('own row: a client that tells nothing', (await ownModelRows({}, 'x', 'ollama'))[0].caps.length === 0);

console.log('test-models-push-gate: ok');
