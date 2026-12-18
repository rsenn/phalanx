/**
 * paths: shell-style home expansion for paths the user types (/cd, Tab
 * completion).
 *
 *   expandHome('~/Sources')        -> '/home/roman/Sources'
 *   expandHome('~rsenn/x')         -> '/home/rsenn/x'   (from /etc/passwd)
 *   expandHome('src')              -> 'src'
 *   unquote('"My Dir"'), unquote('My\\ Dir')  -> 'My Dir'
 */

import { getenv, loadFile } from 'std';
import { clearTimeout, exec, getcwd, getpid, isatty, kill, realpath, setTimeout, signal, stat, readdir, S_IFDIR, ttyGetWinSize } from 'quickjs:os';

/** home directory of `user` from /etc/passwd, undefined if unknown */
export function homeOf(user) {
  for(const line of (loadFile('/etc/passwd') ?? '').split('\n')) {
    const f = line.split(':');
    if(f[0] === user && f[5]) return f[5];
  }
}

/** path with a leading ~ or ~user replaced by that home directory, else unchanged */
export function expandHome(path) {
  const m = /^~([^/]*)(\/.*)?$/.exec(path);
  if(!m) return path;

  const home = m[1] ? homeOf(m[1]) : (getenv('HOME') ?? homeOf(getenv('USER') ?? ''));
  return home ? home.replace(/\/$/, '') + (m[2] ?? '') : path;
}

/** surrounding quotes and backslash escapes removed */
export function unquote(s) {
  s = s.trim();
  if(s.length > 1 && (s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0]) return s.slice(1, -1);
  return s.replace(/\\(.)/g, '$1');
}

/** Returns './relative/path' if absPath is inside root, else returns absPath unchanged. */
export function toRelativePath(absPath, root) {
  const normRoot = root.endsWith('/') ? root : root + '/';
  if (absPath.startsWith(normRoot)) {
    return './' + absPath.slice(normRoot.length);
  }
  if (absPath === root) return './';
  return absPath;
}

/** an absolute path without . and .. segments (the file need not exist) */
export function normalizePath(path) {
  const out = [];
  for(const part of path.split("/"))
    if(part === "..") out.pop();
    else if(part && part !== ".") out.push(part);
  return `/${out.join("/")}`;
}

/** Absolute, normalised directory for `/cd arg`: ~ is the home directory, a relative arg is taken from the current root (not the process cwd), . and .. are folded. */
export function resolveDir(root, arg) {
  arg = expandHome(unquote(arg));

  const cwd = getcwd()[0];
  const base = root.startsWith("/") ? root : root === "." ? cwd : `${cwd}/${root}`;
  const parts = [];

  for(const part of (arg.startsWith("/") ? arg : `${base}/${arg}`).split("/")) {
    if(part === "" || part === ".") continue;
    if(part === "..") parts.pop();
    else parts.push(part);
  }

  return "/" + parts.join("/");
}

/* a relative path that starts with the root's own name loses it once:
 * root `/p/doc`, `doc/WEB-UI.md` -> `WEB-UI.md`. Kept when `root/doc` exists.
 */
export function stripRootPrefix(path, root) {
  if(typeof path !== 'string' || !root || root === '.') return path;
  const base = root.replace(/\/+$/, '').split('/').pop();
  if(!base || !path.startsWith(`${base}/`)) return path;
  const [st] = stat(`${root.replace(/\/+$/, '')}/${base}`);
  return st && (st.mode & S_IFDIR) === S_IFDIR ? path : path.slice(base.length + 1);
}
