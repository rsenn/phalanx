/**
 * capabilities: the `+cap -cap` words of a model specifier (doc/15_DESIGNATORS.md).
 *
 * ```js
 * splitSpec('deepseek* -tools +image');   // { name: 'deepseek*', need: ['img'], not: ['tools'] }
 * capsOk('gpt-4o', spec);                 // true when the model passes the filters
 * excludesTools('a* -tools, b -tools');   // true: every item rules tool models out
 * ```
 */

import { capabilitiesOf, loadModalities } from './modalities.js';
import { listItems } from './designator.js';
import { runtime } from '../session/runtime.js';

export const CAPS = ['tools', 'img', 'aud', 'vid', 'emb', 'dec', 'srch', 'fus'];
const ALIAS = { image: 'img', audio: 'aud', video: 'vid', tool: 'tools' };

/* one specifier item apart; a missing name part is `*`, or `empty` where the caller wants ''.
 *
 *   returns  { name, need, not } or { error } for an unknown word
 */
export function splitSpec(item, empty = '*') {
  const name = [], need = [], not = [];

  for(const word of String(item ?? '').trim().split(/\s+/).filter(Boolean)) {
    const sign = word[0];
    if(sign !== '+' && sign !== '-') {
      name.push(word);
      continue;
    }
    const tag = word.slice(1).toLowerCase();
    const cap = ALIAS[tag] ?? tag;
    if(!CAPS.includes(cap)) return { error: `${word}: not a capability (${CAPS.map(c => `+${c}`).join(' ')})` };
    (sign === '+' ? need : not).push(cap);
  }

  return { name: name.join(' ') || empty, need, not };
}

/** has the text any capability word */
export const hasFilter = text => /(^|[\s,])[+-][a-z]/i.test(String(text ?? ''));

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

/** does the model pass the filters of a splitSpec() result */
export const capsOk = (id, { need, not }) => need.every(c => hasCap(id, c)) && !not.some(c => hasCap(id, c));

export function excludesTools(mask) {
  const items = listItems(mask ?? '');
  return !!items.length && items.every(i => splitSpec(i).not?.includes('tools'));
}

/** are tools kept from the model: --no-tools, or a pin that rules tool models out */
export const noTools = opts => !!opts.noTools || excludesTools(opts.failoverMask);
