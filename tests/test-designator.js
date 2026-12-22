/* test-designator.js: parsing `provider/model` with masks, where masks are allowed, and the two lookups (lib/gateway/designator.js). */
import { hasText, whereText } from '../lib/gateway/designator-views.js';
import { parseDesignator, allowsMask, matchesRow, rowsOf, resolvePin, modelsOf, providersOf, maskRe } from '../lib/gateway/designator.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-designator: ${what}`);
};

const providers = new Set(['kilo', 'nvidia', 'agnes']);
const P = t => parseDesignator(t, { providers });

/* parsing */
check('bare model is */model', P('qwen3.8-27b').provider === '*' && P('qwen3.8-27b').model === 'qwen3.8-27b');
check('provider/model', P('kilo/qwen3.8-27b').provider === 'kilo' && P('kilo/qwen3.8-27b').model === 'qwen3.8-27b');
check('provider/*', P('kilo/*').provider === 'kilo' && P('kilo/*').model === '*');
check('*/model and a model mask', P('*/qwen*').provider === '*' && P('qwen*').provider === '*' && P('qwen*').model === 'qwen*');
check('a model with a slash stays whole', P('poolside/laguna-xs-2.1').provider === '*' && P('poolside/laguna-xs-2.1').model === 'poolside/laguna-xs-2.1');
check('a known provider in front of a slashed model', P('nvidia/poolside/laguna-xs-2.1').provider === 'nvidia' && P('nvidia/poolside/laguna-xs-2.1').model === 'poolside/laguna-xs-2.1');
check('model with a colon', P('kilo/nvidia/x:free').model === 'nvidia/x:free');
check('key id', P('kilo#7/*').key === 7 && P('kilo#7/*').provider === 'kilo');
check('provider mask', P('k*/qwen').provider === 'k*');
check('routes are not designators', P('auto').route === 'auto' && P('auto:smart').route === 'auto:smart' && P('claude:phalanx').route === 'claude:phalanx');
check('errors', P('').error && P('a b').error && P('kilo/').error);

/* contexts */
check('pin: exact is fine', allowsMask(P('kilo/qwen3.8-27b'), 'pin') === null && allowsMask(P('qwen3.8-27b'), 'pin') === null);
check('pin: provider/* refused', /names one model/.test(allowsMask(P('kilo/*'), 'pin')));
check('pin: model mask refused', allowsMask(P('qwen*'), 'pin') !== null);
check('pin: a key refused', allowsMask(P('kilo#7/x'), 'pin') !== null);
check('skip: masks fine', allowsMask(P('kilo/*'), 'skip') === null && allowsMask(P('*/qwen*'), 'lookup') === null);
check('key scope needs one provider', allowsMask(P('qwen*'), 'key') !== null && allowsMask(P('kilo/qwen*'), 'key') === null);
check('tandem role: one model', allowsMask(P('qwen3.8-27b'), 'tandem') === null && allowsMask(P('kilo/*'), 'tandem') !== null && allowsMask(P('claude:x'), 'tandem') === null);

/* masks */
check('maskRe', maskRe('qwen*').test('qwen3.8-27b') && maskRe('q?en').test('qwen') && !maskRe('qwen').test('qwen3') && maskRe('a.b*').test('a.bc') && !maskRe('a.b').test('aXb'));

