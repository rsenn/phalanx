/* test-image.js: /image against a mock Images API, and the linked pictures of a chat reply */
import './own-cache.js';
import { serve, Response } from 'serve';
import { exit, getenv, loadFile, setenv, unsetenv } from 'std';
import { getpid, mkdir, readdir } from 'os';
import { exec } from 'quickjs:os';
import { answerImage, base64, imageExt, imageRequest, linkedImages, parseImageArgs } from '../lib/image/request.js';
import { preview, readBytes, saveImage } from '../lib/image/save.js';
import { cmdImage, forgetImageState, saveLinkedImages } from '../lib/commands/image.js';
import { editRequest, formatOps, parseLibraryArgs, queryPath, validRegion } from '../lib/image/library.js';
import { OpenAIClient } from '../lib/clients/openai-client.js';
import { runtime } from '../lib/session/runtime.js';
import { saveSessionState } from '../lib/session/session-cache.js';
import { completeArgs } from '../lib/tui/complete-args.js';
import { AttachStore } from '../lib/attach/attachments.js';
import { restartNow } from '../lib/session/restart.js';
import { setTimeout } from 'quickjs:os';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};

/* parsing */
eq('options then prompt', parseImageArgs(' -r a.png -r "b c.png" -o x.png Paco\'s "red" car -r'), { prompt: 'Paco\'s "red" car -r', refs: ['a.png', 'b c.png'], out: 'x.png' });
eq('-- ends the options', parseImageArgs(' --open -- -5 degrees'), { prompt: '-5 degrees', refs: [], open: true });
eq('unknown option', parseImageArgs(' -z x'), { error: 'unknown option -z' });
eq('value missing', parseImageArgs(' -e'), { error: '-e needs a value' });

/* requests */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 255]).buffer;
const pic = { filename: 'a.png', mime: 'image/png', bytes: PNG };
eq('base64', base64(PNG), 'iVBORw0KGgoA/w==');
eq('extensions', [imageExt(PNG), imageExt(new ArrayBuffer(4))], ['png', null]);

let r = imageRequest({ model: 'gemini-image', prompt: 'p', refs: [pic] });
eq('bridge references are JSON', [r.path, JSON.parse(r.body).image[0].slice(0, 22)], ['/images/generations', 'data:image/png;base64,']);
r = imageRequest({ model: 'gpt-image-1', prompt: 'p' });
eq('no response_format for others', JSON.parse(r.body), { model: 'gpt-image-1', prompt: 'p', n: 1 });
eq('their references are an edit', imageRequest({ model: 'gpt-image-1', prompt: 'p', refs: [pic] }).path, '/images/edits');
r = imageRequest({ model: 'm', prompt: 'p', image: pic, mask: pic, gateway: true });
eq('a gateway edit is JSON', [r.path, r.type, JSON.parse(r.body).image.length, JSON.parse(r.body).mask.slice(0, 22), JSON.parse(r.body).response_format], ['/images/generations', 'application/json', 1, 'data:image/png;base64,', 'b64_json']);
eq('answer', new Uint8Array(answerImage({ data: [{ b64_json: base64(PNG) }] }).bytes).length, 10);
eq('only links of the own server', linkedImages('![image](http://h:1/v1/images/files/img-1.png) ![x](http://evil/v1/images/files/a.png)', 'http://h:1/v1'), ['http://h:1/v1/images/files/img-1.png']);

