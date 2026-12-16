/**
 * clipboard: reads an image from the system clipboard or a file as base64,
 * through the shell (`base64` streams, so the 32 KB cap of runCommand does
 * not apply).
 *
 * ```js
 * readClipboardImage();          // { kind: 'image', mime: 'image/png', data } | null
 * readAttachmentFile('/a/b.wav') // { kind: 'audio', mime: 'audio/wav', data, name } | { error }
 * ```
 */

import { getenv, popen, exit, getenviron, loadFile, open as fopen, out as stdout, err as stderr } from 'std';
import { kindOfPath, MAX_BYTES } from './attachments.js';

const sh = cmd => {
  const f = popen(cmd, 'r');
  if(!f) return '';
  const out = f.readAsString();
  f.close();
  return out ?? '';
};

const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** the first image type the clipboard offers, null when none or no tool */
export function readClipboardImage() {
  const wayland = !!getenv('WAYLAND_DISPLAY');
  const types = sh(wayland ? 'wl-paste --list-types 2>/dev/null' : 'xclip -selection clipboard -t TARGETS -o 2>/dev/null').split('\n');
  const mime = ['image/png', 'image/jpeg', 'image/webp'].find(t => types.includes(t));
  if(!mime) return null;
  const data = sh(`${wayland ? `wl-paste --type ${mime}` : `xclip -selection clipboard -t ${mime} -o`} 2>/dev/null | base64 -w0`).trim();
  return data ? { kind: 'image', mime, data } : null;
}

/** an image or audio file as an attachment; { error } for a missing, unknown or too large file */
export function readAttachmentFile(path) {
  const home = getenv('HOME');
  const p = path.startsWith('~/') ? `${home}${path.slice(1)}` : path;
  const t = kindOfPath(p);
  if(!t) return { error: `${path}: not an image or audio file` };
  const size = +sh(`stat -c %s ${quote(p)} 2>/dev/null`).trim();
  if(!size) return { error: `${path}: cannot read` };
  if(size > MAX_BYTES[t.kind]) return { error: `${path}: ${(size / 1048576).toFixed(1)} MB, more than ${MAX_BYTES[t.kind] >> 20} MB` };
  const data = sh(`base64 -w0 ${quote(p)}`).trim();
  return data ? { ...t, data, name: p.split('/').pop() } : { error: `${path}: cannot read` };
}

/** The first installed clipboard tool (`wl-copy`, `xclip`, `xsel`,
    `pbcopy`), or null if none - for /export's "Copy to clipboard". */
export function pickClipboardTool() {
  for(const n of ["wl-copy", "xclip", "xsel", "pbcopy"]) {
    const probe = popen(`command -v ${n} 2>/dev/null`, "r");
    const found = probe?.readAsString().trim();
    probe?.close();
    if(found) return n;
  }
  return null;
}