/* lookups */
const data = {
  catalog: [{ id: 'qwen3.8-27b' }, { id: 'glm-5.3' }],
  keys: [{ id: 1, platform: 'kilo', enabled: true }, { id: 7, platform: 'kilo', enabled: true, modelScope: ['qwen-r'] }, { id: 2, platform: 'agnes', enabled: true }, { id: 3, platform: 'agnes', enabled: false }],
  chain: [
    { platform: 'kilo', modelId: 'qwen-r', displayName: 'Qwen3.8-27B' },
    { platform: 'kilo', modelId: 'glm-r', displayName: 'GLM-5.3' },
    { platform: 'agnes', modelId: 'qwen3.8-27b', displayName: 'Qwen3.8-27B' },
    { platform: 'agnes', modelId: 'off', displayName: 'Off', enabled: false },
  ],
};
const idOf = n => ({ 'Qwen3.8-27B': 'qwen3.8-27b', 'GLM-5.3': 'glm-5.3' })[n] ?? n;
check('rows skip disabled', rowsOf(data, idOf).length === 3);
check('modelsOf kilo/*', modelsOf(P('kilo/*'), data, idOf).map(r => r.modelId).join() === 'qwen-r,glm-r');
const k7 = modelsOf(P('kilo#7/*'), data, idOf);
check('modelsOf kilo#7/* honours the key scope', k7.length === 1 && k7[0].modelId === 'qwen-r');
const who = providersOf(P('qwen3.8-27b'), data, idOf);
check('providersOf by catalog id', who.map(r => r.provider).join() === 'kilo,agnes' && who[0].keyIds.join() === '1,7' && who[1].keyIds.join() === '2');
check('providersOf with a mask', providersOf(P('*/glm*'), data, idOf).length === 1);
check('matchesRow ignores routes', matchesRow({ route: 'auto' }, who[0]) === false);

/* /model pin */
const plat = { 'qwen3.8-27b': ['kilo', 'agnes'], 'glm-5.3': ['kilo'] };
const pinOpts = { providers, isModel: t => t === 'nvidia/poolside/laguna-xs-2.1' || t in plat, platformsOf: m => plat[m] ?? null };
check('pin: a known model name is left alone', resolvePin('nvidia/poolside/laguna-xs-2.1', pinOpts).model === 'nvidia/poolside/laguna-xs-2.1' && !resolvePin('qwen3.8-27b', pinOpts).provider);
check('pin: provider/model is checked and split', resolvePin('kilo/qwen3.8-27b', pinOpts).provider === 'kilo' && resolvePin('kilo/qwen3.8-27b', pinOpts).model === 'qwen3.8-27b');
check('pin: the wrong provider', /not served by agnes/.test(resolvePin('agnes/glm-5.3', pinOpts).error));
check('pin: provider/* is no pin', /names one model/.test(resolvePin('kilo/*', pinOpts).error) && /\/gateway has kilo/.test(resolvePin('kilo/*', pinOpts).error));
check('pin: a masked model with a provider', !!resolvePin('kilo/qwen*', pinOpts).error);
check('pin: a model mask alone still passes through', resolvePin('qwen*', pinOpts).model === 'qwen*' && resolvePin('auto', pinOpts).model === 'auto');
check('pin: unknown platforms are not an error', resolvePin('kilo/other', { ...pinOpts, platformsOf: () => null }).provider === 'kilo');

/* the two views */
const w = whereText('qwen3.8-27b', data, idOf);
check('where lists providers and keys', /2 provider rows/.test(w) && /kilo\s+qwen-r \(qwen3.8-27b\)\s+keys 1, 7/.test(w) && /agnes\s+qwen3.8-27b\s+keys 2/.test(w));
check('where finds nothing', /no provider row serves it/.test(whereText('nope', data, idOf)));
check('where needs an argument', /^usage/.test(whereText('', data, idOf)) && /is a route/.test(whereText('auto', data, idOf)));
const h = hasText('kilo', data, idOf);
check('has a bare provider lists its models', /^kilo: 2 models/.test(h) && /qwen-r/.test(h) && /glm-r/.test(h));
const h7 = hasText('kilo#7', data, idOf);
check('has a key lists only its models', /kilo: 1 model for key 7/.test(h7) && !/glm-r/.test(h7));
check('has with a mask', /kilo: 1 model/.test(hasText('kilo/glm*', data, idOf)));
check('has refuses a model', /names no provider/.test(hasText('qwen3.8-27b', data, idOf)));
check('has: a disabled key serves nothing', /nothing served/.test(hasText('agnes#3', data, idOf)));

console.log('test-designator: ok');
