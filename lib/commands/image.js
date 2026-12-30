/* image: /image, pictures through the OpenAI Images API, the images
 * chat-bridge stored, and the pictures a chat reply links to */
import { getenv, loadFile } from 'std';
import { stat } from 'quickjs:os';
import { startBridge } from '../gateway/bridge-process.js';
import { OpenAIClient } from '../clients/openai-client.js';
import { answerImage, BRIDGE_IMAGE_MODEL, imageExt, imageRequest, linkedImages, parseImageArgs } from '../image/request.js';
import { editRequest, formatInfo, formatList, formatOps, LIBRARY_USAGE, parseLibraryArgs, queryPath } from '../image/library.js';
import { openViewer, preview, readBytes, saveImage } from '../image/save.js';
import { resolveDir } from '../paths.js';
import { runtime } from '../session/runtime.js';

const USAGE = `usage: /image [-r REF]... [-p FILE] [-e FILE|last [-m MASK.png]] [-o FILE] [--model NAME] [--open] [PROMPT]`;

/* the last picture saved here, what `-e last` edits */
let last = null;
/* { id, version } of the last stored image, what `last` names */
let lastStored = null;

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

/* a client of the server that has the pictures of `model` */
async function connect(model) {
  const { url, apiKey } = await endpoint(model);
  return { url, client: new OpenAIClient({ baseUrl: url, apiKey, model, timeoutSecs: 900 }) };
}

/* posts one request (once, a retry would spend quota) and saves the answer.
 *
 *   string    model
 *   function  make   () -> { path, type, body }
 *   function  name   (data) -> the file to save as
 *
 *   returns  the path written
 */
async function post(model, make, name) {
  const { url, client } = await connect(model);

  try {
    const { path, type, body } = make();
    const resp = await client.send(`${url}${path}`, { method: 'POST', type, body });
    const json = JSON.parse(await resp.text());
    let { bytes, url: link } = answerImage(json);
    bytes ??= await (await client.send(link)).arrayBuffer();

    const { id, version, composite } = json.data[0];
    if(id) {
      lastStored = { id, version };
      console.log(`(image ${id}:${version})`);
    }
    if(composite) console.log(`(composite: the model changed ${(composite.changed_outside * 100).toFixed(1)}% of the pixels outside the region, they are restored)`);
    return saveImage(bytes, name(json.data[0]));
  } finally {
    client.destroy();
  }
}

export const generate = job =>
  post(
    job.model,
    () => imageRequest(job),
    () => job.out
  );

/* runs a picture request; with the TUI on it runs beside the session */
async function paint(done, open) {
  const shown = done.then(
    path => show(path, open),
    e => console.log(`(no image: ${e.detail ?? e.message})`)
  );
  if(!runtime.tui?.active) await shown;
}

/* GET of chat-bridge's image library, its errors said in plain words */
async function ask(client, url) {
  try {
    return await (await client.send(url, { timeoutMs: 30000 })).json();
  } catch(e) {
    if(e.status !== 404) throw e;
    throw new Error(e.code === 'image_not_found' ? 'no such image, see /image list' : 'this chat-bridge has no image library routes: update and restart it');
  }
}

/* saves one version of a stored image, with `--refs` its references too */
async function fetchVersion(client, url, job, root) {
  const { id } = job;
  const number = job.version ?? (await ask(client, `${url}/images/${id}`)).versions.length;
  const version = await ask(client, `${url}/images/${id}/versions/${number}`);
  if(job.composite && !version.composite) throw new Error(`${id}:${number} has no composite`);

  const out = resolveDir(root, job.out ?? `${id}-v${number}${job.composite ? '-composite' : ''}.png`);
  const get = async link => (await client.send(link, { timeoutMs: 120000 })).arrayBuffer();
  const path = saveImage(await get(job.composite ? version.composite.file : version.file), out);
  lastStored = { id, version: number };
  show(path, job.open);

  if(job.withRefs && !version.refs.length) console.log('(no reference pictures)');
  if(job.withRefs) for(const [i, ref] of version.refs.entries()) console.log(`(reference saved to ${saveImage(await get(ref), `${path.replace(/\.\w+$/, '')}-ref${i + 1}.png`)})`);
  if(!job.composite && version.composite) console.log('(this version has a composite too: add composite)');
}

