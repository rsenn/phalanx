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

import { getenv, popen, open as fopen } from 'std';
import { kindOfPath, MAX_BYTES } from './attachments.js';
import { red } from '../ansi.js';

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

/* the clipboard's text, '' when there is none or no tool */
export const readClipboardText = () => sh(getenv('WAYLAND_DISPLAY') ? 'wl-paste --no-newline 2>/dev/null' : 'xclip -selection clipboard -o 2>/dev/null');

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
    if(n === "wl-copy" && !getenv("WAYLAND_DISPLAY")) continue; /* no Wayland session: wl-copy cannot connect */
    const probe = popen(`command -v ${n} 2>/dev/null`, "r");
    const found = probe?.readAsString().trim();
    probe?.close();
    if(found) return n;
  }
  return null;
}

const COPY = { 'wl-copy': 'wl-copy', xclip: 'xclip -selection clipboard', xsel: 'xsel --clipboard --input', pbcopy: 'pbcopy' };

/** puts text on the clipboard silently; the tool used, or null if there is none */
export function putClipboard(text) {
  const tool = pickClipboardTool();
  if(!tool) return null;

  const p = popen(COPY[tool], 'w');
  p.puts(text);
  p.close();
  return tool;
}

/* writes `text` to `dir/TIME-TITLE.txt`.
 *
 *   returns  the path, or null when it cannot be written
 */
export function saveText(dir, title, text) {
  const ts = new Date().toISOString().slice(0, 19).replace('T', '-').replaceAll(':', ''),
    slug = String(title).replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60),
    path = `${dir}/${ts}-${slug || 'view'}.txt`,
    f = fopen(path, 'w');

  if(!f) return null;
  f.puts(text);
  f.close();
  return path;
}

/** puts text on the clipboard (the tool /export uses) and says so */
export const copyText = (text, what) => {
  const tool = putClipboard(text);
  if(!tool) return void console.log(red("(no clipboard tool found: install wl-clipboard (wl-copy), xclip, xsel or pbcopy, or save it to a file)"));

  console.log(`\x1b[32m✓ ${what} copied to clipboard\u001b[0m (${tool})`);
};
