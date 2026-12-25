/**
 * modalities: which gateway models take images and audio (rules in
 * doc/09_MODALITIES.md). /v1/models has no such field; the dashboard has
 * `supportsVision` (/api/models) and the speech lists (/api/media), and a
 * probe checks what it does not say.
 *
 * ```js
 * const cache = loadModalities();
 * cache.declared = fromDashboard(await api('/api/models'), await api('/api/media'));
 * await probeModels({ client, baseUrl, ids, cache, kinds: ['audio'] });
 * saveModalities(cache);
 * modalityOf(cache, 'gpt-4o', 'image');   // true | false | undefined (unknown)
 * ```
 */
import { loadFile } from 'std';
import { writeConfigFile } from '../config.js';
import { cacheDir } from '../session/session-cache.js';
import { IMAGE_B64, AUDIO_B64 } from './probe-assets.js';

export const modalitiesPath = () => `${cacheDir()}/modalities.json`;

const MAX_AGE = 30 * 86400e3;
const LOOKS_MULTIMODAL = /vision|(^|[-_.])vl([-_.]|$)|omni|audio|whisper|gpt-4o|gemini|pixtral|llava|multimodal/i;

/* replies of a model that was given nothing (a provider that drops the part) or that cannot take it */
const DROPPED = /no (audio|image|spoken|speech|picture|sound|words)|not provided|(cannot|can't|can not|unable to|do not|don't) (hear|listen|see|view|process|access)|no (attachment|file)/i;

