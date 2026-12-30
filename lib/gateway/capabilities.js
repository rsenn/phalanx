/**
 * capabilities: what a model can do, for the `+cap -cap` filters of a
 * selector (lib/gateway/selector.js, doc/15_DESIGNATORS.md).
 *
 * ```js
 * capsList('gpt-4o');                          // ['tools', 'img']
 * capsOk('gpt-4o', { need: ['img'], not: [] }); // true
 * ```
 */

import { capabilitiesOf, loadModalities } from './modalities.js';
import { runtime } from '../session/runtime.js';

export const CAPS = ['tools', 'img', 'aud', 'vid', 'emb', 'dec', 'srch', 'fus'];
const ALIAS = { image: 'img', audio: 'aud', video: 'vid', tool: 'tools' };

const bare = id => String(id).split('/').pop().replace(/:free$/, '');
const catalogs = new WeakMap();
let cached = null, cachedAt = 0;

/* the ids the catalog says take tools */
function toolCatalog() {
  const list = runtime.gatewayRef?.modelsCached?.() ?? runtime.gateway?.modelsCached?.();
  if(!list) return new Set();
  if(!catalogs.has(list)) catalogs.set(list, new Set(list.filter(m => m.capabilities?.tools === true).map(m => bare(m.id))));
  return catalogs.get(list);
}

export function hasCap(id, cap) {
  if(cap === 'tools') return toolCatalog().has(bare(id)) || !!runtime.exploration?.get(id)?.toolOk;
  /* the file is read once for a whole list of models */
  if(!cached || Date.now() - cachedAt > 2000) (cached = loadModalities()), (cachedAt = Date.now());
  return capabilitiesOf(cached, id).includes(cap);
}

/** the capability tags to show, `tools` first: ['tools', 'img'] */
export function capsList(id, cache) {
  const rest = capabilitiesOf(cache ?? loadModalities(), id);
  return hasCap(id, 'tools') ? ['tools', ...rest] : rest;
}

/** does the model pass `need` and `not` */
export const capsOk = (id, { need, not }) => need.every(c => hasCap(id, c)) && !not.some(c => hasCap(id, c));