/* stored images: parsing and requests */
eq('a prompt is no subcommand', [parseLibraryArgs(' a list'), parseLibraryArgs(' -- list'), parseLibraryArgs(' toString')], [null, null, null]);
eq('list with text', parseLibraryArgs(' list red dash since=2026-12-01'), { cmd: 'list', refs: [], since: '2026-12-01', text: 'red dash' });
eq('get', parseLibraryArgs(' get ab12:3 composite refs -o x.png'), { cmd: 'get', refs: [], composite: true, withRefs: true, out: 'x.png', id: 'ab12', version: 3 });
eq('refine keeps the prompt as typed', parseLibraryArgs(' refine ab12 region=0,0,.5,.5 composite=on make it "blue" -r'), { cmd: 'refine', refs: [], id: 'ab12', region: '0,0,.5,.5', composite: true, prompt: 'make it "blue" -r' });
eq('regions', ['0,0,1,1', '0,0,.5', '.6,0,.5,1', '0,0,0,1', '0,0,,1'].map(validRegion), [true, false, false, false, false]);
eq('refine refusals', ['refine a composite=on x', 'refine a region=1,1,1,1 x', 'refine a regon=0,0,1,1 x', 'refine a:0 x', 'get', 'info a b', 'link a -o x'].map(l => !!parseLibraryArgs(l).error), [true, true, true, true, true, true, true]);
eq('query', queryPath({ cmd: 'list', text: 'a b&c' }), '/images?q=a%20b%26c');
eq('edit of a stored image', JSON.parse(editRequest({ model: 'gemini-image', prompt: 'p', id: 'ab12', region: '0,0,.5,.5', composite: true }).body), { model: 'gemini-image', prompt: 'p', n: 1, response_format: 'b64_json', image_id: 'ab12', region: '0,0,.5,.5', composite: true });
eq('ops: done ones are left out', formatOps([{ status: 'done', op: 'edit', prompt: 'x' }, { status: 'failed', op: 'generate', prompt: 'the\nprompt', error: 'refused' }]), 'failed  generate  (no chat)  -  refused\n    the\n    prompt');

/* files */
const tmp = `${getenv('TMPDIR') || '/tmp'}/phalanx-image-${getpid()}`;
mkdir(tmp);
const names = [saveImage(PNG, `${tmp}/a.jpg`), saveImage(PNG, `${tmp}/a.png`), saveImage(PNG, `${tmp}/a-2.png`)].map(p => p.slice(tmp.length + 1));
eq('nothing is overwritten', names, ['a.png', 'a-2.png', 'a-3.png']);

/* the command, against a mock */
const seen = [];
const gets = [];
let posted = null;
let pictures = null;
let auth = null;
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: async req => {
    const { pathname: path, search, origin } = new URL(req.url);
    auth = req.headers.get('authorization');
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const version = n => ({ id: n, parent: n - 1 || null, op: n > 1 ? 'edit' : 'generate', prompt: `v${n}`, width: 4, height: 2, file: `${origin}/v1/images/ab12/versions/${n}/file`, refs: [`${origin}/v1/images/ab12/versions/${n}/refs/1`], ...(n === 2 ? { composite: { file: `${origin}/v1/images/ab12/versions/2/file?composite=1` } } : {}) });
    const image = { id: 'ab12', url: 'https://gemini.google.com/app/ab12', prompt: 'a gauge', created: '2026-12-30T10:00:00Z', updated: '2026-12-30T11:00:00Z' };
    if(req.method === 'GET') {
      gets.push(path + search);
      if(path === '/v1/images') return reply({ data: [{ ...image, versions: 2 }] });
      if(path === '/v1/images/ab12') return reply({ ...image, versions: [version(1), version(2)], operations: [] });
      if(path === '/v1/images/nope') return reply({ error: { message: 'not found', code: 'image_not_found' } }, 404);
      if(path === '/v1/images/ab12/versions/2') return reply(version(2));
      return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    }

    if(/^multipart/.test(req.headers.get('content-type'))) {
      const form = await req.formData();
      const files = [...form.getAll('image'), ...form.getAll('image[]'), ...form.getAll('mask')];
      const sizes = [];
      for(const f of files) sizes.push((await f.arrayBuffer()).byteLength);
      seen.push({ path, prompt: form.get('prompt'), sizes });
    } else {
      const body = await req.json();
      /* an answer that does not come before the test cancels */
      if(body.prompt === 'slow') await new Promise(resolve => setTimeout(resolve, 1500));
      seen.push({ path, prompt: body.prompt });
      if(body.n > 1) return reply({ data: Array.from({ length: body.n }, () => ({ b64_json: base64(PNG), model: body.model })) });
      pictures = body.image;
      if(body.image_id) {
        posted = body;
        return reply({ data: [{ b64_json: base64(PNG), id: body.image_id, version: 3, composite: body.composite ? { changed_outside: 0.031 } : undefined }] });
      }
    }

    if(seen.at(-1).prompt === 'refuse') return new Response(JSON.stringify({ error: { message: 'quota' } }), { status: 429 });
    return new Response(JSON.stringify({ data: [{ b64_json: base64(PNG) }] }), { headers: { 'content-type': 'application/json' } });
  }
});
const url = `http://127.0.0.1:${server.port}/v1`;
setenv('PHALANX_IMAGE_URL', url);
runtime.opts = { root: tmp };
runtime.tui = null;

