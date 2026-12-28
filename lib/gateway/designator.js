/* designator: `[PROVIDER[#KEY]/]MODEL` with masks, the one reading of a routing name (doc/15_DESIGNATORS.md).
 *
 * ```js
 * const d = parseDesignator('kilo/qwen*', { providers });   // { provider: 'kilo', key: null, model: 'qwen*', ... }
 * allowsMask(d, 'pin');                                      // 'a pin names one model, not "qwen*"'
 * modelsOf(parseDesignator('kilo#7/*', { providers }), data) // what key 7 of kilo serves
 * providersOf(parseDesignator('qwen3.8-27b'), data)          // who serves it
 * ```
 *
 *   string  text         the designator as typed
 *   Set     providers    known provider ids; the first segment is a provider only if it is in here, is `*`, or has a mask
 *
 *   returns  { provider, key, model, text } (provider and model may hold masks `*` `?`, key is a number or null),
 *            { route } for auto, auto:X, fusion and claude:NAME, or { error } for text that is not a designator
 */

import { modelGlobRe } from '../match.js';

const hasMask = s => /[*?]/.test(s);

/* the items of a typed comma list, quotes and repeats dropped:
 * `"a, b,a"` -> `['a', 'b']`
 */
export function listItems(text) {
  const bare = s => s.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
  return [...new Set(bare(String(text ?? '')).split(',').map(bare).filter(Boolean))];
}

