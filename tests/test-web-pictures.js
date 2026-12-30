/* test-web-pictures.js: the /image lines the web app writes and which files it may serve */
import { exit } from 'std';
import { imageLine, retryLine } from '../web/image-lines.js';
import { maySee, pictureType, readPictures } from '../web/pictures.js';
import { parseImageArgs } from '../lib/image/request.js';
import { writeFileSync, rmSync } from 'fs';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};
const parsed = line => parseImageArgs(line.slice('/image'.length));

eq('an edit with a blank in the path', parsed(imageLine({ edit: '/p/a b.png', prompt: 'redder\nstill' })), { prompt: 'redder still', refs: [], edit: '/p/a b.png' });
eq('everything', parsed(imageLine({ model: 'freellm/x', size: '512x512', n: '2', refs: ['/r.png'], prompt: '-5 degrees' })), { prompt: '-5 degrees', refs: ['/r.png'], model: 'freellm/x', size: '512x512', n: 2 });
eq('one picture is no -n', imageLine({ n: 1, prompt: 'x' }), '/image x');
eq('retry of a masked edit', parsed(retryLine({ prompt: 'p', model: 'm', edit: true, mask: true, inputs: ['/e.png', '/r.png', '/mask.png'] })), { prompt: 'p', refs: ['/r.png'], model: 'm', edit: '/e.png', mask: '/mask.png' });
eq('retry leaves pasted pictures out', retryLine({ prompt: 'p', model: 'm', inputs: ['attached'] }), '/image --model m p');

const file = `/tmp/phalanx-test-pictures-${Date.now()}.jsonl`;
writeFileSync(file, `${JSON.stringify({ prompt: 'a', files: ['/p/1.png'], inputs: ['/p/ref.jpg'] })}\nbroken\n${JSON.stringify({ prompt: 'b', files: ['/p/2.png'] })}\n`);
const entries = readPictures(file);
rmSync(file);
eq('newest first, bad lines left out', entries.map(e => e.prompt), ['b', 'a']);
eq('no history file', readPictures('/nonexistent'), []);
eq(
  'served: history and uploads only',
  ['/p/1.png', '/p/ref.jpg', '/up/x.png', '/p/other.png', '/etc/passwd', '/up/../etc/a.png'].map(p => maySee(p, entries, '/up')),
  [true, true, true, false, false, false],
);
eq('types', [pictureType('/a.JPG'), pictureType('/a.txt')], ['image/jpeg', null]);

console.log(failed ? `test-web-pictures: ${failed} failed` : 'test-web-pictures: ok');
exit(failed ? 1 : 0);
