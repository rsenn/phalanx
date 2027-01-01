/* data model and gateway model: the parts of a name, and the gateway's facts */
import * as std from 'std';
import { Model, bareId } from '../lib/data/model.js';
import { GatewayModel } from '../lib/gateway/model.js';
import { runtime } from '../lib/session/runtime.js';
import { noteModelCaps } from '../lib/gateway/capabilities.js';

const same = (a, b, what) => {
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`test-data-model: ${what}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

const m = Model.fromRoute('kilo/nvidia/X:free');
same([m.provider, m.id, m.bare, m.key, m.free, String(m)], ['kilo', 'nvidia/X:free', 'X', 'x', true, 'kilo/nvidia/X:free'], 'route');
const plain = new Model('qwen3:8b');
same([plain.provider, plain.bare, plain.free, String(plain)], [null, 'qwen3:8b', false, 'qwen3:8b'], 'id alone');
same(Model.fromRoute('gpt-4o').id, 'gpt-4o', 'route without a provider');
same(bareId('a/b/c:free'), 'c', 'bare id');

runtime.availability = { byModel: new Map([['test-only-model', { platforms: ['groq', 'kilo'] }]]) };
noteModelCaps('test-only-model', ['tools']);
const g = GatewayModel.fromRoute('groq/test-only-model');
same([g instanceof GatewayModel, g.platforms, g.routes], [true, ['groq', 'kilo'], ['groq/test-only-model', 'kilo/test-only-model']], 'served by');
same([g.has('tools'), g.fits({ need: ['tools'], not: [] }), g.fits({ need: [], not: ['tools'] })], [true, true, false], 'capabilities');
same(new GatewayModel('nobody').platforms, [], 'unknown model');

const dir = import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '') || './';
same(/^import\b/m.test(std.loadFile(`${dir}../lib/data/model.js`)), false, 'the pure model imports nothing');

console.log('ok test-data-model');
