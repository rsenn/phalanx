/**
 * ingest: the files a sub-agent model reads without calling tools (doc/17_ARCHITECTURE.md, "Ingest").
 *
 * ```js
 * const { files, skipped } = collectIngestFiles(['doc/', 'README.md', 'src/*.js'], root);   // [{ path, text, cut }]
 * ingestPrompt('which synthesis methods are named?', files[0])    // the one request for that file
 * foldNotes([{ path: 'a.md', answer: '- modal synthesis' }, { path: 'b.md', answer: 'NOTHING' }])
 *   // { text: 'a.md: - modal synthesis', read: 2, found: 1 }
 * ```
 */
import { loadFile } from 'std';
import { fileMode, globMatch, isGlobPattern, walk } from '../match.js';

const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;

export const MAX_FILES = 60;
const HEAD = 8 * 1024;
const TAIL = 4 * 1024;
export const MAX_NOTES_CHARS = 6000;

const SKIP = /(^|\/)(node_modules|\.git|build[^/]*|dist|out)\/|\.min\.(js|css)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$|\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|xz|so|o|a|wasm|bin|woff2?|ttf|sqlite3?|db)$/i;

/** the path under the root, "./" and a leading root removed */
const rel = (p, root) => p.replace(/^\.\//, '').replace(root === '.' ? /^$/ : new RegExp(`^${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), '');

/**
 * The text files named by `paths` (a file, a directory = its text files recursively, or a glob), de-duplicated, at most `max`.
 * A long file is cut to its head and tail (`cut` is true).
 *
 * @param {string[]} paths
 * @param {string} root
 * @param {number} [max]
 * @returns {{files: {path: string, text: string, cut: boolean}[], skipped: string[], more: number}}
 */
export function collectIngestFiles(paths, root = '.', max = MAX_FILES) {
  const skipped = [];
  const lists = [];
  const at = p => (root === '.' ? p : `${root}/${p}`);

  /* the files of one directory: READMEs first, then Markdown and text, then the rest, each group sorted */
  const prio = f => (/(^|\/)readme[^/]*$/i.test(f) ? 0 : /\.(md|txt)$/i.test(f) ? 1 : 2);

  for(const raw of paths ?? []) {
    const p = String(raw).trim().replace(/^\.\//, '');
    if(!p) continue;

    let found = [];

    if(isGlobPattern(p)) found = globMatch(p, root);
    else {
      const mode = fileMode(at(p));

      if(mode === 0) skipped.push(`${p} (not found)`);
      else if((mode & 0o170000) === S_IFDIR) found = [...walk(at(p.replace(/\/$/, '') || '.'), root)].map(f => rel(f, root));
      else if((mode & 0o170000) === S_IFREG) found = [p];
      else skipped.push(`${p} (not a regular file)`);
    }

    lists.push(found.filter(f => !SKIP.test(f)).sort((x, y) => prio(x) - prio(y) || (x < y ? -1 : 1)));
  }

  /* one file from each path in turn: a survey of fifty directories reads each of them, not the first few */
  const picked = [];
  const seen = new Set();

  for(let round = 0; picked.length < max; round++) {
    let any = false;

    for(const list of lists) {
      if(round >= list.length) continue;
      any = true;

      if(!seen.has(list[round]) && picked.length < max) {
        seen.add(list[round]);
        picked.push(list[round]);
      }
    }

    if(!any) break;
  }

  const total = new Set(lists.flat()).size;
  const files = [];

  for(const path of picked) {
    const text = loadFile(at(path));

    if(text == null || text.includes('\0')) {
      skipped.push(`${path} (unreadable or binary)`);
      continue;
    }

    const cut = text.length > HEAD + TAIL;
    files.push({ path, text: cut ? `${text.slice(0, HEAD)}\n... (middle cut) ...\n${text.slice(-TAIL)}` : text, cut });
  }

  return { files, skipped, more: Math.max(0, total - picked.length) };
}

/** the one request for one file: no tools, an answer from the text only, short */
export const ingestPrompt = (task, file) => `${task}

Answer from the text below only. At most 4 short lines. If the text has nothing for this, answer exactly NOTHING.

FILE: ${file.path}${file.cut ? ' (long: head and tail shown)' : ''}
${file.text}`;

/** true when a model's answer says the file had nothing */
export const isNothing = answer => !String(answer ?? '').trim() || /^\W*nothing\W*$/i.test(String(answer).trim());

/**
 * The answers as `path: notes` lines, files with nothing counted only, the text cut at `max` characters.
 *
 * @param {{path: string, answer: string}[]} notes
 * @returns {{text: string, read: number, found: number}}
 */
export function foldNotes(notes, max = MAX_NOTES_CHARS) {
  const found = notes.filter(n => !isNothing(n.answer));
  let text = found.map(n => `${n.path}: ${String(n.answer).trim().replace(/\n+/g, '\n  ')}`).join('\n');

  if(text.length > max) text = `${text.slice(0, max)}\n... (cut: ${found.length} files had findings, the notes of the last ones are left out)`;

  return { text, read: notes.length, found: found.length };
}