const log = [];
const say = console.log;
const quiet = async fn => {
  console.log = (...a) => log.push(a.join(' '));
  try {
    await fn();
  } finally {
    console.log = say;
  }
};

exec(['sh', '-c', `printf 'um carro vermelho, ação\\n' > ${tmp}/dash.txt`]);
await quiet(() => cmdImage('/image -p dash.txt'));
eq('prompt file', seen.at(-1), { path: '/v1/images/generations', prompt: 'um carro vermelho, ação' });
eq('saved under the prompt name', readBytes(`${tmp}/dash.png`)?.byteLength, 10);

await quiet(() => cmdImage('/image -e last -r a.png -m a.png bluer, ação'));
eq('edit: source, reference and mask arrive whole', seen.at(-1), { path: '/v1/images/edits', prompt: 'bluer, ação', sizes: [10, 10, 10] });
eq('the edit is a new file', readBytes(`${tmp}/dash-2.png`)?.byteLength, 10);

/* -e last and `last` survive a restart: the module state is forgotten, the saved state.json is read back */
runtime.cacheKey = 'img-test';
forgetImageState();
await quiet(() => cmdImage('/image -o mem.png remembered'));
eq('remembered a picture with a cacheKey', readBytes(`${tmp}/mem.png`)?.byteLength === 10 && /saved to/.test(log.at(-1)), true);
forgetImageState(); /* as a restart does */
await quiet(() => cmdImage('/image -e last -r a.png redder'));
eq('after a restart -e last still edits the saved picture', seen.at(-1).prompt, 'redder');
/* a saved path that no longer exists counts as none */
await quiet(() => cmdImage('/image -o gone.png gone'));
saveSessionState(runtime.cacheKey, { imageLast: `${tmp}/gone.png` });
exec(['rm', '-rf', `${tmp}/gone.png`]);
forgetImageState();
await quiet(() => cmdImage('/image -e last x'));
eq('a saved path that no longer exists counts as none', /no picture made/.test(log.at(-1)), true);
runtime.cacheKey = null;
await quiet(() => cmdImage('/image refuse'));
eq('a refusal is shown', log.at(-1), '(no image: quota)');
eq('and sent once', seen.filter(s => s.prompt === 'refuse').length, 1);

const before = seen.length;
await quiet(() => cmdImage('/image -r missing.png x'));
eq('a missing file sends nothing', [seen.length, /cannot read/.test(log.at(-1))], [before, true]);

await quiet(() => cmdImage('/image list gauge'));
eq('list', [gets.at(-1), log.at(-1)], ['/v1/images?q=gauge', 'ab12  2026-12-30 11:00  2 versions  a gauge']);
await quiet(() => cmdImage('/image info ab12'));
eq('info', log.at(-1).split('\n').slice(1), ['chat: https://gemini.google.com/app/ab12', '  v1  generate  4x2  1 ref  v1', '  v2  edit  4x2  from v1  composite  1 ref  v2']);
await quiet(() => cmdImage('/image link ab12:2'));
eq('link', log.at(-1), `chat: https://gemini.google.com/app/ab12\nfile: ${url}/images/ab12/versions/2/file\ncomposite: ${url}/images/ab12/versions/2/file?composite=1`);
await quiet(() => cmdImage('/image info nope'));
eq('unknown image', log.at(-1), '(no such image, see /image list)');

await quiet(() => cmdImage('/image get ab12 composite refs'));
eq('get: the composite of the newest version', gets.slice(-3), ['/v1/images/ab12/versions/2', '/v1/images/ab12/versions/2/file?composite=1', '/v1/images/ab12/versions/2/refs/1']);
await quiet(() => cmdImage('/image get ab12:2'));
await quiet(() => cmdImage('/image get ab12:2'));
eq('downloads never overwrite', readdir(tmp)[0].filter(n => n.startsWith('ab12')).sort(), ['ab12-v2-2.png', 'ab12-v2-composite-ref1.png', 'ab12-v2-composite.png', 'ab12-v2.png']);

await quiet(() => cmdImage('/image refine last region=0,0,.5,.5 composite=on -r a.png redder'));
eq('refine: the stored image by id', [posted.image_id, posted.version, posted.region, posted.composite, posted.prompt, posted.image.length], ['ab12', 2, '0,0,.5,.5', true, 'redder', 1]);
eq('its answer is saved and named', [readBytes(`${tmp}/ab12-v3.png`)?.byteLength, log.includes('(image ab12:3)'), log.includes('(composite: the model changed 3.1% of the pixels outside the region, they are restored)')], [10, true, true]);
const sent = seen.length;
await quiet(() => cmdImage('/image refine ab12 -m missing.png x'));
eq('a missing mask sends nothing', seen.length, sent);

