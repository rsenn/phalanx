/**
 * image/request: the requests and answers of the OpenAI Images API, pure.
 *
 * ```js
 * const job = parseImageArgs('-r ref.png -o art/dash.png a dashboard');
 * // { prompt: 'a dashboard', refs: ['ref.png'], out: 'art/dash.png' }
 * const { path, type, body } = imageRequest({ model: 'gemini-image', prompt: 'a dashboard', refs: [] });
 * // '/images/generations', 'application/json', '{"model":...}'
 * answerImage({ data: [{ b64_json: 'iVBOR...' }] }); // { bytes: ArrayBuffer }
 * ```
 */
import { TextEncoder } from 'textcode';

/* the model chat-bridge offers; it takes references on /images/generations */
export const BRIDGE_IMAGE_MODEL = 'gemini-image';

const OPTIONS = {
  '-p': 'promptFile', '--prompt-file': 'promptFile',
  '-r': 'refs', '--ref': 'refs',
  '-e': 'edit', '--edit': 'edit',
  '-m': 'mask', '--mask': 'mask',
  '-o': 'out', '--out': 'out',
  '--model': 'model',
  '-s': 'size', '--size': 'size',
  '-n': 'n', '--count': 'n',
  '--open': 'open'
};

const TOKEN = /^\s*(?:"([^"]*)"|'([^']*)'|(\S+))/;

/* the first word of `text`, quoted or not: { value, rest }, null if none */
export function takeToken(text) {
  const m = TOKEN.exec(text);
  return m ? { value: m[1] ?? m[2] ?? m[3], rest: text.slice(m[0].length) } : null;
}

/* what follows /image: the options first, the rest is the prompt as typed
 * (its quotes and apostrophes included).
 *
 *   string  line  -e last -m "my mask.png" make the sky red
 *
 *   returns  { prompt, refs, promptFile?, edit?, mask?, out?, model?, size?,
 *            n?, open? } or { error }
 */
export function parseImageArgs(line) {
  const job = { prompt: '', refs: [] };
  let rest = String(line);

  const next = () => {
    const t = takeToken(rest);
    if(t) rest = t.rest;
    return t ? t.value : null;
  };

  while(/^\s*-/.test(rest)) {
    const flag = next();
    if(flag === '--') break;

    const key = OPTIONS[flag];
    if(!key) return { error: `unknown option ${flag}` };
    if(key === 'open') {
      job.open = true;
      continue;
    }

    const value = next();
    if(value === null) return { error: `${flag} needs a value` };
    if(key === 'refs') job.refs.push(value);
    else job[key] = value;
  }

  if(job.size !== undefined && !/^\d{2,4}x\d{2,4}$/.test(job.size)) return { error: `--size ${job.size}: want WIDTHxHEIGHT, e.g. 1024x768` };
  if(job.n !== undefined) {
    if(!/^[1-4]$/.test(job.n)) return { error: `-n ${job.n}: want 1 to 4` };
    job.n = Number(job.n);
  }

  job.prompt = rest.trim();
  return job;
}

const utf8 = text => new Uint8Array(new TextEncoder().encode(text));

/* multipart/form-data of fields and files.
 *
 *   object  fields    { prompt: 'x' }
 *   Array   files     [{ name: 'image[]', filename, mime, bytes }]
 *   string  boundary  must not occur in any part
 *
 *   returns  ArrayBuffer
 */
export function multipart(fields, files, boundary) {
  const parts = [];

  for(const [name, value] of Object.entries(fields)) parts.push(utf8(`--${boundary}\r\ncontent-disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  for(const { name, filename, mime, bytes } of files)
    parts.push(utf8(`--${boundary}\r\ncontent-disposition: form-data; name="${name}"; filename="${filename.replace(/["\r\n]/g, '_')}"\r\ncontent-type: ${mime}\r\n\r\n`), new Uint8Array(bytes), utf8('\r\n'));
  parts.push(utf8(`--${boundary}--\r\n`));

  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for(const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out.buffer;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64(buffer) {
  const b = new Uint8Array(buffer);
  let out = '';
  for(let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < b.length ? B64[n & 63] : '=');
  }
  return out;
}

/* the extension of an image by its first bytes, null if it is none */
export function imageExt(buffer) {
  const b = new Uint8Array(buffer, 0, Math.min(12, buffer.byteLength));
  const at = (i, s) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));

  if(b[0] === 0x89 && at(1, 'PNG')) return 'png';
  if(b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if(at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  return null;
}

/* the request of one picture.
 *
 *   string  model
 *   string  prompt
 *   object  image   { filename, mime, bytes } to edit, or null
 *   Array   refs    pictures of the same shape, for style
 *   object  mask    PNG whose see-through pixels are the region, or null
 *   string  size    WIDTHxHEIGHT, or none: the server's
 *   number  n       pictures wanted
 *
 * A gateway takes everything as JSON on /images/generations. So do the
 * bridge's references; any other server gets an edit with several pictures.
 *
 *   returns  { path, type, body }
 */
export function imageRequest({ model, prompt, image = null, refs = [], mask = null, size, n = 1, gateway = false, boundary = `phalanx-${Date.now().toString(36)}` }) {
  const pictures = image ? [image, ...refs] : refs;
  const bridge = model === BRIDGE_IMAGE_MODEL;

  const url = p => `data:${p.mime};base64,${base64(p.bytes)}`;

  if(gateway || (!image && !mask && (!pictures.length || bridge)))
    return {
      path: '/images/generations',
      type: 'application/json',
      body: JSON.stringify({ model, prompt, n, ...(size ? { size } : {}), ...(bridge || gateway ? { response_format: 'b64_json' } : {}), ...(pictures.length ? { image: pictures.map(url) } : {}), ...(mask ? { mask: url(mask) } : {}) })
    };

  const name = pictures.length > 1 ? 'image[]' : 'image';
  return {
    path: '/images/edits',
    type: `multipart/form-data; boundary=${boundary}`,
    body: multipart({ model, prompt, n, ...(size ? { size } : {}), ...(bridge ? { response_format: 'b64_json' } : {}) }, [...pictures.map(p => ({ name, ...p })), ...(mask ? [{ name: 'mask', ...mask }] : [])], boundary)
  };
}

/* a picture of an Images API answer: { bytes } or { url } to get it from */
export function answerImage(json, i = 0) {
  const d = json?.data?.[i];
  if(d?.b64_json) return { bytes: Uint8Array.from(atob(d.b64_json), c => c.charCodeAt(0)).buffer };
  if(d?.url) return { url: d.url };
  throw new Error('the answer holds no image');
}

/* the chat-bridge picture links of a reply served by `baseUrl`; links to any
 * other host are left alone */
export function linkedImages(text, baseUrl) {
  const origin = /^https?:\/\/[^/]+/.exec(baseUrl ?? '')?.[0];
  if(!origin) return [];

  const links = String(text ?? '').matchAll(/!\[[^\]]*\]\((https?:\/\/[^)\s]+\/v1\/images\/files\/[\w.-]+)\)/g);
  return [...new Set([...links].map(m => m[1]))].filter(u => u.startsWith(`${origin}/`));
}
