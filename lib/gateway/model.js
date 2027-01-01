/* gateway model: a Model with what the gateway knows of its id.
 *
 * ```js
 * const m = new GatewayModel('qwen3.8-27b');
 * m.platforms;                   // ['groq', 'kilo']
 * m.routes;                      // ['groq/qwen3.8-27b', 'kilo/qwen3.8-27b']
 * m.fits({ need: ['img'], not: [] });
 * ```
 */

import { Model } from '../data/model.js';
import { runtime } from '../session/runtime.js';
import { capsList, capsOk, hasCap } from './capabilities.js';
import { isDegraded } from './latency.js';
import { rateOf } from './rating.js';

export class GatewayModel extends Model {
  /* who serves it, by the last availability report */
  get platforms() {
    return runtime.availability?.byModel.get(this.id)?.platforms ?? [];
  }

  get routes() {
    return this.platforms.map(p => String(new Model(this.id, p)));
  }

  get caps() {
    return capsList(this.id);
  }

  has(cap) {
    return hasCap(this.id, cap);
  }

  fits(filter) {
    return capsOk(this.id, filter);
  }

  /* 0..100, null when unrated */
  get rating() {
    return rateOf(this.id);
  }

  get degraded() {
    return isDegraded(this.id);
  }
}
