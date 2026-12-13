/**
 * siblings: the models of the same family that the same provider serves, for a pinned model that is at its limit on
 * every key (the work stays on one kind of model and one provider, no other provider's model is picked).
 *
 * ```js
 * familyOf('gemini-3.5-flash')            // 'gemini-flash'
 * familyOf('gemini-3.1-flash-lite-preview') // 'gemini-flash-lite'
 * siblingsOf(av, 'gemini-3.5-flash', { exclude: [] })   // [{ id: 'gemini-3.6-flash', platform: 'google', left: 20 }, ...]
 * ```
 *
 *   returns  usable siblings, the newest version first, a preview after the final ones, a route with 3 or fewer day
 *            requests left (the reserve) left out
 */
import { requestsLeftOf } from './availability.js';

const VERSION = /^\d+(\.\d+)*$/;
const NOISE = /^(preview|latest|exp|experimental)$/;

/** the model name without version numbers and release words: gemini-3.5-flash -> gemini-flash */
export const familyOf = name => String(name).split('-').filter(p => !VERSION.test(p) && !NOISE.test(p)).join('-');

/** the first version number of a name as a number: gemini-3.5-flash -> 3.5, none -> 0 (a "latest" alias) */
export const versionOf = name => parseFloat(String(name).split('-').find(p => VERSION.test(p)) ?? '0') || 0;

export function siblingsOf(av, model, { exclude = [], reserve = 3 } = {}) {
  const home = av?.byModel.get(model);
  if(!home) return [];

  const family = familyOf(model);
  const out = [];

  for(const [id, e] of av.byModel) {
    if(id === model || exclude.includes(id) || id === 'auto' || id.startsWith('auto:') || familyOf(id) !== family) continue;
    if(e.blocked || e.status !== 'ready' || e.permanent) continue;

    const platform = (e.platforms ?? []).find(p => home.platforms?.includes(p));
    if(!platform) continue;

    const left = requestsLeftOf(av, e);
    if(left != null && left <= reserve) continue;

    out.push({ id, platform, left, version: versionOf(id), preview: /preview|exp/.test(id) });
  }

  return out.sort((a, b) => a.preview - b.preview || b.version - a.version || a.id.localeCompare(b.id));
}
