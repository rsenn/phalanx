/* test-bridge-limits.js: the site limits read from chat-bridge */
import { siteLimits } from '../lib/planner/bridge-limits.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-bridge-limits: ${what}`);
};
const asked = [];
const entry = more => async url => (asked.push(url), { data: [more] });
const where = { bridgeUrl: 'http://b/v1', site: 'qwen' };

let r = await siteLimits({ ...where, get: entry({ max_chars: { value: 24000, source: 'learned' }, blocked: 'quota', reset_at: 5 }) });
check('a learned size', r.maxChars === 24000 && r.blocked === 'quota' && r.resetAt === 5);
check('asked for the site', asked[0] === 'http://b/v1/limits?model=qwen');
check('a start value only advises', (await siteLimits({ ...where, get: entry({ max_chars: { value: 12000, source: 'start' } }) })).maxChars === null);
check('an older bridge', (await siteLimits({ ...where, get: async () => null })).maxChars === null);
check('no bridge', (await siteLimits({ ...where, get: async () => Promise.reject(new Error('down')) })).blocked === null);

console.log('test-bridge-limits: ok');
