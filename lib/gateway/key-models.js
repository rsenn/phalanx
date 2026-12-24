/**
 * key-models: which models a gateway key can serve, and the set of models a
 * selection of keys reaches.
 *
 * ```js
 * const data = await loadKeyData(gateway);                       // { keys, chain, catalog }
 * const set = modelsOfKeys(data, [3, 7]);
 * set.models   // Map: catalog model id -> [{ platform, modelId, displayName, keyIds }]
 * set.ids      // Set of those catalog model ids
 * set.shared   // [{ platform, others: 2 }]  platforms where other enabled keys can serve a request, too
 * parseKeyScope('key:3,key:7')   // { ids: [3, 7] }, { off: true } for key:off, null when it is not one
 * resolveKeyScope(parseKeyScope('key:kilo#7/qwen*'), data)  // { ids: [7], masks, label: 'kilo#7/qwen*' }
 * ```
 *
 * A key serves the provider rows of its platform, those inside its model scope
 * when it has one (the dashboard's "limit this key to these models"). The
 * gateway picks the key of a request itself, there is no way to name one per
 * request: restricting the models to those of some keys is a restriction of
 * the harness's selection, and holds for the key only where it is the only
 * enabled key of its platform (shared tells where it is not).
 */

import { noteIpChange, saveCooldowns, loadCooldowns, loadAvailability, tightestLimit, kindsText, limitsText, limitedText, backText, untilText, recordLocalFailure, groupId, requestsLeftOf } from './availability.js';
import { runtime } from '../session/runtime.js';
import { allowsMask, parseDesignator } from './designator.js';
import { modelGlobRe } from '../match.js';

/** the gateway's keys, provider rows and model catalog (dashboard session needed) */
export async function loadKeyData(gateway) {
  const [keys, chain, catalog] = await Promise.all([gateway.api('/api/keys'), gateway.api('/api/fallback').catch(() => []), gateway.models()]);
  return { keys: Array.isArray(keys) ? keys : [], chain: Array.isArray(chain) ? chain : [], catalog: catalog ?? [] };
}

/* parseKeyScope: the syntax of `/model key:...`, before the gateway's keys are known.
 *
 *   key:3,key:7              { ids: [3, 7] }
 *   key:off                  { off: true }
 *   key:kilo#7/qwen*,key:3   { words: ['kilo#7/qwen*', 3] }  for resolveKeyScope
 *
 *   returns  one of the above, { error }, or null when the text is no key scope
 */