/** a mask as a RegExp: `*` any run, `?` one character, everything else literal */
export const maskRe = mask => new RegExp(`^${String(mask).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');

export function parseDesignator(text, { providers = new Set() } = {}) {
  const t = String(text ?? '').trim();

  if(!t) return { error: 'empty designator' };
  if(/^(auto(:[\w.-]+)?|fusion)$/.test(t) || /^claude:[\w.-]+$/.test(t)) return { route: t };
  if(/\s/.test(t)) return { error: `"${t}": a designator has no spaces` };

  const i = t.indexOf('/');
  if(i > 0) {
    const head = t.slice(0, i);
    const m = /^([^#]+)(?:#(\d+))?$/.exec(head);
    const provider = m?.[1];

    if(m && (provider === '*' || hasMask(provider) || providers.has(provider))) {
      const model = t.slice(i + 1);
      if(!model) return { error: `"${t}": nothing after the provider (use ${provider}/* for every model)` };
      return { provider, key: m[2] ? +m[2] : null, model, text: t };
    }
    if(/#/.test(head) && /^[^#]+#\d+$/.test(head) === false) return { error: `"${head}": expected PROVIDER#KEYID` };
  }

  return { provider: '*', key: null, model: t, text: t };
}

/**
 * allowsMask: whether a designator's masks are acceptable in a context.
 *
 *   string  context  'pin' | 'tandem' (one exact model), 'key' (exact provider, model mask), 'skip' | 'lookup' (anything)
 *
 *   returns  an error text, or null when it is fine
 */
export function allowsMask(d, context) {
  if(d.error) return d.error;
  if(d.route) return context === 'pin' || context === 'tandem' || context === 'skip' || context === 'lookup' ? null : `${d.route} is a route, not a model`;

  if(context === 'pin' || context === 'tandem') {
    if(hasMask(d.model)) return `${context === 'pin' ? 'a pin' : 'a role'} names one model, not "${d.model}"`;
    if(d.provider !== '*' && hasMask(d.provider)) return `the provider of a ${context === 'pin' ? 'pin' : 'role'} is one name or none, not "${d.provider}"`;
    if(d.key != null) return 'a key is not part of a pin: use /model key:ID';
  }
  if(context === 'key' && (d.provider === '*' || hasMask(d.provider))) return 'a key scope names one provider';

  return null;
}

/** whether one row `{ provider, modelId, catalogId, keyIds }` answers the designator */
export function matchesRow(d, row) {
  if(d.route || d.error) return false;
  if(d.provider !== '*' && !maskRe(d.provider).test(row.provider)) return false;
  if(d.key != null && !(row.keyIds ?? []).includes(d.key)) return false;
  const re = maskRe(d.model);
  return [row.modelId, row.catalogId].some(n => n && re.test(n));
}

/**
 * rowsOf: every (provider row, key) pair the gateway can serve, from its keys, provider rows and catalog.
 *
 *   object    data   { keys, chain, catalog } as gateway key data (lib/gateway/key-models.js loadKeyData)
 *   Function  idOf   (displayName) => catalog id; default identity (callers pass groupId)
 *
 *   returns  [{ provider, modelId, catalogId, keyIds }], disabled rows and keys left out, a key's modelScope honoured
 */
export function rowsOf({ keys = [], chain = [], catalog = [] }, idOf = x => x) {
  const known = new Set(catalog.map(m => m.id));
  const rows = [];

  for(const r of chain) {
    if(r.enabled === false) continue;
    const keyIds = keys.filter(k => k.enabled && k.platform === r.platform && (!Array.isArray(k.modelScope) || k.modelScope.includes(r.modelId))).map(k => k.id);
    const cid = [idOf(r.displayName), r.modelId].find(id => known.has(id)) ?? r.modelId;
    rows.push({ provider: r.platform, modelId: r.modelId, catalogId: cid, keyIds });
  }

  return rows;
}

/** the rows that answer a designator: with a provider or key it is "what does it serve", with a model "who serves it" */
export const lookup = (d, data, idOf) => rowsOf(data, idOf).filter(r => matchesRow(d, r));

/** which models a provider or key serves: kilo/ + a mask, kilo#7/ + a mask, or a mask over every provider */
export const modelsOf = lookup;

/** by which providers and keys a model is served: `qwen3.8-27b` */
export const providersOf = lookup;

/**
 * resolvePin: the model a `/model TEXT` pin means, when TEXT names a provider.
 *
 *   string    text       what the user typed
 *   Set       providers  known provider ids
 *   Function  isModel    (text) => true when TEXT is already a model name (slashed names such as nvidia/x/y)
 *   Function  platformsOf (model) => provider ids that serve it, or null when unknown
 *
 *   returns  { model } to go on with unchanged text, { model, provider } when a provider prefix was read, or { error }
 */
export function resolvePin(text, { providers, isModel, platformsOf }) {
  if(isModel(text)) return { model: text };

  const d = parseDesignator(text, { providers });
  if(d.error) return { error: d.error };
  if(d.route || d.provider === '*') return { model: text };

  const bad = allowsMask(d, 'pin');
  if(bad) return { error: `${bad} (/model skip ${text} and /gateway has ${d.provider} take masks)` };

  const plats = platformsOf(d.model);
  if(plats?.length && !plats.includes(d.provider)) return { error: `${d.model} is not served by ${d.provider} (/gateway where ${d.model})` };

  return { model: d.model, provider: d.provider };
}

/* what resolvePin needs to know, from the gateway's availability map and the listed model names.
 *
 *   Map    byModel  model id -> { platforms }, undefined without a gateway
 *   Array  names    further model names
 *
 *   returns  { providers, isModel, platformsOf }
 */
export const pinContext = (byModel, names = []) => ({
  providers: new Set([...(byModel?.values() ?? [])].flatMap(e => e.platforms ?? [])),
  isModel: t => !!byModel?.has(t) || names.includes(t),
  platformsOf: m => byModel?.get(m)?.platforms ?? null,
});

/**
 * skipMatches: the models a `/model skip|unskip PATTERN` means, among `names`.
 *
 *   gpt-*        every name the mask matches, whole (as `*` `?` of modelGlobRe)
 *   kilo/qwen*   the matching models kilo serves
 *
 * A skip is per model, not per route, so `every: true` (skip) takes a model
 * only when all its providers match; unskip takes it when any does.
 *
 *   string    pattern  what the user typed
 *   object    opts     { names, providers, platformsOf(name) => ids, every }
 *
 *   returns  { hit: names, kept: [{ name, others }] } or { error }
 */
export function skipMatches(pattern, { names, providers = new Set(), platformsOf = () => [], every = false }) {
  if(names.includes(pattern)) return { hit: [pattern], kept: [] };

  const whole = modelGlobRe(pattern);
  const hit = new Set(names.filter(n => whole.test(n)));
  const kept = [];
  const d = parseDesignator(pattern, { providers });

  if(d.key != null) return { error: `"${pattern}": the gateway picks the key, a skip cannot name one (/model key:${d.provider}#${d.key} restricts the choice)` };

  if(!d.error && !d.route && d.text !== d.model) {
    const provider = modelGlobRe(d.provider);
    const model = modelGlobRe(d.model);

    for(const name of names) {
      if(hit.has(name) || !model.test(name)) continue;

      const served = platformsOf(name) ?? [];
      const others = served.filter(p => !provider.test(p));

      if(d.provider === '*' || (served.length && !others.length)) hit.add(name);
      else if(served.length > others.length) {
        if(every) kept.push({ name, others });
        else hit.add(name);
      }
    }
  }

  return { hit: [...hit], kept };
}
