/**
 * capabilities: what a model can do, for the `+cap -cap` filters of a
 * selector (lib/gateway/selector.js, doc/15_DESIGNATORS.md).
 *
 * ```js
 * await learnCaps(client, remote, known);      // what the endpoint declares
 * capsList('gpt-4o');                          // ['tools', 'img']
 * capsOk('gpt-4o', { need: ['img'], not: [] }); // true
 * ```
 */

import { capabilitiesOf, loadModalities, modalityOf } from './modalities.js';
import { runtime } from '../session/runtime.js';

/* the tags in the order they are shown, and what each means */
export const CAP_TEXT = {
  tools: 'calls tools',
  img: 'reads images',
  aud: 'hears audio',
  vid: 'watches video',
  imggen: 'makes images',
  vidgen: 'makes video',
  tts: 'text to speech',
  stt: 'speech to text',
  emb: 'embeddings',
  dec: 'decision model',
  srch: 'search engine',
  fus: 'fusion panel',
};
export const CAPS = Object.keys(CAP_TEXT);

const bare = id => String(id).split('/').pop().replace(/:free$/, '');

/* Ollama's /api/show words */
const OLLAMA = { tools: 'tools', vision: 'img', audio: 'aud', speech: 'tts', image: 'imggen', embedding: 'emb' };
const MODALITY_IN = { image: 'img', audio: 'aud', video: 'vid' };
const MODALITY_OUT = { image: 'imggen', video: 'vidgen', audio: 'tts' };

/** the tags an entry of a /models list declares: ['tools', 'img'] */
export function capsOfEntry(m) {
  const a = m.architecture ?? {};
  return [
    ...(m.supports_tools === true || m.capabilities?.tools === true || m.supported_parameters?.includes('tools') ? ['tools'] : []),
    ...(m.supports_vision === true ? ['img'] : []),
    ...(a.input_modalities ?? []).map(k => MODALITY_IN[k]),
    ...(a.output_modalities ?? []).map(k => MODALITY_OUT[k]),
  ].filter(Boolean);
}

/** the tags of Ollama's capability words */
export const capsOfOllama = words => (words ?? []).map(w => OLLAMA[w]).filter(Boolean);

/* what the endpoint in use declared, by bare id */
const noted = new Map();

export const noteModelCaps = (id, caps) => noted.set(bare(id), new Set(caps));

/* notes what the endpoint declares.
 *
 *   object    client  asked per model when it is an Ollama client
 *   object[]  remote  listModels() entries with `caps`, or null
 *   string[]  known   the Ollama model names, or null
 */
export async function learnCaps(client, remote, known) {
  if(remote) for(const m of remote) noteModelCaps(m.name, m.caps ?? []);
  else if(known && client.capabilities) for(const name of known) noteModelCaps(name, capsOfOllama(await client.capabilities(name)));
}

const catalogs = new WeakMap();
let cached = null, cachedAt = 0;

/* the tags of the gateway's catalog, by bare id */
function catalog() {
  const list = runtime.gatewayRef?.modelsCached?.() ?? runtime.gateway?.modelsCached?.();
  if(!list) return new Map();

  if(!catalogs.has(list)) {
    const byId = new Map();
    for(const m of list) byId.set(bare(m.id), [...(byId.get(bare(m.id)) ?? []), ...capsOfEntry(m)]);
    catalogs.set(list, byId);
  }

  return catalogs.get(list);
}

/** the capability tags of a model in the order of CAPS: ['tools', 'img'] */
export function capsList(id, cache = loadModalities()) {
  const has = new Set([...capabilitiesOf(cache, id), ...(catalog().get(bare(id)) ?? []), ...(noted.get(bare(id)) ?? [])]);
  if(runtime.exploration?.get(id)?.toolOk) has.add('tools');
  /* a probed "no" beats every declaration */
  for(const [tag, kind] of [['img', 'image'], ['aud', 'audio']]) if(cache.models?.[id]?.[kind] && modalityOf(cache, id, kind) === false) has.delete(tag);
  return CAPS.filter(c => has.has(c));
}

export function hasCap(id, cap) {
  /* the file is read once for a whole list of models */
  if(!cached || Date.now() - cachedAt > 2000) (cached = loadModalities()), (cachedAt = Date.now());
  return capsList(id, cached).includes(cap);
}

/** does the model pass `need` and `not` */
export const capsOk = (id, { need, not }) => need.every(c => hasCap(id, c)) && !not.some(c => hasCap(id, c));
