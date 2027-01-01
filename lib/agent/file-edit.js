/* file-edit.js: the write side of the file tools - which paths may be
 * written, edits, and the journal /undo restores from. */

import { rmSync } from 'fs';
import { stripRootPrefix, toRelativePath } from '../paths.js';
import { runtime } from '../session/runtime.js';
import { isInScratch } from '../session/scratchpad.js';
import { readdir, S_IFREG } from 'quickjs:os';
import { loadFile, open as fopen } from 'std';
import { fileMode } from '../match.js';
import { nearLines } from './edit-recovery.js';
import { warn } from './tool-requests.js';
import { forgetReads } from './tool-read.js';
import { planDeclaration } from './replace-declaration.js';

/* original content (null = no such file) of every file written since the
 * last resetJournal(), first write wins: what /undo restores */
export const journal = new Map();

/* number of file writes so far - a loop that wants to know whether *it* changed anything compares before/after */
export let writeCount = 0;

/* rmSync throws on a missing file, os.remove did not */
export const remove = path => rmSync(path, { force: true });

/** Path a tool may write: inside `root` or the session scratchpad, no "..". Returns the full path or null. */
export function writablePath(path, root) {
  if(typeof path !== 'string' || !path) {
    warn('warning: path argument is missing or not a string');
    return null;
  }
  // Check for .. segments that would escape root
  if(path.split('/').includes('..')) {
    return null;
  }
  /* before the unmangling below: the scratchpad's own name holds the encoded root */
  if(isScratch(path)) return path;
  // Handle absolute paths: if they fall within root, normalize to relative
  if(path.startsWith('/')) {
    const normalized = toRelativePath(path, root);
    if(normalized.startsWith('./') || normalized === './') {
      // Normalized to relative path inside root
      return root === '.' ? normalized.slice(2) : normalized;
    }
    // Defensive unmangling: recover hallucinated scratchdir encodings
    // e.g., /tmp/phalanx-1000/-home-roman-Sources-phalanx/... -> /home/roman/Sources/phalanx/...
    const rootNoSlash = root.replace(/^\//, '');
    const mangledRoot = '-' + rootNoSlash.replace(/\//g, '-');
    if(path.includes(mangledRoot)) {
      warn(`warning: path uses hallucinated scratchdir encoding (${mangledRoot}); recovering to relative path. ALWAYS use relative paths like "lib/foo.js"`);
      const afterMangled = path.split(mangledRoot)[1] || '';
      return root === '.' ? afterMangled.replace(/^\//, '') : `${root}${afterMangled}`;
    }
    return null;
  }
  // Relative paths (starting with ./ or just relative)
  path = stripRootPrefix(path, root);
  return root === '.' ? path : `${root}/${path}`;
}

/* the refusal names the path to use instead: a model told only "not this one" tried the shell */
export const scratchHint = path => (runtime.scratchPadDir ? `; a throwaway file goes to ${runtime.scratchPadDir}/${path.split('/').pop()}` : '');

export const pathError = path =>
  path ? `error: ${path}: path must be relative to the project root and must not contain ".."${scratchHint(path)}` : 'error: the path argument is missing - give the file to change, e.g. path: "lib/path.h"';

export const isScratch = path => !!runtime.scratchPadDir && path.startsWith('/') && isInScratch(path, runtime.scratchPadDir);

export const resetJournal = () => journal.clear();

export const journalPaths = () => [...journal.keys()];

export function undoJournal() {
  const paths = journalPaths();

  for(const [full, original] of journal) {
    if(original === null) remove(full);
    else writeFile(full, original, false);
  }

  journal.clear();
  return paths;
}

export function writeFile(full, content, record = true) {
  /* a scratch file is no change of the project: not counted, not undone */
  if(isScratch(full)) record = false;
  else writeCount++;
  if(record && !journal.has(full)) journal.set(full, fileMode(full) === S_IFREG ? loadFile(full) : null);

  const f = fopen(full, 'w');
  if(!f) return false;
  f.puts(content);
  f.close();
  return true;
}

export const shellQuote = s => `'${String(s).replaceAll("'", "'\\''")}'`;

/**
 * The lines around a change in the new text of a file, numbered: what the model would read back to check its edit,
 * so it does not need a round for it.
 *
 *   snippet('a\nb\nc\nd\ne', 4, 1, 1)   // 'now (lines 2-4 of 5):\n   2  b\n   3  c\n   4  d'
 *
 *   string  content  the file after the change
 *   number  first    1-based line where the changed text starts
 *   number  count    how many lines the new text has
 *   number  ctx      lines kept before and after (3)
 */
export function snippet(content, first, count, ctx = 3) {
  const lines = content.split('\n');
  if(lines[lines.length - 1] === '') lines.pop();

  const a = Math.max(1, first - ctx);
  const b = Math.min(lines.length, first + Math.max(1, count) - 1 + ctx);
  const row = i => `${String(i).padStart(4)}  ${lines[i - 1].length > 160 ? `${lines[i - 1].slice(0, 159)}…` : lines[i - 1]}`;
  const rows = [];

  /* a long new text shows its first lines and its end, not all of it */
  for(let i = a; i <= b; i++) {
    if(b - a > 15 && i === a + 10) {
      rows.push(`      … ${b - a - 13} more lines`);
      i = b - 3;
    }
    rows.push(row(i));
  }

  return `now (lines ${a}-${b} of ${lines.length}):\n${rows.join('\n')}`;
}

/** "12: text" rows for the first 4 places `anchor` occurs in `content`, for an ambiguous-anchor error. */
export function anchorLines(content, anchor) {
  const lines = content.split('\n');
  const rows = [];

  for(let p = content.indexOf(anchor); p !== -1 && rows.length < 4; p = content.indexOf(anchor, p + 1)) {
    const n = content.slice(0, p).split('\n').length;
    rows.push(`${n}: ${lines[n - 1]}`);
  }

  return `\nIt occurs at:\n${rows.join('\n')}`;
}

/** Inserts `text` as new line(s) directly above the (unique) line containing `anchor`. */
export function insertAbove({ path, anchor, text }, root) {
  const full = writablePath(path, root);
  if(!full) return pathError(path);
  if(typeof anchor !== 'string' || !anchor || typeof text !== 'string') return 'error: anchor (text of the line to insert above) and text are required';
  if(fileMode(full) !== S_IFREG) {
    warn(`warning: file not found or not regular: ${path}`);
    return `error: ${path} not found`;
  }

  const content = loadFile(full);
  let at = content.indexOf(anchor);

  /* Models anchor on the function's *definition* line copied from the .c file
     ("size_t path_rel(char* out, ...) {") when asked to document its
     declaration in the .h. If the exact text is not there but exactly one
     line has "<name>(" for the name the anchor is about, that is the line. */
  if(at === -1) {
    const name = anchor.match(/([A-Za-z_]\w*)\s*\(/)?.[1];
    const re = name && new RegExp(`^[^#\\s/*].*\\b${name}\\s*\\(`, 'gm');
    const hits = re ? [...content.matchAll(re)] : [];
    if(hits.length === 1) at = hits[0].index;
  }

  if(at === -1) return `error: anchor not found in ${path} - it must match a line of that file exactly.${nearLines(content, anchor)}`;
  if(content.indexOf(anchor, at + 1) !== -1 && content.indexOf(anchor) === at) return `error: anchor occurs more than once in ${path} - use more of the line (or several lines joined with \n) so it matches once.${anchorLines(content, anchor)}`;

  const lineStart = content.lastIndexOf('\n', at - 1) + 1;
  const insert = text.endsWith('\n') ? text : text + '\n';

  const after = content.slice(0, lineStart) + insert + content.slice(lineStart);
  if(!writeFile(full, after)) return `error: cannot write ${path}`;
  forgetReads(full);

  const added = insert.split('\n').length - 1;
  return `inserted ${added} line(s) into ${path} above the line containing the anchor\n${snippet(after, content.slice(0, lineStart).split('\n').length, added)}`;
}

/** the name without extension, lowercase, without separators and the tails that mark a copy: "Foo_new2.js" -> "foo" */
export const stemOf = name => name.replace(/\.[^.]*$/, '').toLowerCase().replace(/[-_.\s]*(new|old|copy|bak|backup|fixed|final|tmp|v\d+|\d+)$/g, '').replace(/[-_.\s]+/g, '');

/**
 * Other files of the same directory that look like the same file under another name (a_new.js beside a.js).
 * Gives the model a warning, not a refusal: two names with one stem are sometimes right (a.c, a.h).
 */
export function nearDuplicates(full) {
  const slash = full.lastIndexOf('/');
  const dir = slash < 0 ? '.' : full.slice(0, slash) || '/';
  const name = full.slice(slash + 1);
  const stem = stemOf(name);
  const ext = name.slice(name.lastIndexOf('.'));
  const [names] = readdir(dir);

  return stem ? (names ?? []).filter(n => n !== name && n[0] !== '.' && n.endsWith(ext) && stemOf(n) === stem) : [];
}

/* the edit worked out without writing it: an error string, or
   { full, content, after } */
export function planEdit(args, root) {
  if(Array.isArray(args.edits) && args.edits.length) return planEditMany(args, root);

  const { path, old_string: oldStr, new_string: newStr } = args;
  const full = writablePath(path, root);
  if(!full) return pathError(path);
  if(typeof oldStr !== 'string' || !oldStr) return 'error: old_string is required (the exact existing text to replace)';
  if(typeof newStr !== 'string') return 'error: new_string is required (to delete old_string, pass new_string: "")';
  if(oldStr === newStr) return 'error: old_string and new_string are identical, nothing would change. Make the edit you meant, or stop if the file is already right.';
  if(fileMode(full) !== S_IFREG) {
    warn(`warning: file not found or not regular: ${path} - use write_file to create a new file`);
    return `error: ${path} not found - use write_file to create a new file`;
  }

  const content = loadFile(full);
  const first = content.indexOf(oldStr);

  if(first === -1) return `error: old_string not found in ${path} - it must match the file exactly (whitespace included).${nearLines(content, oldStr)}`;

  if(content.indexOf(oldStr, first + 1) !== -1) return `error: old_string occurs more than once in ${path} - include more surrounding lines so it is unique`;

  const after = content.slice(0, first) + newStr + content.slice(first + oldStr.length);

  return { full, content, after };
}

/* why an edit_file or replace_declaration call can only fail, else null; asked before an approval
   prompt, so the user is never asked about such a call */
export function writeProblem(name, args, root) {
  const planOf = name === 'edit_file' ? planEdit : name === 'replace_declaration' ? planDeclaration : null;
  if(!planOf || !args || args.__unparsed !== undefined) return null;

  const path = typeof args.path === 'string' ? toRelativePath(args.path, root) : args.path;
  const plan = planOf({ ...args, path }, root);
  return typeof plan === 'string' ? plan : null;
}

/** Exact-text replacement of `oldStr` by `newStr` in one file; the match must be unique. */
export function editFile(args, root) {
  const plan = planEdit(args, root);
  if(typeof plan === 'string') return plan;
  if(Array.isArray(args.edits) && args.edits.length) return writeEditMany(args, plan);

  const { path, old_string: oldStr, new_string: newStr } = args;
  const { full, content, after } = plan;
  if(!writeFile(full, after)) return `error: cannot write ${path}`;
  forgetReads(full);

  const count = s => s.split('\n').length;

  /* Lines of old_string that no longer exist in new_string: a small model
     "inserting" by replacing a span routinely drops neighbouring lines (a
     declaration, a closing brace) without noticing. Say so in the result. */
  const oldLines = oldStr.split('\n');
  const newLines = newStr.split('\n');
  const kept = new Set(newLines.map(l => l.trim()));
  const dropped = oldLines.filter(l => l.trim() && !kept.has(l.trim()));
  const lost = oldLines.length - newLines.length;
  const fewer = lost > 2 && oldLines.length < 15 ? `\nWARNING: You removed ${lost} lines. If this was not intended, run read_file to verify the current state.` : '';
  const warning = (newLines.length < oldLines.length && dropped.length) ? `\nWARNING: this edit REMOVED ${dropped.length} line(s):\n${dropped.slice(0, 6).join('\n')}\nIf that was not intended, put them back now (insert_above).` : fewer;

  return `edited ${path}: ${count(oldStr)} line(s) replaced by ${count(newStr)}${warning}\n${snippet(after, content.slice(0, content.indexOf(oldStr)).split('\n').length, count(newStr.replace(/\n$/, '')))}`;
}

/**
 * several edits of one file in one call (`edits: [{ old_string, new_string }, ...]`): applied in order to the text as
 * the earlier ones left it, each old_string must occur exactly once; all or none is written
 */
export function planEditMany({ path, edits }, root) {
  const full = writablePath(path, root);
  if(!full) return pathError(path);
  if(fileMode(full) !== S_IFREG) return `error: ${path} not found - use write_file to create a new file`;

  const before = loadFile(full);
  let text = before;

  for(const [i, e] of edits.entries()) {
    const n = `edit ${i + 1} of ${edits.length}`;
    if(typeof e?.old_string !== 'string' || !e.old_string || typeof e.new_string !== 'string') return `error: ${n}: old_string and new_string are required; nothing was changed`;
    if(e.old_string === e.new_string) return `error: ${n}: old_string and new_string are identical; nothing was changed`;

    const first = text.indexOf(e.old_string);
    if(first === -1) return `error: ${n}: old_string not found in ${path} (after the edits before it) - it must match exactly; nothing was changed.${nearLines(text, e.old_string)}`;
    if(text.indexOf(e.old_string, first + 1) !== -1) return `error: ${n}: old_string occurs more than once in ${path} - include more surrounding lines; nothing was changed`;

    text = text.slice(0, first) + e.new_string + text.slice(first + e.old_string.length);
  }

  return { full, content: before, after: text };
}

export function writeEditMany({ path, edits }, { full, content, after }) {
  if(!writeFile(full, after)) return `error: cannot write ${path}`;
  forgetReads(full);

  const count = x => x.split('\n').length;
  return `edited ${path}: ${edits.length} edits, ${count(content)} -> ${count(after)} lines`;
}
