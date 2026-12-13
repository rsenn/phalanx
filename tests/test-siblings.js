/* test-siblings.js: same family, same provider, newest first, never a spent route */
import { familyOf, versionOf, siblingsOf } from '../lib/gateway/siblings.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-siblings: ${what}`);
};
check('family', familyOf('gemini-3.5-flash') === 'gemini-flash' && familyOf('gemini-flash-latest') === 'gemini-flash' && familyOf('gemini-3.1-flash-lite-preview') === 'gemini-flash-lite');
check('version', versionOf('gemini-3.6-flash') === 3.6 && versionOf('gemini-flash-latest') === 0);

const e = (platforms, over = {}) => ({ platforms, blocked: false, status: 'ready', rowKeys: [`${platforms[0]}/x`], ...over });
const av = {
  byModel: new Map([
    ['gemini-3.5-flash', e(['google'])],
    ['gemini-3.6-flash', e(['google'])],
    ['gemini-2.5-flash', e(['google'])],
    ['gemini-flash-latest', e(['google'])],
    ['gemini-3.7-flash-preview', e(['google'])],
    ['gemini-3.5-flash-lite', e(['google'])],
    ['gemini-9-flash', e(['other'])],
    ['gemini-3.4-flash', e(['google'], { blocked: true })],
  ]),
  rate: new Map(),
  budget: new Map(),
};
const s = siblingsOf(av, 'gemini-3.5-flash');
check('newest final first, preview after, aliases last', s.map(x => x.id).join() === 'gemini-3.6-flash,gemini-2.5-flash,gemini-flash-latest,gemini-3.7-flash-preview');
check('another provider, the lite tier and blocked ones are left out', !s.some(x => /9-flash|lite|3.4/.test(x.id)));
check('excluded ids are skipped', !siblingsOf(av, 'gemini-3.5-flash', { exclude: ['gemini-3.6-flash'] }).some(x => x.id === 'gemini-3.6-flash'));

av.rate.set('google/x', { rpd: { used: 19, limit: 20 } });
check('a route nearly out of day requests is left out', siblingsOf(av, 'gemini-3.5-flash').length === 0);
console.log('test-siblings: ok');
