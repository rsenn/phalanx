/**
 * attachments: images and audio on a user message (doc/09_MODALITIES.md,
 * "Pasting images and audio").
 *
 * ```js
 * const store = new AttachStore();
 * const label = store.add({ kind: 'image', mime: 'image/png', data: b64 });   // '[Image #1]'
 * store.take(`what is ${label}?`);   // [{ kind, mime, data, label }]; labels not in the text are dropped
 * kindOfPath('~/a.JPG');             // { kind: 'image', mime: 'image/jpeg' }
 * pastedPath(`'/tmp/a b.png'\n`);    // '/tmp/a b.png' | null
 * ```
 */

const TYPES = {
  png: ['image', 'image/png'], jpg: ['image', 'image/jpeg'], jpeg: ['image', 'image/jpeg'], webp: ['image', 'image/webp'], gif: ['image', 'image/gif'],
  wav: ['audio', 'audio/wav'], mp3: ['audio', 'audio/mpeg']
};

export const MAX_BYTES = { image: 5 << 20, audio: 10 << 20 };

/** { kind, mime } of a file name by its extension, null for any other */
export function kindOfPath(path) {
  const t = TYPES[String(path).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]];
  return t ? { kind: t[0], mime: t[1] } : null;
}

/** the path a paste is, when the whole paste is one path (quotes, file:// and a trailing newline removed), else null */
export function pastedPath(text) {
  let t = String(text).trim();
  if(!t || t.includes('\n')) return null;
  t = t.replace(/^(['"])(.*)\1$/, '$2').replace(/^file:\/\//, '');
  return /^(\/|~\/|\.\.?\/)/.test(t) && kindOfPath(t) ? t : null;
}

export const labelOf = (kind, n) => `[${kind === 'image' ? 'Image' : 'Audio'} #${n}]`;

export class AttachStore {
  #items = new Map();
  #n = { image: 0, audio: 0 };

  /** keeps an attachment, returns its label */
  add({ kind, mime, data }) {
    const label = labelOf(kind, ++this.#n[kind]);
    this.#items.set(label, { kind, mime, data, label });
    return label;
  }

  /** the attachments whose labels occur in `text`, in text order; they leave the store (the rest stays: a label may still be typed) */
  take(text) {
    const out = [];
    for(const m of String(text).matchAll(/\[(?:Image|Audio) #\d+\]/g)) {
      const a = this.#items.get(m[0]);
      if(a && !out.includes(a)) out.push(a);
    }
    for(const a of out) this.#items.delete(a.label);
    return out;
  }

  /** puts taken attachments back under their own labels (a turn that was dropped runs again with the same line) */
  restore(list) {
    for(const a of list) this.#items.set(a.label, { ...a });
  }

  get size() {
    return this.#items.size;
  }
}

/** the attachments of a message that still carry data */
export const liveAttachments = m => (m?.attachments ?? []).filter(a => a.data);

/** audio format name for input_audio: 'wav' | 'mp3' */
const audioFormat = mime => (mime === 'audio/mpeg' ? 'mp3' : 'wav');

/** OpenAI content parts of a user message: text first, then one part per attachment */
export function openaiParts(text, attachments) {
  return [
    { type: 'text', text },
    ...attachments.map(a => (a.kind === 'image' ? { type: 'image_url', image_url: { url: `data:${a.mime};base64,${a.data}` } } : { type: 'input_audio', input_audio: { data: a.data, format: audioFormat(a.mime) } }))
  ];
}

/* content of a user message for a route that rejects content arrays on old turns (agnes: 400 MessageContent).
 * keep true: the parts; false: the text and a note that the attachments are not resent. */
export function openaiContent(text, attachments, keep = true) {
  if(keep) return openaiParts(text, attachments);
  return `${text}\n[${attachments.length} attachment${attachments.length > 1 ? 's' : ''} of this earlier turn not resent]`;
}

/** Gemini parts after the text part */
export const geminiParts = attachments => attachments.map(a => ({ inlineData: { mimeType: a.mime, data: a.data } }));

/** Ollama `images` array (images only: the API has no audio input) */
export const ollamaImages = attachments => attachments.filter(a => a.kind === 'image').map(a => a.data);

/** the message without the data of its attachments (labels stay), for the session file and for old turns */
export function stripData(m) {
  return m?.attachments ? { ...m, attachments: m.attachments.map(({ data, ...rest }) => rest) } : m;
}