/* a gateway session names the variable its key is in, opts.apiKey stays empty */
setenv('MY_GATEWAY_KEY', 'gateway-key');
setenv('OPENAI_API_KEY', 'another-key');
unsetenv('PHALANX_IMAGE_URL');
Object.assign(runtime, { opts: { root: tmp, apiKeyEnv: 'MY_GATEWAY_KEY' }, client: { baseUrl: url }, gateway: { enabled: true } });
await quiet(() => cmdImage('/image --model freellm/flux -o gw.png a tree'));
eq('the session key is sent to its gateway', auth, 'Bearer gateway-key');
Object.assign(runtime, { opts: { root: tmp }, client: null, gateway: null });
setenv('PHALANX_IMAGE_URL', url);

/* jobs: the sender of a line is told how it ended */
const events = [];
const fromClient = line => {
  runtime.lineReply = e => events.push(e);
  const done = cmdImage(line);
  runtime.lineReply = null;
  return done;
};
await quiet(() => fromClient('/image -o job.png a car'));
eq('job events', events.map(e => [e.type, e.id, e.ok, e.path]), [['job', events[0]?.id, undefined, undefined], ['job_done', events[0]?.id, true, `${tmp}/job.png`]]);

events.length = 0;
await quiet(() => fromClient('/image refuse'));
eq('a failed job says why', [events.at(-1).ok, events.at(-1).error], [false, 'quota']);
await quiet(() => cmdImage('/image history 1'));
eq('and stays in the history', /  refuse\n    failed after \d+s: quota\n/.test(log.at(-1)), true);

events.length = 0;
await quiet(() => fromClient('/image -r missing.png x'));
eq('a failure before the job', events.map(e => [e.type, e.id, e.ok]), [['job_done', null, false]]);

events.length = 0;
await quiet(() => fromClient('/image get ab12:2'));
eq('get reports its file', [events[0]?.ok, events[0]?.image, events[0]?.version, /ab12-v2/.test(events[0]?.path)], [true, 'ab12', 2, true]);

events.length = 0;
let slow;
await quiet(async () => {
  slow = fromClient('/image slow');
  await new Promise(resolve => setTimeout(resolve, 100));
  const id = events[0].id;
  await cmdImage('/image jobs');
  eq('a running job is listed', new RegExp(`^${id}  \\d+s  slow$`).test(log.at(-1)), true);
  eq('a restart is refused meanwhile', /restart refused: 1 image job/.test(await restartNow()), true);
  await cmdImage(`/image cancel ${id}`);
  await slow;
  await cmdImage('/image jobs');
});
eq('cancelled', [events.at(-1).ok, events.at(-1).error, log.at(-1)], [false, 'cancelled', '(no image jobs run)']);
eq('a longer line is a prompt', [parseLibraryArgs('jobs of the future'), parseLibraryArgs('cancel the noise')], [null, null]);

/* Tab offers the image model ids */
runtime.imageModels = ['freellm/flux'];
eq('model ids complete', [completeArgs('/model', ['image'], '').includes('freellm/flux'), completeArgs('/image', ['--model'], '').includes('freellm/flux')], [true, true]);

/* size and count: every picture saved, recorded and counted */
eq('size and count', parseImageArgs(' -s 512x512 -n 2 x'), { prompt: 'x', refs: [], size: '512x512', n: 2 });
eq('bad size and count', [!!parseImageArgs(' -s big x').error, !!parseImageArgs(' -n 9 x').error], [true, true]);
events.length = 0;
await quiet(() => fromClient('/image --model sd -n 2 -s 512x512 -o two.png twins'));
eq('two pictures', events.at(-1).paths, [`${tmp}/two.png`, `${tmp}/two-2.png`]);
await quiet(() => cmdImage('/image history 1'));
eq('history', [/sd  twins/.test(log.at(-1)), log.at(-1).includes(`${tmp}/two-2.png`), /today: .*sd: 2/.test(log.at(-1))], [true, true, true]);
await quiet(() => cmdImage('/image -n 2 x'));
eq('the bridge takes no count', /no --size, no -n/.test(log.at(-1)), true);

