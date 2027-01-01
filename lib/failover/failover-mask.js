import { GatewaySelector, matchesSelector } from '../gateway/selector.js';
import { runtime } from '../session/runtime.js';
import { bareId } from '../data/model.js';

/* which models an automatic switch may pick. noFailover: none; failoverMask
 * (/model pin): only matching ones, which also beats noFailover.
 *
 *   mayFailover({ failoverMask: 'qwen3.8-27b' }, 'qwen/qwen3.8-27b:free') // true
 *   mayFailover({ failoverMask: 'qwen*' }, 'openai/gpt-oss-20b')          // false
 */

/** the model id without provider prefix and ':free' */
export const baseName = id => bareId(String(id).toLowerCase());

/** does a selector (`/model pin`) take the model */
export function matchesMask(mask, id) {
  const sel = GatewaySelector.parse(mask);
  return matchesSelector(sel, id, { platformsOf: m => runtime.availability?.byModel?.get(m)?.platforms ?? null });
}

/** may the session switch models by itself at all */
export const failoverAllowed = opts => !!opts.failoverMask || !opts.noFailover;

/** may an automatic switch move to model `id` */
export function mayFailover(opts, id) {
  if(!opts.failoverMask) return true;
  if(!id || /^(auto(:|$)|fusion$)/.test(id)) return false;
  return matchesMask(opts.failoverMask, id);
}
