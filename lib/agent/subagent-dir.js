/**
 * The directory the task text itself names, when `files` does not already scope the sub-agent:
 * the only directory in the task that exists under `root` (absolute or `~/...` paths, a path
 * with a slash, or a bare word naming an existing project directory - ordinary words that are
 * not directories are ignored). A bare `README.md` the sub-agent then reads resolves inside it,
 * not at the session root.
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
  let found = cands.filter(c => fileMode(c.dir) === S_IFDIR);
  /* when a path with a slash names a directory, the bare words in the task are ordinary English
     words, not references (`src` in "Document the src/lib layout" is not a second directory) */
  if(found.some(c => !c.bare)) found = found.filter(c => !c.bare);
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