/* the web app is told of jobs and pictures */
const told = [];
runtime.control = { event: e => told.push(e) };
await quiet(() => cmdImage('/image --model sd -o web.png shown'));
eq('control events', [told.map(e => [e.type, !!e.done]), told.find(e => e.type === 'image').files], [[['image_job', false], ['image', false], ['image_job', true]], [`${tmp}/web.png`]]);
runtime.control = null;

/* a gateway model that takes no source picture is refused before sending */
const sent0 = seen.length;
runtime.gateway = { enabled: true, api: async () => ({ models: [{ modality: 'image', modelId: 'flux', platform: 'nvidia' }, { modality: 'image', modelId: 'horde', platform: 'aihorde' }] }) };
await quiet(() => cmdImage('/image --model freellm/flux -e two.png red'));
eq('no source picture', [/takes no source picture/.test(log.at(-1)), seen.length - sent0], [true, 0]);
await quiet(() => cmdImage('/image --model freellm/horde -e two.png -o three.png red'));
eq('an editing model is asked', seen.length - sent0, 1);
runtime.gateway = null;

/* -e [image #N] edits the attached picture */
runtime.attachStore = new AttachStore();
const edited = runtime.attachStore.add({ kind: 'image', mime: 'image/png', data: base64(PNG) });
await quiet(() => cmdImage(`/image --model gpt-image-1 -e ${edited} -o pasted.png bluer`));
eq('the attached picture is edited', [seen.at(-1).path, seen.at(-1).prompt], ['/v1/images/edits', 'bluer']);
runtime.attachStore = null;

/* freellm/ID goes to the gateway from a session on another provider */
setenv('PHALANX_IMAGE_URL', '');
setenv('FREELLMAPI_URL', url);
await quiet(() => cmdImage('/image --model freellm/flux -e a.png -o gw.png redder'));
eq('gateway edit of a named model', [seen.at(-1), pictures?.length], [{ path: '/v1/images/generations', prompt: 'redder' }, 1]);
setenv('PHALANX_IMAGE_URL', url);

/* attached pictures are references, their labels no part of the prompt */
runtime.attachStore = new AttachStore();
const label = runtime.attachStore.add({ kind: 'image', mime: 'image/png', data: base64(PNG) });
await quiet(() => cmdImage(`/image in this style ${label}`));
eq('an attached picture is sent as a reference', [seen.at(-1), pictures], [{ path: '/v1/images/generations', prompt: 'in this style' }, [`data:image/png;base64,${base64(PNG)}`]]);

const kept = runtime.attachStore.add({ kind: 'image', mime: 'image/png', data: base64(PNG) });
await quiet(() => cmdImage(`/image list ${kept}`));
eq('list takes none and leaves it', [log.at(-1), runtime.attachStore.size], ['(list takes no attached picture)', 1]);

const client = new OpenAIClient({ baseUrl: url, apiKey: 'k', model: 'gemini-image' });
await quiet(() => saveLinkedImages(`![image](${url}/images/files/img-1.png)`, client));
eq('a linked picture is saved', readBytes(`${tmp}/image.png`)?.byteLength, 10);
client.destroy();

/* C15: control clients have a cap per day, the terminal has none */
setenv('PHALANX_IMAGE_LIMIT', '2');
runtime.cacheKey = `img-limit-${getpid()}`;
const asked = seen.length;
await quiet(async () => {
  await fromClient('/image -n 2 -o cap.png --model flux two');
  await fromClient('/image one too many');
  await cmdImage('/image typed at the terminal');
});
eq('the cap stops the client, not the terminal', [seen.length - asked, events.at(-1).ok, /limit of 2 pictures/.test(events.at(-1).error)], [2, false, true]);
runtime.cacheKey = null;

/* a png with a broken data chunk: timg never finishes it */
const damaged = saveImage(Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PQQ0AIBDAMMC/58MCP7KkVbDv9swKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA+NcAE0UBv7jS4ekAAAAASUVORK5CYII='), c => c.charCodeAt(0)).buffer, `${tmp}/damaged.png`);
const started = Date.now();
preview(damaged, 64, 20, 1);
eq('a damaged picture does not hang the preview', Date.now() - started < 8000, true);

server.stop(true);
exec(['rm', '-rf', tmp]);
console.log(failed ? `test-image: ${failed} failed` : 'test-image: ok');
exit(failed ? 1 : 0);
