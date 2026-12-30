/**
 * provider-files: what is cached about one provider, in
 * `~/.cache/phalanx/providers/<provider>.json`, grouped by URL.
 *
 * ```js
 * updateProvider('freellm', 'http://localhost:3001', { token });
 * readProvider('freellm', 'http://localhost:3001').token;
 * updateProvider('freellm', 'http://localhost:3001', { token: undefined }); // drops it
 * ```
 *
 * The files are mode 0600, they hold the dashboard token.
 */
import { loadFile } from 'std';
import { TextEncoder } from 'textcode';
import { open, write, close, mkdir, rename, stat, getpid, O_WRONLY, O_CREAT, O_TRUNC } from 'quickjs:os';
import { cacheDir } from './session-cache.js';

export const providerPath = provider => `${cacheDir()}/providers/${provider}.json`;

const cache = new Map(); /* path -> { all, mtime } */

/* the whole file, parsed again only when its mtime moved: parsing a large
   one on every write is a stall */
function load(path) {
  const mtime = stat(path)[0]?.mtime;
  const hit = cache.get(path);
  if(hit && hit.mtime === mtime) return hit.all;
  let all = {};
  try {
    all = JSON.parse(loadFile(path)) ?? {};
  } catch(e) {}
  cache.set(path, { all, mtime });
  return all;
}

/** what is cached for `url` of a provider, {} when nothing is */
export const readProvider = (provider, url) => load(providerPath(provider))[url] ?? {};

/* merges `patch` into the entry of `url` and writes the file.
 *
 *   string  provider  freellm, bridge, ...
 *   string  url       the provider's base address
 *   object  patch     keys to set, an undefined value removes one
 *
 *   returns  whether it was written
 */
export function updateProvider(provider, url, patch) {
  const path = providerPath(provider);
  const all = load(path);
  const entry = { ...all[url], ...patch };
  for(const k of Object.keys(patch)) if(patch[k] === undefined) delete entry[k];
  all[url] = entry;

  for(const d of [cacheDir(), `${cacheDir()}/providers`]) mkdir(d, 0o700);

  const text = JSON.stringify(all);
  /* a per-process temp name, so two processes never write one file; the read-to-rename
   * window that stays is accepted (no lock): a lost write is rare and the value is a cache */
  const tmp = `${path}.${getpid()}.tmp`;
  const fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC, 0o600);
  if(fd < 0) return false;
  /* os.write takes bytes */
  const bytes = new TextEncoder().encode(text).buffer;
  const written = write(fd, bytes, 0, bytes.byteLength);
  close(fd);
  if(written !== bytes.byteLength || rename(tmp, path) !== 0) return false;

  cache.set(path, { all, mtime: stat(path)[0]?.mtime });
  return true;
}
