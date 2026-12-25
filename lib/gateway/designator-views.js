/* the text of `/gateway where MODEL` and `/gateway has PROVIDER[#KEY]` (doc/15_DESIGNATORS.md), pure over the gateway's key data.
 *
 *   where qwen3.8-27b    by which providers and keys a model is served
 *   has kilo#7           which models a provider (or one of its keys) serves
 *
 *   string    arg   what the user typed after the verb
 *   object    data  { keys, chain, catalog } (loadKeyData)
 *   Function  idOf  displayName -> catalog id (groupId)
 *
 *   returns  the text, or an error line starting with `error:`
 */
import { allowsMask, lookup, parseDesignator } from './designator.js';

const providersOf = data => new Set([...data.chain.map(r => r.platform), ...data.keys.map(k => k.platform)]);

/** `kilo` -> `kilo/*`, `kilo#7` -> `kilo#7/*`; anything with a slash is left alone */
const asProvider = (arg, providers) => {
  const head = arg.split('#')[0];
  return !arg.includes('/') && (providers.has(head) || /[*?]/.test(head)) ? `${arg}/*` : arg;
};

const keysText = ids => (ids.length ? `keys ${ids.join(', ')}` : 'no usable key');

export function whereText(arg, data, idOf) {
  if(!arg) return 'usage: /gateway where MODEL  (a model or a mask: qwen3.8-27b, qwen*, kilo/qwen*)';
  const providers = providersOf(data);
  const d = parseDesignator(arg, { providers });
  const bad = allowsMask(d, 'lookup');
  if(bad) return `error: ${bad}`;
  if(d.route) return `error: ${d.route} is a route, not a model`;

  const rows = lookup(d, data, idOf);
  if(!rows.length) return `${arg}: no provider row serves it (/gateway models lists the catalog)`;

  const w = Math.max(...rows.map(r => r.provider.length));
  return [`${arg}: ${rows.length} provider row${rows.length === 1 ? '' : 's'}`, ...rows.map(r => `  ${r.provider.padEnd(w)}  ${r.modelId}${r.catalogId !== r.modelId ? ` (${r.catalogId})` : ''}  ${keysText(r.keyIds)}`)].join('\n');
}

export function hasText(arg, data, idOf) {
  if(!arg) return 'usage: /gateway has PROVIDER[#KEY]  (kilo, kilo#7, k*, or kilo/qwen*)';
  const providers = providersOf(data);
  const d = parseDesignator(asProvider(arg, providers), { providers });
  const bad = allowsMask(d, 'lookup');
  if(bad) return `error: ${bad}`;
  if(d.provider === '*') return `error: "${arg}" names no provider (has PROVIDER[#KEY]; where MODEL finds providers)`;

  const rows = lookup(d, data, idOf);
  if(!rows.length) return `${arg}: nothing served${d.key != null ? ` (is key ${d.key} enabled, and does its model scope allow any row?)` : ''}`;

  const by = new Map();
  for(const r of rows) (by.get(r.provider) ?? by.set(r.provider, []).get(r.provider)).push(r);

  return [...by].map(([p, rs]) => `${p}: ${rs.length} model${rs.length === 1 ? '' : 's'}${d.key != null ? ` for key ${d.key}` : ''}\n${rs.map(r => `  ${r.modelId}${r.catalogId !== r.modelId ? ` (${r.catalogId})` : ''}  ${d.key != null ? '' : keysText(r.keyIds)}`.trimEnd()).join('\n')}`).join('\n');
}
