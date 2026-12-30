/* image: /image, pictures through the OpenAI Images API, and the pictures a
 * chat reply links to */
import { getenv, loadFile } from 'std';
import { stat } from 'quickjs:os';
import { startBridge } from '../gateway/bridge-process.js';
import { OpenAIClient } from '../clients/openai-client.js';
import { answerImage, BRIDGE_IMAGE_MODEL, imageExt, imageRequest, linkedImages, parseImageArgs } from '../image/request.js';
import { openViewer, preview, readBytes, saveImage } from '../image/save.js';
import { resolveDir } from '../paths.js';
import { runtime } from '../session/runtime.js';

const USAGE = `usage: /image [-r REF]... [-p FILE] [-e FILE|last [-m MASK.png]] [-o FILE] [--model NAME] [--open] [PROMPT]`;

/* the last picture saved here, what `-e last` edits */
let last = null;

/* a picture file as the request takes it */
function picture(path) {
  const bytes = readBytes(path);
  const ext = bytes && imageExt(bytes);
  if(!ext) throw new Error(`${path}: ${bytes ? 'not a png, jpeg or webp image' : 'cannot read'}`);
  return { filename: path.split('/').pop(), mime: `image/${ext === 'jpg' ? 'jpeg' : ext}`, bytes };
}

/* where the pictures of `model` are asked for.
 *
 * $PHALANX_IMAGE_URL wins; gemini-image is served by the chat-bridge; any
 * other model by the provider of the session.
 *
 *   returns  { url, apiKey }
 */
async function endpoint(model) {
  const { opts, bridgeProc, client } = runtime;
  const url = getenv('PHALANX_IMAGE_URL');
  if(url) return { url: url.replace(/\/+$/, ''), apiKey: getenv('PHALANX_IMAGE_KEY') || 'phalanx' };

  if(model === BRIDGE_IMAGE_MODEL) {
    if(bridgeProc) return { url: bridgeProc.url, apiKey: 'bridge' };
    const bridge = await startBridge({ scriptPath: scriptArgs[0], cdpHost: opts.cdpHost, cdpPort: opts.cdpPort, allowPaid: opts.allowPaid });
    bridge.stop(); /* only the watching: the bridge stays */
    return { url: bridge.url, apiKey: 'bridge' };
  }

  if(!client?.baseUrl) throw new Error('this provider has no Images API; set PHALANX_IMAGE_URL');
  return { url: client.baseUrl, apiKey: opts.apiKey };
}

/* prints where the picture went and what it looks like */
function show(path, open) {
  last = path;
  const art = runtime.tui?.active ? preview(path) : '';
  if(art) console.log(art);
  console.log(`(image saved to ${path})`);
  if(open) openViewer(path);
}

/* the job of a parsed line: files read and the output name chosen, so that a
 * wrong path fails before anything is sent */
export function prepare(job, root) {
  const at = p => resolveDir(root, p);
  let prompt = job.prompt;

  if(job.promptFile) {
    const text = loadFile(at(job.promptFile));
    if(text === null) throw new Error(`${job.promptFile}: cannot read`);
    prompt = [text.trim(), prompt].filter(Boolean).join('\n\n');
  }
  if(!prompt) throw new Error(USAGE);

  if(job.edit === 'last' && !last) throw new Error('-e last: no picture made in this session yet');
  const source = job.edit ? (job.edit === 'last' ? last : at(job.edit)) : null;
  if(job.mask && !source) throw new Error('-m needs -e, a mask marks a region of the picture to edit');

  const stem = p => p.split('/').pop().replace(/\.[^.]*$/, '');
  const out = job.out ? at(job.out) : (source ?? at(job.promptFile ? `${stem(job.promptFile)}.png` : 'image.png'));
  const dir = out.slice(0, out.lastIndexOf('/')) || '/';
  if(stat(dir)[1]) throw new Error(`${dir}: no such directory`);

  return { model: job.model || getenv('PHALANX_IMAGE_MODEL') || BRIDGE_IMAGE_MODEL, prompt, out, open: !!job.open, image: source && picture(source), refs: job.refs.map(r => picture(at(r))), mask: job.mask ? picture(at(job.mask)) : null };
}

/* sends a prepared job once (a retry would spend quota) and saves the answer */
export async function generate(job) {
  const { url, apiKey } = await endpoint(job.model);
  const client = new OpenAIClient({ baseUrl: url, apiKey, model: job.model, timeoutSecs: 900 });

  try {
    const { path, type, body } = imageRequest(job);
    const resp = await client.send(`${url}${path}`, { method: 'POST', type, body });
    let { bytes, url: link } = answerImage(JSON.parse(await resp.text()));
    bytes ??= await (await client.send(link)).arrayBuffer();
    return saveImage(bytes, job.out);
  } finally {
    client.destroy();
  }
}

/* /image - makes or edits a picture; with the TUI on it runs beside the
 * session, the input stays free
 *
 *   string  prompt  the line the user typed
 */
export async function cmdImage(prompt) {
  const { opts, tui } = runtime;
  let job;

  try {
    const parsed = parseImageArgs(prompt.slice('/image'.length));
    if(parsed.error) throw new Error(`${parsed.error}\n${USAGE}`);
    job = prepare(parsed, opts.root);
  } catch(e) {
    return void console.log(`(${e.message})`);
  }

  console.log(`(${job.image ? 'editing' : 'making'} an image with ${job.model}, this can take minutes)`);

  const done = generate(job).then(
    path => show(path, job.open),
    e => console.log(`(no image: ${e.detail ?? e.message})`)
  );
  if(!tui?.active) await done;
}

/* saves the pictures a chat reply links to on the server it came from
 * (chat-bridge's gemini-image chat model).
 *
 *   string  reply   the answer's text
 *   object  client  the client that got it
 */
export async function saveLinkedImages(reply, client) {
  for(const link of linkedImages(reply, client?.baseUrl)) {
    try {
      const resp = await client.send(link, { timeoutMs: 30000 });
      show(saveImage(await resp.arrayBuffer(), resolveDir(runtime.opts.root, 'image.png')));
    } catch(e) {
      console.log(`(image not saved: ${e.message}; ${link})`);
    }
  }
}
