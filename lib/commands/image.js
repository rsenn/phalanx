/* image: /image, pictures through the OpenAI Images API, the images
 * chat-bridge stored, and the pictures a chat reply links to */
import { getenv, loadFile } from 'std';
import { stat } from 'quickjs:os';
import { FREELLM_URL } from '../gateway/freellm.js';
import { startBridge } from '../gateway/bridge-process.js';
import { OpenAIClient } from '../clients/openai-client.js';
import { answerImage, BRIDGE_IMAGE_MODEL, imageExt, imageRequest, linkedImages, parseImageArgs } from '../image/request.js';
import { editRequest, formatInfo, formatList, formatOps, LIBRARY_USAGE, parseLibraryArgs, queryPath } from '../image/library.js';
import { openViewer, preview, readBytes, saveImage } from '../image/save.js';
import { cancelJob, endJob, runningJobs, startJob } from '../image/jobs.js';
import { resolveDir } from '../paths.js';
import { loadSessionState, saveSessionState } from '../session/session-cache.js';
import { runtime } from '../session/runtime.js';
import { sessionImageModel } from './model-image.js';
import { editsImages } from '../gateway/media-view.js';
import { countToday, formatHistory, readHistory, recordImage } from '../image/history.js';

const USAGE = `usage: /image [-r REF]... [-p FILE] [-e FILE|last [-m MASK.png]] [-o FILE] [--model NAME] [-s WxH] [-n 1..4] [--open] [PROMPT]`;

/* the last picture saved here, what `-e last` edits */
let last = null;
/* { id, version } of the last stored image, what `last` names */
let lastStored = null;

/* for tests: forget what was made in this session, as a restart does, so the
 * state read is exercised (the module is loaded once, the state.json persists) */
export const forgetImageState = () => {
  last = null;
  lastStored = null;
};

/* the last picture saved here, remembered in the session state so `-e last` and `last` work
 * after a restart too; a stored path that no longer exists counts as none */
const remember = () => {
  if(!runtime.cacheKey) return;
  const s = loadSessionState(runtime.cacheKey);
  if(last === null && s.imageLast && stat(s.imageLast)[1] === 0) last = s.imageLast;
  if(lastStored === null && s.imageLastStored) lastStored = s.imageLastStored;
};
/* pictures control clients asked for today, in a session without a key */
let asked = null;

/* counts `n` pictures a client line asks for; throws past the day's cap */
function spendClientPictures(reply, n) {
  if(!reply) return;

  const limit = Number(getenv('PHALANX_IMAGE_LIMIT') || 10);
  const day = new Date().toISOString().slice(0, 10);
  const was = runtime.cacheKey ? loadSessionState(runtime.cacheKey).imageClient : asked;
  const used = was?.day === day ? was.n : 0;

  if(used + n > limit) throw new Error(`limit of ${limit} pictures a day for phalanx-ctl and the web app (${used} asked today): type /image at the terminal, or raise PHALANX_IMAGE_LIMIT`);

  const now = { day, n: used + n };
  if(runtime.cacheKey) saveSessionState(runtime.cacheKey, { imageClient: now });
  else asked = now;
}

/* a picture file as the request takes it */
function picture(path) {
  const bytes = readBytes(path);
  const ext = bytes && imageExt(bytes);
  if(!ext) throw new Error(`${path}: ${bytes ? 'not a png, jpeg or webp image' : 'cannot read'}`);
  return { filename: path.split('/').pop(), mime: `image/${ext === 'jpg' ? 'jpeg' : ext}`, bytes };
}

/* where the pictures of `model` are asked for.
 *
 * $PHALANX_IMAGE_URL wins; gemini-image is served by the chat-bridge;
 * freellm/ID by the gateway; any other model by the session's provider.
 *
 *   returns  { url, apiKey, apiKeyEnv, model, gateway }, model without
 *            freellm/; apiKeyEnv: the variable with the session's key
 */
