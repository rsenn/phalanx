import { matchesSelector, parseSelector, selectorContext } from '../gateway/selector.js';

/* which models an automatic switch may pick. noFailover: none; failoverMask
 * (/model pin): only matching ones, which also beats noFailover.
 *
 *   mayFailover({ failoverMask: 'qwen3.8-27b' }, 'qwen/qwen3.8-27b:free') // true
 *   mayFailover({ failoverMask: 'qwen*' }, 'openai/gpt-oss-20b')          // false
 */

/** the model id without provider prefix and ':free' */
export const baseName = id => String(id).split('/').pop().replace(/:free$/, '').toLowerCase();

/** does a selector (`/model pin`) take the model */
export function matchesMask(mask, id) {
  const ctx = selectorContext();
  return matchesSelector(parseSelector(mask, ctx), id, ctx);
}

/** may the session switch models by itself at all */
export const failoverAllowed = opts => !!opts.failoverMask || !opts.noFailover;

/** may an automatic switch move to model `id` */
export function mayFailover(opts, id) {
  if(!opts.failoverMask) return true;
  if(!id || /^(auto(:|$)|fusion$)/.test(id)) return false;
  return matchesMask(opts.failoverMask, id);
}
