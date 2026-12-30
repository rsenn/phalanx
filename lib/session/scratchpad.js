/**
 * scratchpad: per-session scratch directory under /tmp/phalanx-<uid>/<encoded-root>/<session-id>/scratchpad/
 *
 * ```js
 * const base = scratchBaseDir({ uid: 1000 });                    // '/tmp/phalanx-1000'
 * const enc = encodeProjectRoot('/home/user/project');           // '-home-user-project'
 * const dir = scratchDir({ root: '/home/user/project', sessionId: 'abc123', uid: 1000 });
 * // '/tmp/phalanx-1000/-home-user-project/abc123/scratchpad'
 * await ensureScratchDir({ root: '/home/user/project', sessionId: 'abc123' });
 * isInScratch('/tmp/phalanx-1000/-home-user-project/abc123/scratchpad/file.txt', dir); // true
 * isInScratch('/tmp/phalanx-1000/-home-user-project/abc123/scratchpad/../../etc/passwd', dir); // false
 * ```
 */

import { realpath } from 'quickjs:os';
import { mkdir, stat } from 'quickjs:os';

/**
 * Name: scratchBaseDir
 * Usage: scratchBaseDir({ uid?: number })
 * Args:  opts?: { uid?: number }
 * Ret:   string - the base directory /tmp/phalanx-<uid>
 * Throws: never
 */
export function scratchBaseDir(opts = {}) {
  const uid = opts.uid ?? (typeof process !== 'undefined' && process.getuid ? process.getuid() : 1000);
  return `/tmp/phalanx-${uid}`;
}

/**
 * Encodes a project root path for use as a directory component.
 * Replaces '/' and unsafe characters with '-', preserves leading '-'.
 *
 * Name: encodeProjectRoot
 * Usage: encodeProjectRoot(root)
 * Args:  root: string - absolute project root path
 * Ret:   string - encoded path safe for directory names
 * Throws: never
 */
export function encodeProjectRoot(root) {
  const real = String(root).replace(/\/+$/, '');
  // Replace all non-alphanumeric, non-dot, non-underscore, non-hyphen with '-'
  // Collapse multiple '-' into one
  return '-' + real.slice(1).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-');
}

/**
 * Sanitizes a session ID to be filesystem-safe.
 * Allows only [A-Za-z0-9._-], replaces others with deterministic hash.
 *
 * Name: sanitizeSessionId
 * Usage: sanitizeSessionId(sessionId)
 * Args:  sessionId: string
 * Ret:   string - sanitized session ID
 * Throws: never
 */
export function sanitizeSessionId(sessionId) {
  const clean = String(sessionId).replace(/[^A-Za-z0-9._-]/g, '_');
  // If the result is empty or only underscores, use a hash
  if (!clean || /^_+$/.test(clean)) {
    let h = 5381;
    for (let i = 0; i < sessionId.length; i++) {
      h = ((h << 5) + h + sessionId.charCodeAt(i)) | 0;
    }
    return `sess-${(h >>> 0).toString(36)}`;
  }
  return clean;
}

/**
 * Constructs the full scratchpad directory path for a session.
 *
 * Name: scratchDir
 * Usage: scratchDir({ root, sessionId, uid? })
 * Args:  opts: { root: string, sessionId: string, uid?: number }
 * Ret:   string - full path to scratchpad directory
 * Throws: never
 */
export function scratchDir(opts) {
  const base = scratchBaseDir({ uid: opts.uid });
  const encoded = encodeProjectRoot(opts.root);
  const sessionId = sanitizeSessionId(opts.sessionId);
  return `${base}/${encoded}/${sessionId}/scratchpad`;
}

/**
 * Ensures the scratchpad directory exists, creating it recursively.
 * Returns { ok: true, path } on success or { ok: false, reason } on failure.
 *
 * Name: ensureScratchDir
 * Usage: await ensureScratchDir({ root, sessionId, uid? })
 * Args:  opts: { root: string, sessionId: string, uid?: number }
 * Ret:   Promise<{ ok: true, path: string } | { ok: false, reason: string }>
 * Throws: never
 */
export async function ensureScratchDir(opts) {
  try {
    const path = scratchDir(opts);
    // Use std/fs or os module for mkdir -p equivalent
    // In QuickJS, we can use the std.os.mkdir recursively
    const parts = path.split('/').filter(Boolean);
    let current = '/';
    for (const part of parts) {
      current += part + '/';
      try {
        mkdir(current, 0o755);
      } catch (e) {
        // Directory might already exist, check
        try {
          const s = stat(current);
          if (!s.isDirectory) throw new Error('not a directory');
        } catch {
          throw e;
        }
      }
    }
    return { ok: true, path };
  } catch (e) {
    return { ok: false, reason: String(e) };
  }
}

/* collapses `.` and `..` lexically, for paths realpath cannot resolve */
function norm(p) {
  const out = [];
  for(const part of String(p).split('/')) {
    if(part === '..') out.pop();
    else if(part && part !== '.') out.push(part);
  }
  return '/' + out.join('/');
}

/**
 * Checks if a target path is contained within the scratchpad directory.
 * Resolves symlinks and '..' components to prevent escape.
 *
 * Name: isInScratch
 * Usage: isInScratch(targetPath, scratchDir)
 * Args:  targetPath: string - path to check
 *        scratchDir: string - scratchpad directory from scratchDir()
 * Ret:   boolean - true if targetPath is inside scratchDir after resolution
 * Throws: never
 */
export function isInScratch(targetPath, scratchDir) {
  try {
    const resolvedTarget = norm(realpath(targetPath)[0] || targetPath);
    const resolvedScratch = norm(realpath(scratchDir)[0] || scratchDir);
    // Ensure scratchDir ends with '/' for prefix check
    const scratchPrefix = resolvedScratch.endsWith('/') ? resolvedScratch : resolvedScratch + '/';
    return resolvedTarget === resolvedScratch || resolvedTarget.startsWith(scratchPrefix);
  } catch {
    return false;
  }
}
/* the first bare /tmp file a shell command writes to by redirect or tee, else null.
 *
 *   'cat > /tmp/x.entry'  -> '/tmp/x.entry'
 *   'ls /tmp 2>/dev/null' -> null, as is any path inside scratch
 *
 *   string  command  the shell script; heredoc bodies are text, not commands
 *   string  scratch  the session scratchpad, '' checks nothing
 */
export function bareTmpWrite(command, scratch) {
  if(!scratch) return null;

  const code = String(command).replace(/<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?^[ \t]*\2$/gm, '$3');
  const targets = code.matchAll(/(?:>[>|]?|\btee(?:[ \t]+-a)?)[ \t]*["']?(\/tmp\/[^\s"'`;|&<>()]+)/g);

  for(const [, path] of targets) if(path.split('/').includes('..') || !isInScratch(path, scratch)) return path;

  return null;
}