/* the pictures and prompt of a refine, read before anything is sent */
export function prepareRefine(job, root) {
  const at = p => resolveDir(root, p);
  let prompt = job.prompt;

  if(job.promptFile) {
    const text = loadFile(at(job.promptFile));
    if(text === null) throw new Error(`${job.promptFile}: cannot read`);
    prompt = [text.trim(), prompt].filter(Boolean).join('\n\n');
  }
  if(!prompt) throw new Error(LIBRARY_USAGE);

  const mask = job.mask ? picture(at(job.mask)) : null;
  if(mask && mask.mime !== 'image/png') throw new Error(`${job.mask}: a mask is a png`);
  const out = job.out ? at(job.out) : null;
  if(out && stat(out.slice(0, out.lastIndexOf('/')) || '/')[1]) throw new Error(`${job.out}: no such directory`);

  return { model: BRIDGE_IMAGE_MODEL, prompt, id: job.id, version: job.version, region: job.region, composite: job.composite, mask, refs: job.refs.map(r => picture(at(r))), out };
}

/* /image list | info | ops | link | get | refine, see LIBRARY_USAGE */
async function library(job, root) {
  if(job.id === 'last') {
    if(!lastStored) throw new Error('last: no stored image made or fetched in this session yet');
    job.id = lastStored.id;
    job.version ??= lastStored.version;
  }

  if(job.cmd === 'refine') {
    const edit = prepareRefine(job, root);
    console.log(`(refining ${edit.id}${edit.version ? `:${edit.version}` : ''}, this can take minutes)`);
    return paint(
      post(
        edit.model,
        () => editRequest(edit),
        data => edit.out ?? resolveDir(root, data.id ? `${data.id}-v${data.version}.png` : 'image.png')
      ),
      job.open
    );
  }

  const { url, client } = await connect(BRIDGE_IMAGE_MODEL);
  try {
    if(job.cmd === 'get') return await fetchVersion(client, url, job, root);

    if(job.cmd === 'link') {
      const image = await ask(client, `${url}/images/${job.id}`);
      const version = image.versions[(job.version ?? image.versions.length) - 1];
      if(!version) throw new Error(`${job.id} has no version ${job.version}`);
      return void console.log([`chat: ${image.url}`, `file: ${version.file}`, ...(version.composite ? [`composite: ${version.composite.file}`] : [])].join('\n'));
    }

    const answer = await ask(client, `${url}${queryPath(job)}`);
    console.log(job.cmd === 'list' ? formatList(answer.data) : job.cmd === 'ops' ? formatOps(answer.data, job.status) : formatInfo(answer));
  } finally {
    client.destroy();
  }
}

/* /image - makes or edits a picture, or works on the stored ones
 *
 *   string  prompt  the line the user typed
 */
export async function cmdImage(prompt) {
  const { opts } = runtime;
  const line = prompt.slice('/image'.length);
  let job;

  try {
    const stored = parseLibraryArgs(line);
    if(stored) {
      if(stored.error) throw new Error(`${stored.error}\n${LIBRARY_USAGE}`);
      return await library(stored, opts.root);
    }

    const parsed = parseImageArgs(line);
    if(parsed.error) throw new Error(`${parsed.error}\n${USAGE}`);
    job = prepare(parsed, opts.root);
  } catch(e) {
    return void console.log(`(${e.detail ?? e.message})`);
  }

  console.log(`(${job.image ? 'editing' : 'making'} an image with ${job.model}, this can take minutes)`);
  await paint(generate(job), job.open);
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
