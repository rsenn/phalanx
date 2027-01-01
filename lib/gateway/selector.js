/**
 * selector: `[PROVIDERS/]MODELS [+cap -cap]`, the one reading of "which
 * models" (doc/15_DESIGNATORS.md, doc/25_SELECTORS.md step 3).
 *
 * ```js
 * const s = ModelSelector.parse('kilo,groq/qwen*,glm* -tools', ctx);
 * // or { error }
 * s.toString();                      // 'kilo,groq/qwen*,glm* -tools'
 * s.select(models, env);             // [3, 7, 9]  positions, ascending
 * s.matches(one, env);               // true / false
 * s.withFilter('+img');              // a new one; withItem, withScope, without
 * ```
 *
 *   SCOPES  known providers; another `x/` is part of the model name
 *   ITEMS   names, masks (comma list), `*` or empty for all
 *   FILTER  +cap -cap  (capabilities from CAPS)
 */
import { CAPS, CAP_TEXT, capsOk, hasCap } from './capabilities.js';
import { ModelSelector } from '../selector/model.js';
import { runtime } from '../session/runtime.js';
import { maskRe } from './designator.js';
import { bareId } from '../data/model.js';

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
    hasCap,
  };
}

/**
 * GatewaySelector extends ModelSelector, filling ctx and env from runtime
 * so callers no longer pass selectorContext() around.
 */
export class GatewaySelector extends ModelSelector {
  static parse(text, ctx = {}) {
    /* the names are known without the gateway: a -tools pin holds at once */
    const full = { ...selectorContext(), caps: CAPS, ...ctx };
    const sel = super.parse(text, full);
    if(sel.error) return sel;

    const late = sel.items.map(i => i.text).find(m => m.includes('/') && !full.isModel(m) && full.providers.has(m.split('/')[0]));
    return late ? { error: `"${late}": the providers go once, in front of the whole list (kilo,groq/a,b)` } : sel;
  }

  /* a model's own name, `nvidia/x:free`, is not split at its slash */
  static readScopes(head, ctx) {
    return ctx.isModel?.(head) ? { scopes: [], head } : super.readScopes(head, ctx);
  }

  /* `kilo#7` names a key the gateway picks, not a provider */
  static scope(word, ctx) {
    const prov = word.split('#')[0];

    if(/#\d+$/.test(word) && ctx.providers?.has(prov)) return { error: `"${word}": the gateway picks the key, a selector cannot name one (/model key:${word} restricts the choice)` };
    const scope = super.scope(word, ctx);
    return scope?.error ? null : scope;
  }
}

/* Compatibility exports for old importers */
export function parseSelector(text, ctx = {}) {
  const sel = GatewaySelector.parse(text, ctx);
  return addCompat(sel);
}

/* Add getters to the ModelSelector instance to match old API */
function addCompat(sel) {
  if(sel.error) return sel;
  return {
    ...sel,
    providers: sel.scopes,
    models: sel.items.map(i => i.value?.name ?? i.text),
    need: sel.filters.filter(f => f.value.op === '+').map(f => f.value.value),
    not: sel.filters.filter(f => f.value.op === '-').map(f => f.value.value),
  };
}

export function formatSelector({ providers = [], models = [], need = [], not = [] }) {
  const front = providers.length ? `${providers.join(',')}/` : '';
  return [front + (models.join(',') || '*'), ...need.map(c => `+${c}`), ...not.map(c => `-${c}`)].join(' ');
}

/* Match a single model id against a selector object (old API) */
export function matchesSelector(s, id, { platformsOf = () => null, partial = false } = {}) {
  if(s.error) return false;
  // Support both old object and new ModelSelector instance
  const models = s.models ?? s.items?.map(i => i.value?.name ?? i.text) ?? [];
  const providers = s.providers ?? s.scopes ?? [];
  const need = s.need ?? s.filters?.filter(f => f.value.op === '+').map(f => f.value.value) ?? [];
  const not = s.not ?? s.filters?.filter(f => f.value.op === '-').map(f => f.value.value) ?? [];

  if(models.length && !models.some(m => matchesModel(m, id, partial))) return false;

  if(providers.length) {
    const served = platformsOf(id) ?? [];
    if(!served.some(p => providers.some(q => maskRe(q).test(p)))) return false;
  }

  return capsOk(id, { need, not });
}

/** does one item of the model list name this id (full or without prefix and `:free`) */
function matchesModel(item, id, partial = false) {
  const isMask = s => /[*?]/.test(s);
  const names = [String(id), bareId(id)].map(n => n.toLowerCase());
  const m = item.toLowerCase();

  if(isMask(m)) return names.some(n => maskRe(m).test(n));
  return names.some(n => (partial ? n.includes(m) : n === m));
}

/** does the pin take tool models out; then no tools are offered either */
export const excludesTools = mask => !!mask && !!parseSelector(mask).not?.includes('tools');

/** are tools kept from the model: --no-tools, or a pin with `-tools` */
export const noTools = opts => !!opts.noTools || excludesTools(opts.failoverMask);
