/* test-image.js: /image against a mock Images API, and the linked pictures of a chat reply */
import './own-cache.js';
import { serve, Response } from 'serve';
import { exit, getenv, loadFile, setenv } from 'std';
import { getpid, mkdir, readdir } from 'os';
import { exec } from 'quickjs:os';
import { answerImage, base64, imageExt, imageRequest, linkedImages, parseImageArgs } from '../lib/image/request.js';
import { readBytes, saveImage } from '../lib/image/save.js';
import { cmdImage, saveLinkedImages } from '../lib/commands/image.js';
import { OpenAIClient } from '../lib/clients/openai-client.js';
import { runtime } from '../lib/session/runtime.js';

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
eq('answer', new Uint8Array(answerImage({ data: [{ b64_json: base64(PNG) }] }).bytes).length, 10);
eq('only links of the own server', linkedImages('![image](http://h:1/v1/images/files/img-1.png) ![x](http://evil/v1/images/files/a.png)', 'http://h:1/v1'), ['http://h:1/v1/images/files/img-1.png']);

/* files */
const tmp = `${getenv('TMPDIR') || '/tmp'}/phalanx-image-${getpid()}`;
mkdir(tmp);
const names = [saveImage(PNG, `${tmp}/a.jpg`), saveImage(PNG, `${tmp}/a.png`), saveImage(PNG, `${tmp}/a-2.png`)].map(p => p.slice(tmp.length + 1));
eq('nothing is overwritten', names, ['a.png', 'a-2.png', 'a-3.png']);

/* the command, against a mock */
const seen = [];
const server = serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: async req => {
    const path = new URL(req.url).pathname;
    if(req.method === 'GET') return new Response(PNG, { headers: { 'content-type': 'image/png' } });

    if(/^multipart/.test(req.headers.get('content-type'))) {
      const form = await req.formData();
      const files = [...form.getAll('image'), ...form.getAll('image[]'), ...form.getAll('mask')];
      const sizes = [];
      for(const f of files) sizes.push((await f.arrayBuffer()).byteLength);
      seen.push({ path, prompt: form.get('prompt'), sizes });
    } else seen.push({ path, prompt: (await req.json()).prompt });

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

await quiet(() => cmdImage('/image refuse'));
eq('a refusal is shown', log.at(-1), '(no image: quota)');
eq('and sent once', seen.filter(s => s.prompt === 'refuse').length, 1);

const before = seen.length;
await quiet(() => cmdImage('/image -r missing.png x'));
eq('a missing file sends nothing', [seen.length, /cannot read/.test(log.at(-1))], [before, true]);

const client = new OpenAIClient({ baseUrl: url, apiKey: 'k', model: 'gemini-image' });
await quiet(() => saveLinkedImages(`![image](${url}/images/files/img-1.png)`, client));
eq('a linked picture is saved', readBytes(`${tmp}/image.png`)?.byteLength, 10);
client.destroy();

server.stop(true);
exec(['rm', '-rf', tmp]);
console.log(failed ? `test-image: ${failed} failed` : 'test-image: ok');
exit(failed ? 1 : 0);
