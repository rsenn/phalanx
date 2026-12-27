import { modelGlobRe, isModelGlob } from '../match.js';

/* which models an automatic switch may pick. noFailover: none; failoverMask
 * (/model pin): only matching ones, which also beats noFailover.
 *
 *   mayFailover({ failoverMask: 'qwen3.8-27b' }, 'qwen/qwen3.8-27b:free') // true
 *   mayFailover({ failoverMask: 'qwen*' }, 'openai/gpt-oss-20b')          // false
 */

/** the model id without provider prefix and ':free' */
export const baseName = id => String(id).split('/').pop().replace(/:free$/, '').toLowerCase();

/** a glob or a model name, against the full id and the base name */
export function matchesMask(mask, id) {
  const m = String(mask).toLowerCase();
  const names = [String(id).toLowerCase(), baseName(id)];
  if(isModelGlob(m)) {
    const re = modelGlobRe(m);
    return names.some(n => re.test(n));
  }
  return names.includes(m);
}

/** may the session switch models by itself at all */
export const failoverAllowed = opts => !!opts.failoverMask || !opts.noFailover;

/** may an automatic switch move to model `id` */
export function mayFailover(opts, id) {
  if(!opts.failoverMask) return true;
  if(!id || /^(auto(:|$)|fusion$)/.test(id)) return false;
  return matchesMask(opts.failoverMask, id);
}
