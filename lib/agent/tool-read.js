import { stat, readdir, S_IFREG, S_IFDIR } from 'quickjs:os';
import { walk, fileMode } from '../match.js';
import { qjsProjectDirs } from '../project/reference-files.js';
import { expandHome, stripRootPrefix, toRelativePath } from '../paths.js';
import { getenv, loadFile } from 'std';
import { isStub } from './context-trim.js';
import { limitOf } from './limits.js';
import { warn } from './tool-requests.js';
import { isToolResult } from '../data/message.js';

const MAX_READ_BYTES = limitOf('readBytes');
export const MAX_LIST_ENTRIES = 300;

export const LISTABLE_EXT = new Set(['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'c', 'h', 'cpp', 'hpp', 'html', 'css', 'md', 'cmake', 'txt', 'sh']);

/* line ranges read so far, by file: { a, b, stamp (size:mtime of the file then), text }.
   A read that lies inside ranges whose text is still in the conversation (their result message is not cut, the file is
   unchanged) is answered with a line, not the text again. */
export const readRanges = new Map();

/* a whole-file read above this many bytes and lines returns the first SOFT_READ_LINES lines and says how to go on: the
   small models read 13-18 KB files whole and paid for them in every later request (doc/12_TRIAGE.md, 2026-12-09) */
export const SOFT_READ_BYTES = limitOf('softReadBytes');

export const SOFT_READ_LINES = limitOf('softReadLines');

export const OVERLAP_NOTE = '[Note: This range overlaps a previous read. Here is the text again to ensure your context is accurate.]\n';

export const TRANSCRIPT_TAIL = 120;

/** Every listable (JS/C/HTML/CSS/Markdown + README*) file under `dir` (relative to `root`), sorted. */
export function listFiles(dir, root) {
  const base = dir ? (root === '.' ? dir : `${root}/${dir}`) : root;
  const out = [];

  const filetime = (f, t = 'mtime') => stat(f)?.[0][t];

  for(const path of walk(base, root)) {
    const rel = root === '.' ? path : path.slice(root.length + 1);
    if(isListable(rel)) out.push([filetime(path), rel]);
    if(out.length >= MAX_LIST_ENTRIES) break;
  }

  return out.sort((a, b) => b[0] - a[0]).map(([tm, fn]) => fn);
}

export function isListable(name) {
  const base = name.slice(name.lastIndexOf('/') + 1);
  if(/^readme/i.test(base)) return true;

  const ext = base.slice(base.lastIndexOf('.') + 1).toLowerCase();
  return LISTABLE_EXT.has(ext);
}

/**
 * If `arg` names (or starts with, path-fashion) a sibling "qjs-*" project
 * (reference-files.js's `qjsProjectDirs()`), resolves it against that
 * project's own directory instead of `root` - so `list_directory`/
 * `read_file` with "qjs-modules" or "qjs-modules/quickjs-archive.c" reach
 * into the sibling project the same way they already reach into this one.
 * Falls back to `root` unchanged for anything that isn't a known project
 * name.
 */
export function resolveBase(arg, root) {
  arg = normalizePath(arg);

  /* absolute (after ~ expansion): used as is, not joined to root */
  if(arg.startsWith('/')) return { base: '.', rel: arg, prefix: '' };

  const slash = arg.indexOf('/');
  const name = slash === -1 ? arg : arg.slice(0, slash);
  const dir = qjsProjectDirs(root).get(name);

  if(dir == null) return { base: root, rel: arg, prefix: '' };

  return { base: dir, rel: slash === -1 ? '' : arg.slice(slash + 1), prefix: name };
}

/** Model-given path made usable: quotes, file:// and $HOME / ${HOME} / ~ expanded, "./" prefix dropped. */
export function normalizePath(p) {
  p = String(p)
    .trim()
    .replace(/^(['"`])(.*)\1$/, '$2')
    .replace(/^file:\/\//, '');
  p = p.replace(/^\$\{?HOME\}?(?=\/|$)/, getenv('HOME') ?? '$&');
  p = expandHome(p);
  while(p.startsWith('./')) p = p.slice(2);
  return p === '.' ? '' : p;
}

/* index in `scope` (the conversation) of an uncut tool result that holds `text`, -1 when none does (cut, compacted,
   reset). The text itself is the identity: tool call ids repeat (`read_file#0` every round). */
export function liveRead(scope, text) {
  if(!text.trim()) return -1;

  for(let i = scope.length - 1; i >= 0; i--) {
    const m = scope[i];
    if(isToolResult(m) && typeof m.content === 'string' && !isStub(m) && !isStub(m.content) && m.content.includes(text)) return i;
  }

  return -1;
}

/* whether the lines a..b are inside the union of the ranges */
export function covered(ranges, a, b) {
  let at = a;

  for(const r of [...ranges].sort((x, y) => x.a - y.a)) {
    if(r.a > at) break;
    at = Math.max(at, r.b + 1);
  }

  return at > b;
}

/**
 * up to 3 names of `entries` that `name` may have meant: same name in another case, same stem (`DSP` for `DSP.txt`),
 * or one contains the other
 *
 *   nearEntries('readme.list', ['README.md', 'src'])   // ['README.md']
 */
export function nearEntries(name, entries) {
  const stem = n => n.toLowerCase().replace(/\.[^.]*$/, '');
  const a = name.toLowerCase();
  const sa = stem(name);

  return entries
    .filter(e => {
      const b = e.toLowerCase();
      const sb = stem(e);

      return b === a || (sa && sb === sa) || (sa.length >= 3 && (sb.includes(sa) || sa.includes(sb)) && sb.length >= 3);
    })
    .slice(0, 3);
}

/**
 * Where a bare file name exists one level below `dir`: the paths found, at most 3, and how many more.
 *
 * ```js
 * inSubdirs('README.md', '/w')   // { found: ['a/README.md', 'b/README.md'], more: 140 }
 * ```
 *
 *   string  name  a file name without a slash
 *   string  dir   the directory whose subdirectories are looked into (300 at most)
 */
export function inSubdirs(name, dir) {
  const found = [];
  let more = 0;
  for(const d of (readdir(dir || '.')[0] ?? []).filter(n => n[0] !== '.').sort().slice(0, 300)) {
    const rel = `${d}/${name}`;
    if(fileMode(dir && dir !== '.' ? `${dir}/${rel}` : rel) !== S_IFREG) continue;
    if(found.length < 3) found.push(rel);
    else more++;
  }
  return { found, more };
}

/** whether the text is a pasted chat transcript: two lines of its first 60 start with a prompt mark (`❯`, `▐▛`) */
export const looksLikeTranscript = text => String(text).split('\n', 60).filter(l => /^\s*(❯|▐▛)/.test(l)).length >= 2;

/** Lines `start`..`end` (1-based, inclusive; both optional) of a file. */
export function readFile(path, root, start, end, readBytes = MAX_READ_BYTES, ctx = {}) {
  // Normalize absolute paths: if they fall within root, convert to relative
  const normalizedPath = toRelativePath(path, root);
  /* a relative path is the project's, not the process's: under a root other than the working directory (--root, /cd) it is joined to it */
  const rel = normalizedPath.startsWith('/') ? normalizedPath : stripRootPrefix(normalizedPath.replace(/^\.\//, ''), root);
  const full = normalizedPath.startsWith('/') || root === '.' ? normalizedPath || '.' : rel === '' || rel === '.' ? root : `${root.replace(/\/$/, '')}/${rel}`;

  const mode = fileMode(full);
  if(mode === 0) {
    warn(`warning: file not found: ${full} - check the path with list_directory`);
    const slash = full.lastIndexOf('/');
    const near = nearEntries(full.slice(slash + 1), readdir(slash < 0 ? '.' : full.slice(0, slash) || '/')[0] ?? []);
    const below = rel && !rel.includes('/') ? inSubdirs(rel, full.slice(0, slash < 0 ? 0 : slash)) : { found: [], more: 0 };
    const sub = below.found.length ? `exists in subdirectories: ${below.found.join(', ')}${below.more ? ` (+${below.more} more)` : ''}; ` : '';
    /* a few same-basename files elsewhere in the project: up to 5, as "did you mean" */
    const baseName = full.split('/').pop();
    const hits = listFiles('', root).filter(f => f.endsWith(baseName) || f.endsWith('/' + baseName)).slice(0, 5);
    const same = hits.length && !sub ? ` did you mean: ${hits.join(', ')}?` : '';
    return `(not found: ${full} - ${sub}${same}${near.length && !hits.length ? `did you mean ${near.map(n => (slash < 0 ? n : `${full.slice(0, slash + 1)}${n}`)).join(', ')}? ` : ''}check the path with list_directory, or use an absolute path or ~/...)`;
  }
  if(mode !== S_IFREG) {
    warn(`warning: not a regular file: ${full} (${mode === S_IFDIR ? 'directory' : 'special file'})`);
    return `(${full} is not a regular file${mode === S_IFDIR ? ' but a directory - use list_directory' : ''})`;
  }

  /* a whole read of a big file is refused with the reason; start/end still reads a slice of it */
  const size = stat(full)[0]?.size ?? 0;
  /* size guard: see doc/12_TRIAGE.md (results over 4 KB are the top spillage; 0 refusals seen in the cache, the guard stays) */
  if(size > readBytes && !start && !end)
    return `Error: File ${full} is too large (${(size / 1048576).toFixed(1)} MB). The read_file limit is ${readBytes / 1024}KB. You MUST use run_command (e.g., grep, head, sed) to process this file in chunks, or read_file with start/end line numbers.`;

  let content = loadFile(full);
  if(content == null) return `(cannot read ${full}: permission denied or unreadable)`;

  const lines = content.split('\n');
  if(lines.length > 1 && lines[lines.length - 1] === '') lines.pop(); /* the final newline ends a line, it does not start one */
  const a = Math.max(1, +start || 1);
  const b = start || end ? Math.min(lines.length, +end || lines.length) : lines.length;
  /* a slice past the end (or backwards) has no lines: say how long the file is instead of failing on the empty range */
  if(a > lines.length) return `(${path} has only ${lines.length} line${lines.length === 1 ? '' : 's'}; start ${a} is past the end - read a slice inside 1-${lines.length})`;
  if(b < a) return `(${path}: the slice ${a}-${b} is empty, end must not be before start; the file has ${lines.length} lines)`;
  const stamp = `${size}:${stat(full)[0]?.mtime}`;
  const seen = (readRanges.get(full) ?? []).filter(r => r.stamp === stamp);
  const live = ctx.scope ? seen.filter(r => liveRead(ctx.scope, r.text) >= 0) : [];
  const note = seen.some(r => a <= r.b && r.a <= b) ? OVERLAP_NOTE : '';

  /* the whole range is in the conversation already (ranges that touch join): say so, do not send it again */
  if(covered(live, a, b)) {
    const at = liveRead(ctx.scope, (live.find(r => r.a <= a && b <= r.b) ?? live[live.length - 1]).text);
    // Include unread range hint when there are more lines in the file
    const unreadHint = b < lines.length ? ` Unread lines: ${b + 1}-${lines.length}.` : '';
    return `(lines ${a}-${b} of ${lines.length} of ${path}: unchanged, and already in this conversation in the result of your earlier read_file (message ${at}) - use that text, do not read it again)${unreadHint}`;
  }

  seen.push({ a, b, stamp, text: lines.slice(a - 1, b).join('\n') });
  readRanges.set(full, seen);

  const softBytes = ctx.softReadBytes ?? SOFT_READ_BYTES;
  const softLines = ctx.softReadLines ?? SOFT_READ_LINES;

  /* a pasted chat transcript is read from its tail, the head is the oldest and least useful part */
  if(!start && !end && content.length > softBytes && lines.length > TRANSCRIPT_TAIL && looksLikeTranscript(content)) {
    const from = lines.length - TRANSCRIPT_TAIL + 1;
    seen[seen.length - 1] = { a: from, b: lines.length, stamp, text: lines.slice(from - 1).join('\n') };
    return `${note}(transcript, ${lines.length} lines: the last ${TRANSCRIPT_TAIL} are shown, read_file with start/end for earlier parts)\n${lines.slice(from - 1).join('\n')}`;
  }

  if(start || end) return `${note}(lines ${a}-${b} of ${lines.length})\n${lines.slice(a - 1, b).join('\n')}`;

  if(!ctx.whole && content.length > softBytes && lines.length > softLines) {
    seen[seen.length - 1] = { a: 1, b: softLines, stamp, text: lines.slice(0, softLines).join('\n') };
    return `${note}(lines 1-${softLines} of ${lines.length}; ${lines.length - softLines} more: read_file with start=${softLines + 1} and end for the next part, or grep for what you need)\n${lines.slice(0, SOFT_READ_LINES).join('\n')}`;
  }

  return note + (content.length > readBytes ? content.slice(0, readBytes) + `\n... (truncated at ${readBytes} bytes of ${content.length} - read the rest with start/end line numbers)` : content);
}

/* a changed file is new text again: its earlier reads no longer count */
export const forgetReads = full => readRanges.delete(full);
