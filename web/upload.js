/* upload: images the browser sends with a prompt (POST /upload). The file is saved under the runtime
 * dir; the session reads it by path (`submit` + `files`, lib/agent/start-control.js). Pure fs, so tests can import it. */
import fs, { rmSync } from "fs";

export const MAX_IMAGE = 5 << 20; // same cap as lib/attach/attachments.js MAX_BYTES.image
const KEEP_MS = 3600e3; // an upload older than this is removed on the next upload
const TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const extOf = name => String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];

/* where uploads go: $XDG_RUNTIME_DIR/phalanx/uploads, next to the sessions' control sockets */
export const uploadDir = () => `${process.env.XDG_RUNTIME_DIR || `${process.env.HOME}/.cache`}/phalanx/uploads`;

/* a file name that is safe on disk: `my pic (1).PNG` -> `my_pic_1_.png`, never a path */
export const safeName = name =>
  String(name)
    .split("/")
    .pop()
    .replace(/[^\w.-]+/g, "_")
    .slice(-60)
    .toLowerCase();

export const isImageName = name => extOf(name) in TYPES;

/* saves `bytes` as DIR/<time>-<name>; returns { path } or { error } (wrong type, empty, too big) */
export function saveUpload(dir, name, bytes) {
  if(!isImageName(name)) return { error: `${name}: not an image (png jpg webp gif)` };
  if(!bytes?.length) return { error: `${name}: empty` };
  if(bytes.length > MAX_IMAGE) return { error: `${name}: ${(bytes.length / 1048576).toFixed(1)} MB, more than ${MAX_IMAGE >> 20} MB` };
  fs.mkdirSync(dir, { recursive: true });
  prune(dir);
  const path = `${dir}/${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}-${safeName(name)}`;

  fs.writeFileSync(path, bytes);
  return { path };
}

/* true when `path` is a file this module saved in `dir`: a direct child, no `..`, an image name */
export const isUpload = (dir, path) => typeof path == "string" && path.startsWith(`${dir}/`) && !path.slice(dir.length + 1).includes("/") && !path.includes("..") && isImageName(path);

function prune(dir, now = Date.now()) {
  try {
    for(const f of fs.readdirSync(dir)) {
      const p = `${dir}/${f}`;

      if(now - fs.statSync(p).mtimeMs > KEEP_MS) rmSync(p);
    }
  } catch {}
}
