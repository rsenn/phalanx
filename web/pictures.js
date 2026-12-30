/* pictures: the /image history (lib/image/history.js) for the web app, and
 * which files the server may hand out. Pure file reading, so tests import it.
 */
import fs from "fs";
import { isUpload } from "./upload.js";

export const historyFile = () => `${process.env.XDG_CACHE_HOME || `${process.env.HOME}/.cache`}/phalanx/images.jsonl`;

/* the history, newest first, at most `max` entries */
export function readPictures(file = historyFile(), max = 100) {
  let text = "";

  try {
    text = fs.readFileSync(file, "utf8");
  } catch {}

  const out = [];
  const lines = text.split("\n");

  for(let i = lines.length - 1; i >= 0 && out.length < max; i--) {
    try {
      if(lines[i]) out.push(JSON.parse(lines[i]));
    } catch {}
  }

  return out;
}

const TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

export const pictureType = path => TYPES[/\.(\w+)$/.exec(path)?.[1]?.toLowerCase()] ?? null;

/* may `path` be served: a picture the history names, or an upload */
export function maySee(path, entries, uploads) {
  if(!pictureType(path)) return false;

  return isUpload(uploads, path) || entries.some(e => [...(e.files ?? []), ...(e.inputs ?? [])].includes(path));
}
