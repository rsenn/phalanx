/**
 * selector: `[PROVIDERS/]MODELS [+cap -cap]`, the one reading of "which
 * models" (doc/15_DESIGNATORS.md).
 *
 * ```js
 * const s = parseSelector('kilo,groq/qwen*,glm* -tools', { providers });
 * // { providers: ['kilo','groq'], models: ['qwen*','glm*'], need: [], not: ['tools'] }
 * matchesSelector(s, 'qwen3.8-27b', { platformsOf }); // served by one of them, passes the filters
 * formatSelector(s);                                  // the text again
 * ```
 *
 *   Set       providers    known provider ids, a prefix is read only if it names these
 *   Function  isModel      (text) => true for a model name, which is never split
 *   Function  platformsOf  (id) => provider ids that serve it
 *   boolean   partial      a name without a mask matches as a part of a name
 *
 *   parseSelector returns the object, or { error }
 */

import { CAPS, capsOk } from './capabilities.js';
import { maskRe } from './designator.js';
import { runtime } from '../session/runtime.js';

const ALIAS = { image: 'img', audio: 'aud', video: 'vid', tool: 'tools' };
const isMask = s => /[*?]/.test(s);
const list = s => [...new Set(s.split(',').map(x => x.trim().replace(/^(["'])(.*)\1$/, '$2').trim()).filter(Boolean))];

/* is `name` a provider list item: a known id, or a mask over some */
const isProvider = (name, providers) => name === '*' || providers.has(name) || (isMask(name) && [...providers].some(p => maskRe(name).test(p)));

export function parseSelector(text, { providers = new Set(), isModel = () => false } = {}) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  const first = words.findIndex(w => /^[+-]./.test(w));
  const need = [], not = [];

  for(const word of first < 0 ? [] : words.slice(first)) {
    if(!/^[+-]./.test(word)) return { error: `"${word}": the +cap -cap filters go at the end` };
    const tag = word.slice(1).toLowerCase().replace(/,$/, '');
    const cap = ALIAS[tag] ?? tag;
    if(!CAPS.includes(cap)) return { error: `${word}: not a capability (${CAPS.map(c => `+${c}`).join(' ')})` };
    (word[0] === '+' ? need : not).push(cap);
  }

  let body = (first < 0 ? words : words.slice(0, first)).join(' ').replace(/^(["'])(.*)\1$/, '$2');
  let from = [];
  const slash = body.indexOf('/');

  if(slash > 0 && !isModel(body)) {
    const head = list(body.slice(0, slash));
    const key = head.find(h => /#\d+$/.test(h) && providers.has(h.split('#')[0]));

    if(key) return { error: `"${key}": the gateway picks the key, a selector cannot name one (/model key:${key} restricts the choice)` };

    if(head.length && head.every(h => isProvider(h, providers))) {
      from = head;
      body = body.slice(slash + 1);
      if(!body.trim()) return { error: `"${text.trim()}": nothing after the provider (use ${from.join(',')}/* for every model)` };
    }
  }

  const models = list(body);
  const late = models.find(m => m.includes('/') && !isModel(m) && providers.has(m.split('/')[0]));

  if(late) return { error: `"${late}": the providers go once, in front of the whole list (kilo,groq/a,b)` };

  return { providers: from, models, need, not };
}

/** the text of a selector: parseSelector() reads it back */
export function formatSelector({ providers = [], models = [], need = [], not = [] }) {
  const front = providers.length ? `${providers.join(',')}/` : '';
  return [front + (models.join(',') || '*'), ...need.map(c => `+${c}`), ...not.map(c => `-${c}`)].join(' ');
}

const bare = id => String(id).split('/').pop().replace(/:free$/, '');

/** does one item of the model list name this id (full or without prefix and `:free`) */
export function matchesModel(item, id, partial = false) {
  const names = [String(id), bare(id)].map(n => n.toLowerCase());
  const m = item.toLowerCase();

  if(isMask(m)) return names.some(n => maskRe(m).test(n));
  return names.some(n => (partial ? n.includes(m) : n === m));
}

export function matchesSelector(s, id, { platformsOf = () => null, partial = false } = {}) {
  if(s.error) return false;
  if(s.models.length && !s.models.some(m => matchesModel(m, id, partial))) return false;

  if(s.providers.length) {
    const served = platformsOf(id) ?? [];
    if(!served.some(p => s.providers.some(q => maskRe(q).test(p)))) return false;
  }

  return capsOk(id, s);
}

/* what parsing and matching need to know, from the gateway's availability.
 *
 *   Array  names  further model names
 */
export function selectorContext(names = []) {
  const byModel = runtime.availability?.byModel;

  return {
    providers: new Set([...(byModel?.values() ?? [])].flatMap(e => e.platforms ?? [])),
    isModel: t => !!byModel?.has(t) || names.includes(t),
    platformsOf: m => byModel?.get(m)?.platforms ?? null,
  };
}

/** does the pin take tool models out; then no tools are offered either */
export const excludesTools = mask => !!mask && !!parseSelector(mask, selectorContext()).not?.includes('tools');

/** are tools kept from the model: --no-tools, or a pin with `-tools` */
export const noTools = opts => !!opts.noTools || excludesTools(opts.failoverMask);