/** per kind: the part sent, the question and the words the reply must contain */
const PROBES = {
  image: {
    part: () => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${IMAGE_B64}` } }),
    ask: 'Which two colours does this image have? Answer in one short line.',
    want: ['red', 'blue']
  },
  audio: {
    part: () => ({ type: 'input_audio', input_audio: { data: AUDIO_B64, format: 'wav' } }),
    ask: 'Write down the words spoken in this audio. Answer in one short line.',
    want: ['horses']
  }
};

export const KINDS = Object.keys(PROBES);

/** ids worth probing: ready models that look multimodal (`match` RegExp overrides the look, `all` drops it) */
export function candidates(models, { match, all = false } = {}) {
  return models.filter(m => m.id !== 'auto' && m.execution_status === 'ready' && (all || (match ?? LOOKS_MULTIMODAL).test(m.id))).map(m => m.id);
}

/** the chat/completions body of one probe */
export function probeBody(id, kind, maxTokens) {
  const p = PROBES[kind];
  return { model: id, ...(maxTokens ? { max_tokens: maxTokens } : {}), temperature: 0, messages: [{ role: 'user', content: [{ type: 'text', text: p.ask }, p.part()] }] };
}

/** the reply text of a chat/completions answer (string or content parts) */
export function replyText(data) {
  const c = data?.choices?.[0]?.message?.content;
  return typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => x.text ?? '').join(' ') : '';
}

/**
 * verdict of one probe
 *
 *   string  kind    'image' | 'audio'
 *   number  status  HTTP status, 200 for an answer
 *   string  text    reply text (200) or error text
 *
 *   returns  { ok, note } to store, or null when it says nothing about the model
 *            (rate limit, outage, auth, empty reply)
 */
export function judge(kind, status, text = '') {
  if(status === 200) {
    const t = text.toLowerCase();
    if(!t.trim()) return null;
    const ok = PROBES[kind].want.every(w => t.includes(w));
    /* "No audio content provided": the route did not pass the part on, which says nothing about the model */
    if(!ok && DROPPED.test(t)) return { ok: false, dropped: true, note: `route dropped the ${kind}: ${text.replace(/\s+/g, ' ').slice(0, 80)}` };
    return { ok, note: ok ? undefined : `wrong answer: ${text.replace(/\s+/g, ' ').slice(0, 80)}` };
  }
  if([400, 404, 415, 422].includes(status)) return { ok: false, note: `HTTP ${status}: ${text.replace(/\s+/g, ' ').slice(0, 80)}` };
  return null;
}

/**
 * probes one model for one kind; returns { ok, note, route, maxTokens, dropped? } or null
 *
 *   number  maxTokens  sent as max_tokens; none when not given (a real turn sends none)
 *   route              the provider/model the gateway says answered (`model` of the reply)
 */
export async function probeOne(client, baseUrl, id, kind, maxTokens) {
  try {
    const data = await client.fetchJSON(`${baseUrl}/chat/completions`, { method: 'POST', body: probeBody(id, kind, maxTokens) });
    const v = judge(kind, 200, replyText(data));
    return v && { ...v, route: data?.model, maxTokens: maxTokens ?? null };
  } catch(e) {
    const v = e.status ? judge(kind, e.status, e.detail ?? e.message) : null;
    return v && { ...v, maxTokens: maxTokens ?? null };
  }
}

export function loadModalities() {
  try {
    const j = JSON.parse(loadFile(modalitiesPath()));
    if(j?.version === 1) return j;
  } catch(e) {}
  return { version: 1, models: {} };
}

export const saveModalities = cache => writeConfigFile(modalitiesPath(), JSON.stringify(cache, null, 1) + '\n');

/**
 * what the dashboard declares, as id lists: image (vision input), imageGen,
 * video, transcription, speech, embedding, decision, search, fusion
 *
 *   object[]  rows   GET /api/models (an array or { models })
 *   object[]  media  GET /api/media (enabled entries count)
 *   object    extra  { embeddings, decisions, engines, fusion }: the replies of
 *                    /api/embeddings, /api/decisions/models, /api/search/engines,
 *                    /api/settings/fusion (each optional)
 */
export function fromDashboard(rows, media, extra = {}) {
  const arr = r => (Array.isArray(r) ? r : r?.models ?? r?.data ?? []);
  const ids = (list, test, key = m => m.modelId) => [...new Set(arr(list).filter(test).map(key).filter(Boolean))].sort();
  const on = kind => m => m.enabled && m.modality === kind;
  const fam = (extra.embeddings?.families ?? []).flatMap(f => [f.family, ...(f.providers ?? []).map(p => p.modelId)]);
  return {
    at: Date.now(),
    image: ids(rows, m => m.supportsVision),
    imageGen: ids(media, on('image')),
    video: ids(media, on('video')),
    transcription: ids(media, on('transcription')),
    speech: ids(media, on('audio')),
    embedding: [...new Set(fam.filter(Boolean))].sort(),
    decision: ids(extra.decisions ?? [], m => m.enabled !== false),
    search: ids(extra.engines ?? [], m => m.enabled !== false, m => m.engineId),
    fusion: [...new Set(extra.fusion?.config?.models ?? [])].sort()
  };
}

/** a model id without its provider path and `:free`, for matching across the dashboard's spellings */
const norm = id => String(id).split('/').pop().replace(/:free$/, '');

const TAGS = [['img', ['image', 'imageGen']], ['vid', ['video']], ['aud', ['transcription', 'speech']], ['emb', ['embedding']], ['dec', ['decision']], ['srch', ['search']], ['fus', ['fusion']]];
const sets = new WeakMap();

/** the capability tags of a model: ['img', 'aud', ...] in a fixed order; a probed audio or image yes counts */
export function capabilitiesOf(cache, id, now = Date.now()) {
  const d = cache.declared;
  if(d && !sets.has(d)) sets.set(d, Object.fromEntries(Object.entries(d).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, new Set(v.map(norm))])));
  const has = (kinds, n) => kinds.some(k => sets.get(d)?.[k]?.has(n));
  const n = norm(id);
  return TAGS.filter(([tag, kinds]) => has(kinds, n) || (tag === 'img' && modalityOf(cache, id, 'image', now) === true) || (tag === 'aud' && modalityOf(cache, id, 'audio', now) === true)).map(([tag]) => tag);
}

/* `/model list` FILTER split into capability tags and the name part.
 *
 *   string  text  'qwen* +img +aud'
 *
 *   returns  { tags: ['img', 'aud'], name: 'qwen*' } or { error } for an unknown tag
 */
export function parseListFilter(text) {
  const words = String(text ?? '').split(/\s+/).filter(Boolean);
  const tags = words.filter(w => w.startsWith('+')).map(w => w.slice(1));
  const bad = tags.find(t => !TAGS.some(([tag]) => tag === t));

  if(bad != null) return { error: `+${bad}: not a capability (${TAGS.map(([t]) => `+${t}`).join(' ')})` };

  return { tags, name: words.filter(w => !w.startsWith('+')).join(' ') };
}

/** true | false | undefined: a fresh probe verdict wins, then the dashboard (image only) */
export function modalityOf(cache, id, kind, now = Date.now()) {
  const v = cache.models[id]?.[kind];
  if(v && now - v.at < MAX_AGE) return v.dropped ? undefined : v.ok; /* a dropped part says nothing about the model */
  if(kind === 'image' && cache.declared) return cache.declared.image.includes(id);
  return undefined;
}

/**
 * probes `ids` one after the other (a free gateway rate-limits)
 *
 *   object    cache     from loadModalities(), filled in place
 *   string[]  kinds     which modalities, default all
 *   boolean   force     probe also what the cache still knows
 *   number    maxTokens max_tokens of each probe (default none, as a real turn)
 *   function  onResult  (id, kind, verdict | null | 'cached') after each
 */
export async function probeModels({ client, baseUrl, ids, cache, kinds = KINDS, force = false, maxTokens, onResult = () => {}, now = () => Date.now() }) {
  for(const id of ids)
    for(const kind of kinds) {
      if(!force && modalityOf(cache, id, kind, now()) !== undefined) {
        onResult(id, kind, 'cached');
        continue;
      }
      const v = await probeOne(client, baseUrl, id, kind, maxTokens);
      if(v) (cache.models[id] ??= {})[kind] = { ...v, at: now() };
      onResult(id, kind, v);
    }
  return cache;
}
