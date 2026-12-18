/**
 * The directory the task text itself names, when `files` does not already scope the sub-agent:
 * the only directory in the task that exists under `root` (absolute or `~/...` paths, a path
 * with a slash, or a bare word naming an existing project directory - ordinary words that are
 * not directories and paths outside `root` are ignored). A bare `README.md` the sub-agent then reads resolves inside it,
 * not at the session root. A root-relative path outside the named directory keeps the session root.
 *
 *   Array   files  paths from spawn_agent - any entry wins, the task's are ignored
 *   string  task   the task text
 *   string  root   the session root
 *
 *   returns  the directory (absolute where `root` is), else null - nothing that
 *   exists as a directory, more than one (ambiguous), or `files` was given
 */

import { S_IFDIR } from 'quickjs:os';
import { fileMode } from '../match.js';
import { expandHome } from '../paths.js';

export function taskDir(files, task, root) {
  if(Array.isArray(files) && files.length) return null;
  const cands = [];
  const re = /~\/[\w.@-]+(?:\/[\w.@-]+)*|\/[\w.@-]+(?:\/[\w.@-]+)*|[\w.@-]+(?:\/[\w.@-]+)*/g;
  let m;
  while((m = re.exec(task))) {
    const p = expandHome(m[0].replace(/[.,;]$/, ""));
    if(!p || !/\w/.test(p)) continue;
    const dir = (p.startsWith("/") || root === "." ? p : `${root.replace(/\/$/, "")}/${p}`).replace(/(.)\/+$/, "$1");
    cands.push({ dir, bare: !p.includes("/") });
  }
  /* a directory outside the project (a cache or log path the task cites) never becomes the root:
     `web/server.js` would resolve inside it */
  const inside = d => root === "." ? !d.startsWith("/") : d === root.replace(/\/$/, "") || d.startsWith(`${root.replace(/\/$/, "")}/`);
  let found = cands.filter(c => inside(c.dir) && fileMode(c.dir) === S_IFDIR);
  /* when a path with a slash names a directory, the bare words in the task are ordinary English
     words, not references (`src` in "Document the src/lib layout" is not a second directory) */
  if(found.some(c => !c.bare)) found = found.filter(c => !c.bare);
  /* a root-relative path outside a candidate (`doc/X.md` beside `web/`) keeps the session root */
  const escapes = (c, o) => inside(o.dir) && o.dir !== c.dir && !o.dir.startsWith(`${c.dir.replace(/\/$/, "")}/`);
  found = found.filter(c => !cands.some(o => !o.bare && escapes(c, o)));
  return found.length === 1 ? found[0].dir : null;
}

/**
 * The directory a sub-agent works in: `files` holding exactly one entry that is a directory.
 *
 *   Array   files  paths from spawn_agent, relative to `root` or absolute
 *   string  root   the session root
 *
 *   returns  the directory (absolute where `root` is), else null
 */
export function subAgentDir(files, root) {
  if(!Array.isArray(files) || files.length !== 1 || typeof files[0] !== "string") return null;
  const p = expandHome(files[0]);
  const dir = p.startsWith("/") || root === "." ? p : `${root.replace(/\/$/, "")}/${p.replace(/^\.\//, "")}`;
  return fileMode(dir) === S_IFDIR ? dir.replace(/(.)\/+$/, "$1") : null;
}
