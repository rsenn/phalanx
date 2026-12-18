/* test-pick-next-tools.js: pickNext never picks a model whose row has supportsTools=false */
import { pickNext } from '../lib/failover/standby.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-pick-next-tools: ${what}`);
};
const entry = id => ({ blocked: false, status: 'ready', platforms: ['p'], id });
const av = { byModel: new Map([['kimi', entry('kimi')], ['other', entry('other')]]), rate: new Map() };
const api = {
  '/api/fallback/routing': { scores: [
    { enabled: true, modelDbId: 1, modelId: 'kimi', platform: 'p', displayName: 'Kimi', score: 9 },
    { enabled: true, modelDbId: 2, modelId: 'other', platform: 'p', displayName: 'Other', score: 5 },
  ] },
  '/api/fallback': [{ modelDbId: 1, modelId: 'kimi', supportsTools: false }, { modelDbId: 2, modelId: 'other', supportsTools: true }],
};
const gateway = { dashboard: true, api: async p => api[p], models: async () => [] };

check('non-tool model skipped', (await pickNext(gateway, av))?.id === 'other');
console.log('test-pick-next-tools: ok');
