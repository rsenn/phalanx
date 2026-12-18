/* test-web-upload.js: images the web page uploads (web/upload.js): type and size checks, a safe name, only own files are attachable */
import fs from 'fs';
import { rmSync } from 'fs';
import { utimes } from 'quickjs:os';
import { MAX_IMAGE, saveUpload, isUpload, safeName, isImageName } from '../web/upload.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-web-upload: ${what}`);
};

const dir = `/tmp/phalanx-test-upload-${Date.now()}/uploads`;
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

check('safeName strips path and odd characters', safeName('../my pic (1).PNG') === 'my_pic_1_.png');
check('image names', isImageName('a.JPG') && isImageName('a.webp') && !isImageName('a.txt') && !isImageName('png'));

const ok = saveUpload(dir, 'my pic.PNG', png);
check('saved', ok.path?.startsWith(`${dir}/`) && ok.path.endsWith('-my_pic.png') && fs.readFileSync(ok.path).length === png.length);
check('own upload', isUpload(dir, ok.path));
check('not own: outside, nested, dotdot, text', !isUpload(dir, '/etc/passwd.png') && !isUpload(dir, `${dir}/a/b.png`) && !isUpload(dir, `${dir}/../x.png`) && !isUpload(dir, `${dir}/x.txt`) && !isUpload(dir, 5));

check('not an image', saveUpload(dir, 'a.sh', png).error?.includes('not an image'));
check('empty', saveUpload(dir, 'a.png', new Uint8Array(0)).error?.includes('empty'));
check('too big', saveUpload(dir, 'a.png', new Uint8Array(MAX_IMAGE + 1)).error?.includes('more than'));

/* an hour-old file goes on the next upload */
const old = `${dir}/old-a.png`;
fs.writeFileSync(old, 'x');
utimes(old, 1000, 1000);
saveUpload(dir, 'b.png', png);
check('old upload pruned', !fs.existsSync(old) && fs.existsSync(ok.path));

rmSync(dir.replace(/\/uploads$/, ''), { recursive: true, force: true });
console.log('test-web-upload: ok');