export function parseKeyScope(text) {
  const words = String(text ?? '').trim().split(/[,\s]+/).filter(Boolean);
  if(!words.length || !words.every(w => /^key:/.test(w))) return null;
  if(words.length === 1 && /^key:(off|none|)$/.test(words[0])) return { off: true };

  const out = [];
  for(const w of words) {
    const rest = w.slice(4);
    if(/^\d+$/.test(rest)) out.push(+rest);
    else if(/[#/]/.test(rest)) out.push(rest);
    else return { error: `"${w}" is not key:ID or key:PROVIDER[#ID][/MODEL] (/gateway keys shows the ids)` };
  }

  return out.every(x => typeof x === 'number') ? { ids: [...new Set(out)] } : { words: out };
}

/* resolveKeyScope: parseKeyScope's result against the gateway's data.
 *
 *   kilo#7/qwen*  key 7 of kilo, only its qwen models
 *   kilo/qwen*    every key of kilo, the same mask
 *
 *   object  p     { ids } or { words }
 *   object  data  { keys, chain } (loadKeyData)
 *
 *   returns  { ids, masks: Map id -> [mask], label } or { error }; an id without masks is whole
 */
export function resolveKeyScope(p, { keys, chain }) {
  const providers = new Set([...chain.map(r => r.platform), ...keys.map(k => k.platform)]);
  const whole = new Set();
  const masks = new Map();
  const ids = new Set();

  for(const word of p.words ?? p.ids) {
    if(typeof word === 'number') {
      ids.add(word);
      whole.add(word);
      continue;
    }

    const d = parseDesignator(word.includes('/') ? word : `${word}/*`, { providers });
    const bad = allowsMask(d, 'key');
    if(bad) return { error: `"${word}": ${bad}` };

    const own = keys.filter(k => k.platform === d.provider && (d.key == null || k.id === d.key)).map(k => k.id);
    if(!own.length) return { error: d.key != null ? `${d.provider} has no key ${d.key} (/gateway keys lists the ids)` : `${d.provider} has no key` };

    for(const id of own) {
      ids.add(id);
      if(d.model === '*') whole.add(id);
      else masks.set(id, [...(masks.get(id) ?? []), d.model]);
    }
  }

  for(const id of whole) masks.delete(id);

  return { ids: [...ids], masks, label: (p.words ?? p.ids).join(', ') };
}

/**
 * @param {{keys: object[], chain: object[], catalog: object[]}} data
 * @param {number[]} ids  key ids
 * @param {Map<number, string[]>} [masks]  model masks of the keys that are restricted to some
 * @returns {{keys: object[], missing: number[], models: Map<string, object[]>, ids: Set<string>, shared: {platform: string, others: number}[]}}
 */
export function modelsOfKeys({ keys, chain, catalog }, ids, masks = new Map()) {
  const picked = ids.map(id => keys.find(k => k.id === id)).filter(Boolean);
  const missing = ids.filter(id => !keys.some(k => k.id === id));
  const known = new Set(catalog.map(m => m.id));
  const models = new Map();

  for(const k of picked.filter(k => k.enabled)) {
    for(const r of chain) {
      if(r.platform !== k.platform || r.enabled === false) continue;
      if(Array.isArray(k.modelScope) && !k.modelScope.includes(r.modelId)) continue;

      const names = [groupId(r.displayName), r.modelId];
      if(masks.has(k.id) && !masks.get(k.id).some(m => names.some(n => modelGlobRe(m).test(n)))) continue;

      /* the catalog id a row is listed under (the gateway merges rows of one logical model, see availability.js) */
      for(const id of new Set(names)) {
        if(!known.has(id)) continue;
        const rows = models.get(id) ?? models.set(id, []).get(id);
        const row = rows.find(x => x.platform === r.platform && x.modelId === r.modelId) ?? rows[rows.push({ platform: r.platform, modelId: r.modelId, displayName: r.displayName, keyIds: [] }) - 1];
        if(!row.keyIds.includes(k.id)) row.keyIds.push(k.id);
      }
    }
  }

  const shared = [];
  for(const platform of new Set(picked.map(k => k.platform))) {
    const others = keys.filter(k => k.platform === platform && k.enabled && !ids.includes(k.id)).length;
    if(others) shared.push({ platform, others });
  }

  return { keys: picked, missing, models, ids: new Set(models.keys()), shared };
}

const infoIndex = new WeakMap();

// Moved from repl.js
export function modelInfo(id, gatewayRef) {
  const catalog = gatewayRef?.modelsCached() ?? [];
  const budgetRows = gatewayRef?.state?.budget?.models ?? [];
  let ix = infoIndex.get(budgetRows);

  if(!ix || ix.catalog !== catalog) {
    const byId = new Map(catalog.map(m => [m.id, m]));
    const used = new Map();
    const add = (key, b) => {
      const e = used.get(key) ?? used.set(key, { used: 0, budget: 0, rows: new Set() }).get(key);
      if(e.rows.has(b)) return;
      e.rows.add(b);
      e.used += b.used ?? 0;
      e.budget += b.budget ?? 0;
    };

    for(const b of budgetRows) {
      add(b.modelId, b);
      add(groupId(b.displayName ?? ''), b);
    }

    ix = { catalog, byId, used };
    infoIndex.set(budgetRows, ix);
  }

  const m = ix.byId.get(id);
  const u = ix.used.get(id);
  return { ctx: m?.context_window ?? m?.context_length, tools: m?.capabilities?.tools, used: u?.used ?? 0, budget: u?.budget ?? 0 };
}

/** the catalog id a model name from a route belongs to (a route names the provider row: kilo/nvidia/x:free) */
export function catalogId(name) {
  const { gatewayRef } = runtime;
  const ids = (gatewayRef?.modelsCached() ?? []).map(m => m.id);
  if(!name || ids.includes(name)) return name;
  return ids.find(n => name.includes(`/${n}`)) ?? ids.find(n => String(name).split("/").pop().startsWith(n)) ?? name;
}