async function endpoint(model) {
  const { opts, bridgeProc, client, gateway } = runtime;
  const name = model.replace(/^freellm\//, '');
  const named = name !== model;
  const onGateway = !!gateway?.enabled && !gateway.isBridge;
  const url = getenv('PHALANX_IMAGE_URL');
  if(url) return { url: url.replace(/\/+$/, ''), apiKey: getenv('PHALANX_IMAGE_KEY') || 'phalanx', model: name, gateway: named };

  if(name === BRIDGE_IMAGE_MODEL) {
    if(bridgeProc) return { url: bridgeProc.url, apiKey: 'bridge', model: name };
    const bridge = await startBridge({ scriptPath: scriptArgs[0], cdpHost: opts.cdpHost, cdpPort: opts.cdpPort, allowPaid: opts.allowPaid });
    bridge.stop(); /* only the watching: the bridge stays */
    return { url: bridge.url, apiKey: 'bridge', model: name };
  }

  if(named && !onGateway) {
    const apiKey = getenv('FREELLMAPI_KEY') || getenv('OPENAI_API_KEY');
    return { url: (getenv('FREELLMAPI_URL') ?? FREELLM_URL).replace(/\/+$/, ''), apiKey, model: name, gateway: true };
  }

  if(!client?.baseUrl) throw new Error('this provider has no Images API; set PHALANX_IMAGE_URL');
  return { url: client.baseUrl, apiKey: opts.apiKey, apiKeyEnv: opts.apiKeyEnv, model: name, gateway: onGateway };
}

/* prints where the picture went and what it looks like */
function show(path, open) {
  last = path;
  if(runtime.cacheKey) saveSessionState(runtime.cacheKey, { imageLast: path });
  /* to the terminal alone: control clients would get block characters without colour */
  const art = runtime.tui?.active ? preview(path) : '';
  if(art) runtime.tui.write(`${art}\n`);
  console.log(`(image saved to ${path})`);
  if(open) openViewer(path);
}

/* the job of a parsed line: files read and the output name chosen, so that a
 * wrong path fails before anything is sent */
export function prepare(job, root, attachedRefs = []) {
  const at = p => resolveDir(root, p);
  let prompt = job.prompt;

  if(job.promptFile) {
    const text = loadFile(at(job.promptFile));
    if(text === null) throw new Error(`${job.promptFile}: cannot read`);
    prompt = [text.trim(), prompt].filter(Boolean).join('\n\n');
  }
  if(!prompt) throw new Error(USAGE);

  if(job.edit === 'last' && !last) {
    remember();
    if(!last) throw new Error('-e last: no picture made in this session yet');
  }
  /* attached:I names a pasted picture as the one to edit */
  const pasted = /^attached:(\d+)$/.exec(job.edit ?? '');
  const source = job.edit && !pasted ? (job.edit === 'last' ? last : at(job.edit)) : null;
  if(job.mask && !source && !pasted) throw new Error('-m needs -e, a mask marks a region of the picture to edit');

  const stem = p => p.split('/').pop().replace(/\.[^.]*$/, '');
  const out = job.out ? at(job.out) : (source ?? at(job.promptFile ? `${stem(job.promptFile)}.png` : 'image.png'));
  const dir = out.slice(0, out.lastIndexOf('/')) || '/';
  if(stat(dir)[1]) throw new Error(`${dir}: no such directory`);

  const model = job.model || sessionImageModel() || getenv('PHALANX_IMAGE_MODEL') || BRIDGE_IMAGE_MODEL;
  if(model === BRIDGE_IMAGE_MODEL && (job.size || job.n > 1)) throw new Error(`${BRIDGE_IMAGE_MODEL} makes one picture of its own size: no --size, no -n`);

  const inputs = [source ?? (pasted && 'attached'), ...job.refs.map(at), ...attachedRefs.filter((r, i) => i !== +(pasted?.[1] ?? -1)).map(() => 'attached'), job.mask && at(job.mask)].filter(Boolean);
  const image = pasted ? attachedRefs[+pasted[1]] : source && picture(source);
  const refs = [...job.refs.map(r => picture(at(r))), ...attachedRefs.filter((r, i) => i !== +(pasted?.[1] ?? -1))];

  return { model, prompt, out, open: !!job.open, image, refs, mask: job.mask ? picture(at(job.mask)) : null, size: job.size, n: job.n, inputs };
}

/* refuses, before quota is spent, a source picture or mask that the
 * gateway's model cannot take; names a model that can */
export async function checkEdit(job) {
  const { gateway } = runtime;
  const pictures = job.image || job.refs.length;

  if(!pictures && !job.mask) return;

  /* gateway freellm models */
  if(job.model.startsWith('freellm/') && gateway?.enabled && !gateway.isBridge) {
    const id = job.model.slice('freellm/'.length);
    const rows = (await gateway.api('/api/media').catch(() => null))?.models?.filter(m => m.modality === 'image' && m.modelId === id);
    if(!rows?.length) return;

    const can = rows.map(editsImages);
    if(job.mask && !can.includes('mask')) throw new Error(`${job.model} takes no mask; /gateway media image lists those that do`);
    if(!job.mask && can.every(c => c === '-')) {
      const alt = rows.find(m => editsImages(m) !== '-')?.modelId;
      throw new Error(`${job.model} takes no source picture; ${alt ? `/image --model freellm/${alt}` : '/gateway media image lists those that do'}`);
    }
    return;
  }

  /* bridge models (chat-bridge gemini-image) */
  if(job.model === BRIDGE_IMAGE_MODEL && gateway?.enabled && gateway.isBridge) {
    /* bridge's gemini-image does not support editing currently */
    throw new Error(`${BRIDGE_IMAGE_MODEL} takes no source picture; the gateway's /gateway media image lists models that do`);
  }
}

/* a client of the server that has the pictures of `model` */
async function connect(model) {
  const target = await endpoint(model);
  const { url: baseUrl, apiKey, apiKeyEnv } = target;
  return { ...target, client: new OpenAIClient({ baseUrl, apiKey, apiKeyEnv, model: target.model, timeoutSecs: 900 }) };
}

/* posts one request (once, a retry would spend quota) and saves the answer.
 *
 *   object    job    of image/jobs.js: cancelling it closes the connection
 *   string    model
 *   function  make   (target of endpoint()) -> { path, type, body }
 *   function  name   (data) -> the file to save as
 *   object    asked  { prompt, inputs } for /image history
 *
 *   returns  { path, paths, image?, version? }
 */
async function post(job, model, make, name, asked) {
  const target = await connect(model);
  const { url, client } = target;

  try {
    /* cancelled while the server was being found */
    if(job.cancelled) throw new Error('cancelled');
    job.abort = () => client.abort();

    const { path, type, body } = make(target);
    const resp = await client.send(`${url}${path}`, { method: 'POST', type, body });
    const json = JSON.parse(await resp.text());
    const served = resp.headers?.get?.('x-routed-via') ?? json.data?.[0]?.model ?? json.model ?? null;
    const paths = [];

    for(let i = 0; i < Math.max(1, json.data?.length ?? 0); i++) {
      let { bytes, url: link } = answerImage(json, i);
      bytes ??= await (await client.send(link)).arrayBuffer();
      paths.push(saveImage(bytes, name(json.data[i])));
    }

    const { id, version, composite } = json.data[0];
    if(id) {
      lastStored = { id, version };
      if(runtime.cacheKey) saveSessionState(runtime.cacheKey, { imageLastStored: lastStored });
      console.log(`(image ${id}:${version})`);
    }
    if(composite) console.log(`(composite: the model changed ${(composite.changed_outside * 100).toFixed(1)}% of the pixels outside the region, they are restored)`);

    const entry = { model, served, ...asked, files: paths, ...(id ? { id, version } : {}) };
    recordImage(entry);
    runtime.control?.event({ type: 'image', ...entry });
    console.log(`(drawn by ${served ?? model}; ${countToday(readHistory(), model)} with ${model} today)`);
    return { path: paths.at(-1), paths, ...(id ? { image: id, version } : {}) };
  } catch(e) {
    /* kept, so that a failure can still be read once the screen is gone */
    const error = job.cancelled ? 'cancelled' : String(e.detail ?? e.message);
    recordImage({ model, ...asked, files: [], error, secs: Math.round((Date.now() - job.since) / 1000) });
    throw e;
  } finally {
    client.destroy();
  }
}

export const generate = (job, run) =>
  post(
    run,
    job.model,
    ({ model, gateway }) => imageRequest({ ...job, model, gateway }),
    () => job.out,
    { prompt: job.prompt, inputs: job.inputs, size: job.size, n: job.n, edit: !!job.image, mask: !!job.mask }
  );

/* runs a picture request as a job; with the TUI on it runs beside the session
 *
 *   string    label  for /image jobs
 *   function  start  (job) -> promise of what post() returns
 */
async function paint(label, reply, start, open) {
  const job = startJob(label.length > 60 ? `${label.slice(0, 59)}…` : label, reply);
  /* the web app lists the running jobs */
  const tell = more => runtime.control?.event({ type: 'image_job', id: job.id, label: job.label, since: job.since, ...more });
  tell();
  const shown = start(job).then(
    done => {
      for(const path of done.paths) show(path, open);
      endJob(job, done);
      tell({ done: true });
    },
    e => {
      const error = job.cancelled ? 'cancelled' : String(e.detail ?? e.message);
      console.log(`(no image: ${error})`);
      runtime.agent?.log?.toolResults(`(no image from ${label}: ${error})`);
      endJob(job, { error });
      tell({ done: true, error });
    }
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
  if(runtime.cacheKey) saveSessionState(runtime.cacheKey, { imageLastStored: lastStored });
  show(path, job.open);
  job.reply?.({ type: 'job_done', id: null, ok: true, path, image: id, version: number });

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
    remember();
    if(!lastStored) throw new Error('last: no stored image made or fetched in this session yet');
    job.id = lastStored.id;
    job.version ??= lastStored.version;
  }

  if(job.cmd === 'refine') {
    const edit = prepareRefine(job, root);
    edit.refs.push(...job.attached);
    const what = `${edit.id}${edit.version ? `:${edit.version}` : ''}`;
    spendClientPictures(job.reply, 1);
    console.log(`(refining ${what}, this can take minutes)`);
    return paint(
      `refine ${what} ${edit.prompt}`,
      job.reply,
      run =>
        post(
          run,
          edit.model,
          () => editRequest(edit),
          data => edit.out ?? resolveDir(root, data.id ? `${data.id}-v${data.version}.png` : 'image.png'),
          { prompt: edit.prompt, inputs: [`${edit.id}${edit.version ? `:${edit.version}` : ''}`] }
        ),
      job.open
    );
  }

  if(job.cmd === 'history') return void console.log(formatHistory(readHistory(), job.last));

  if(job.cmd === 'jobs') {
    const list = runningJobs().map(j => `${j.id}  ${Math.round((Date.now() - j.since) / 1000)}s  ${j.label}`);
    return void console.log(list.join('\n') || '(no image jobs run)');
  }

  if(job.cmd === 'cancel') {
    if(!cancelJob(job.job)) throw new Error(`no image job ${job.job}, see /image jobs`);
    return void console.log(`(job ${job.job} cancelled; the bridge may still finish it, see /image list)`);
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

/* the line without its attachment labels, and what they stand for as
 * reference pictures */
function attached(text) {
  const taken = runtime.attachStore?.take(text) ?? [];
  const audio = taken.find(a => a.kind !== 'image');
  if(audio) throw new Error(`${audio.label}: not a picture`);

  let line = text;
  for(const [i, a] of taken.entries()) {
    /* -e [image #1]: that one is edited, the others stay references */
    for(const flag of ['-e', '--edit']) line = line.replace(`${flag} ${a.label}`, `${flag} attached:${i}`);
    line = line.split(a.label).join('');
  }

  const refs = taken.map((a, i) => ({ filename: `attached-${i + 1}.${a.mime.split('/')[1]}`, mime: a.mime, bytes: Uint8Array.from(atob(a.data), c => c.charCodeAt(0)).buffer }));
  return { line: line.trimEnd(), refs, taken };
}

/* /image - makes or edits a picture, or works on the stored ones
 *
 *   string  prompt  the line the user typed
 */
export async function cmdImage(prompt) {
  const { opts } = runtime;
  /* set while the line of a control client starts, read before any await */
  const reply = runtime.lineReply ?? null;
  let taken = [];
  let job;

  try {
    const found = attached(prompt.slice('/image'.length));
    taken = found.taken;
    const stored = parseLibraryArgs(found.line);
    if(stored) {
      if(stored.error) throw new Error(`${stored.error}\n${LIBRARY_USAGE}`);
      if(found.refs.length && stored.cmd !== 'refine') throw new Error(`${stored.cmd} takes no attached picture`);
      stored.reply = reply;
      stored.attached = found.refs;
      return await library(stored, opts.root);
    }

    const parsed = parseImageArgs(found.line);
    if(parsed.error) throw new Error(`${parsed.error}\n${USAGE}`);
    job = prepare(parsed, opts.root, found.refs);
    await checkEdit(job);
    spendClientPictures(reply, job.n ?? 1);
  } catch(e) {
    /* the labels stay usable for the corrected line */
    runtime.attachStore?.restore(taken);
    const error = String(e.detail ?? e.message);
    reply?.({ type: 'job_done', id: null, ok: false, error });
    return void console.log(`(${error})`);
  }

  console.log(`(${job.image ? 'editing' : 'making'} an image with ${job.model}, this can take minutes)`);
  await paint(job.prompt, reply, run => generate(job, run), job.open);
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
