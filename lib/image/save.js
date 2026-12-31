/**
 * image/save: a received picture as a file that replaces no earlier one, and
 * shown in the terminal.
 *
 * ```js
 * const path = saveImage(bytes, '/p/dash.png');  // '/p/dash-2.png' if taken
 * showImage(path);                               // needs timg
 * ```
 */
import { open, popen } from 'std';
import { close, open as osOpen, write, O_CREAT, O_EXCL, O_WRONLY } from 'quickjs:os';
import { imageExt } from './request.js';

/* the whole file as ArrayBuffer, null if it cannot be read */
export function readBytes(path) {
  const f = open(path, 'rb');
  if(!f) return null;

  f.seek(0, 2);
  const size = f.tell();
  f.seek(0, 0);
  const buf = new ArrayBuffer(Math.max(0, size));
  const got = f.read(buf, 0, buf.byteLength);
  f.close();
  return got === size && size > 0 ? buf : null;
}

/* writes `bytes` to `path`, or to the first free -2, -3... of it.
 *
 *   ArrayBuffer  bytes
 *   string       path   its extension is replaced by the one of the content;
 *                       a trailing -N counts on: dash-2.png -> dash-3.png
 *
 *   returns  the path written
 *   throws   Error when no image or the file cannot be created
 */
export function saveImage(bytes, path) {
  const ext = imageExt(bytes);
  if(!ext) throw new Error('the answer is not a png, jpeg or webp image');

  const stem = path.replace(/\.(png|jpe?g|webp)$/i, '');
  const numbered = /^(.*)-(\d{1,3})$/.exec(stem);
  const base = numbered ? numbered[1] : stem;
  const first = numbered ? Number(numbered[2]) : 1;

  for(let n = first; n < first + 1000; n++) {
    const file = `${n === 1 ? base : `${base}-${n}`}.${ext}`;
    const fd = osOpen(file, O_WRONLY | O_CREAT | O_EXCL, 0o644);
    if(fd === -17 /* EEXIST */) continue;
    if(fd < 0) throw new Error(`cannot write ${file} (error ${-fd})`);

    const done = write(fd, bytes, 0, bytes.byteLength);
    close(fd);
    if(done !== bytes.byteLength) throw new Error(`cannot write ${file}`);
    return file;
  }
  throw new Error(`no free name for ${path}`);
}

const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

/* the picture as coloured block characters, '' without timg; only colour
 * sequences are kept, the screen belongs to the TUI. timg spins forever on a
 * damaged picture and the session waits for it, hence the time limit */
export function preview(path, columns = 64, rows = 20, seconds = 10) {
  const f = popen(`timeout -k 2 ${seconds} timg -pq -g ${columns}x${rows} ${quote(path)} </dev/null 2>/dev/null`, 'r');
  if(!f) return '';

  const out = f.readAsString() ?? '';
  f.close();
  return out.replace(/\x1b\[[0-9;?]*[A-Za-ln-z]|\r/g, '').replace(/\n+$/, '');
}

/* opens the picture in the desktop's viewer, detached */
export function openViewer(path) {
  popen(`setsid -f xdg-open ${quote(path)} >/dev/null 2>&1`, 'r')?.close();
}
