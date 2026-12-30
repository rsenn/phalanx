/* test-skip-designator.js: what `/model skip|unskip PATTERN` puts on cooldown and takes off it. */
import './own-cache.js';
import { skipModels } from '../lib/gateway/model-pick.js';
import { unskipModels } from '../lib/gateway/skips.js';
import { skippedModels } from '../lib/gateway/state.js';
import { skipMatches } from '../lib/gateway/designator.js';
import { skipList } from '../lib/commands/model-skip.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-skip-designator: ${what}`);
};
const known = ['gpt-4', 'gpt-5', 'qwen-r', 'nvidia/poolside/laguna', 'kilo/nvidia/x:free', 'auto'];
const skipped = () => [...skippedModels.keys()].sort().join();
const skip = p => {
  skippedModels.clear();
  return skipModels(p, 'manual', known, 60000);
};

check('exact name', skip('qwen-r') === 1 && skipped() === 'qwen-r');
check('glob', skip('gpt-*') === 2 && skipped() === 'gpt-4,gpt-5');
check('slashed exact name', skip('nvidia/poolside/laguna') === 1);
check('mask over slashed ids', skip('*/x*') === 1 && skipped() === 'kilo/nvidia/x:free');
check('route name', skip('auto') === 1);
check('nothing', skip('nope') === 0 && skipped() === '');

skip('gpt-*');
check('unskip glob', unskipModels('gpt-?') === 2 && skipped() === '');
check('unskip nothing', unskipModels('gpt-4') === 0);

/* the designator reading of a typed pattern */
const plats = { 'qwen-r': ['kilo'], 'qwen-s': ['kilo', 'groq'], 'gpt-4': ['openai'], 'nvidia/poolside/laguna': ['nvidia'], auto: [] };
const names = [...Object.keys(plats), 'kilo/nvidia/x:free'];
const providers = new Set(['kilo', 'groq', 'openai', 'nvidia']);
const m = (p, every = true) => skipMatches(p, { names, providers, platformsOf: n => plats[n], every });
const hits = (p, every) => m(p, every).hit.sort().join();

check('an exact slashed name is not split', hits('nvidia/poolside/laguna') === 'nvidia/poolside/laguna');
check('skip kilo/*: only what kilo alone serves, plus literal names', hits('kilo/*') === 'kilo/nvidia/x:free,qwen-r');
check('and says what stayed', m('kilo/*').kept.map(k => `${k.name}:${k.others}`).join() === 'qwen-s:groq');
check('unskip kilo/*: any provider counts', hits('kilo/*', false) === 'kilo/nvidia/x:free,qwen-r,qwen-s');
check('*/qwen* is any provider', hits('*/qwen*') === 'qwen-r,qwen-s');
check('provider mask', hits('k*/qwen-r') === 'qwen-r');
check('no platforms known: not taken by a provider', hits('kilo/auto') === '');
check('a route by its name', hits('auto') === 'auto');
check('a key is refused', !!m('kilo#7/*').error);

skippedModels.clear();
check('picked names are skipped as given', skipModels('kilo/*', 'manual', known, 60000, ['qwen-r']) === 1 && skipped() === 'qwen-r');
check('and unskipped', unskipModels('kilo/*', ['qwen-r']) === 1 && skipped() === '');

/* a comma list: one provider list in front covers every item */
const opts = { names, providers, platformsOf: n => plats[n], every: true };
check('list: all items', skipList('qwen-r, gpt-*', opts).hit.sort().join() === 'gpt-4,qwen-r');
check('list: a dead item is named', skipList('qwen-r,nope', opts).error?.includes('nope'));
check('list: under one provider', skipList('kilo/qwen-r,qwen-s', opts).hit.join() === 'qwen-r' && skipList('kilo/qwen-r,qwen-s', opts).kept[0].name === 'qwen-s');
check('a provider list takes what only they serve', skipList('kilo,groq/qwen*', opts).hit.sort().join() === 'qwen-r,qwen-s');
check('a key is refused in a list', /picks the key/.test(skipList('kilo#7/*', opts).error));

check('unskip: an expired item does not stop the rest', skipList('qwen-r,nope', { ...opts, every: false }).hit.join() === 'qwen-r');

console.log('test-skip-designator: ok');
