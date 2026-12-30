/**
 * Native tool schemas (`TOOLS`, passed as `tools` to client.chat()/
 * chatStream() - see doc/17_ARCHITECTURE.md section 8) and their execution (`executeTool()`), for
 * the tool-calling loop in repl.js (`runToolLoop()`) - replaces the
 * earlier LIST:/READ:/RUN: plain-text-in-the-reply-body protocol with
 * real, provider-native function calling.
 */
import { outlineOf } from './outline.js';
import { limitOf } from './limits.js';
import { destructiveGit, gitRefusal } from './git-guard.js';
import { stat, readdir, S_IFREG, S_IFDIR } from 'quickjs:os';
import { rmSync } from 'fs';

/* rmSync throws on a missing file, os.remove did not */
const remove = path => rmSync(path, { force: true });
import { loadFile, open as fopen } from 'std';
import { walk, fileMode } from '../match.js';
import { backgroundScript, runCommand, shellIsShish } from '../run-command.js';
import { checkOf } from './check-state.js';
import { guardGrep } from './grep-guard.js';
import { cacheDir } from '../session/session-cache.js';
import { noteShellGaps } from '../shish-gaps.js';
import { toolThrew } from './tool-exception.js';
import { recordShell } from '../shell-record.js';
import { harnessAvailable, parseScript, runHarness, spliceScript } from './shell-ast.js';
import { expandHome, stripRootPrefix, toRelativePath } from '../paths.js';
import { isStub } from './context-trim.js';
import { aliasToolCall } from '../clients/text-tool-calls.js';
import { loadSkillResult } from './skills.js';
import { getenv } from 'std';
import { qjsProjectDirs } from '../project/reference-files.js';
import { agentLines } from '../agent-colors.js';
import { runtime } from '../session/runtime.js';
import { bareTmpWrite, isInScratch } from '../session/scratchpad.js';
import { formatWait } from './shell-events.js';

const LISTABLE_EXT = new Set(['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'c', 'h', 'cpp', 'hpp', 'html', 'css', 'md', 'cmake', 'txt', 'sh']);
const MAX_READ_BYTES = limitOf('readBytes');
const MAX_CMD_BYTES = limitOf('cmdBytes');

/**
 * `text` cut to about `max` chars from the middle: the head (a third) and the tail (two thirds) stay, since the
 * error or the result of a command is at the end. Short text comes back unchanged.
 *
 * ```js
 * clipMiddle('a'.repeat(100) + 'END', 30);   // 'aaaaaaaaaa
... (73 chars cut) ...
aaaaaaaaaaaaaaaaaaaEND'
 * ```
 */
export function clipMiddle(text, max) {
  if(text.length <= max) return text;

  const head = Math.floor(max / 3);
  const tail = max - head;
  return `${text.slice(0, head)}\n... (${text.length - max} chars cut) ...\n${text.slice(text.length - tail)}`;
}

/** what the model is told when a command was killed by the time limit */
export const TIMEOUT_HINT = '\nHINT: the command ran into the time limit and was killed. Do not run it again unchanged: narrow it (test ONE file or a dry-run, head, grep -m, a smaller batch), give it more time with timeout_seconds (at most 600), or run it with background: true and read the log it names.';
const MAX_GREP_LINES = 60;
const MAX_GREP_BYTES = 4096;
const MAX_LIST_ENTRIES = 300;

function isListable(name) {
  const base = name.slice(name.lastIndexOf('/') + 1);
  if(/^readme/i.test(base)) return true;

  const ext = base.slice(base.lastIndexOf('.') + 1).toLowerCase();
  return LISTABLE_EXT.has(ext);
}

/**
 * A tool result cut to its first `caps[name]` lines (a sub-agent's small model drowns in a long one); other tools and short
 * results unchanged.
 *
 *   capLines('list_directory', 'a\nb\nc', { list_directory: 2 })   // 'a\nb\n... (output truncated to save context. Please narrow your search.)'
 */
/* a whole-file read above this many bytes and lines returns the first SOFT_READ_LINES lines and says how to go on: the
   small models read 13-18 KB files whole and paid for them in every later request (doc/12_TRIAGE.md, 2026-12-09) */
const SOFT_READ_BYTES = limitOf('softReadBytes');
const SOFT_READ_LINES = limitOf('softReadLines');
const MAX_RANGES = limitOf('maxRanges');

/**
 * run_command output over 150 lines (and 4 KB) keeps the first 100 and the last 20 lines, with the count between.
 *
 *   clipLines(threeHundredLines)   // lines 1-100, '... (300 lines; 180 omitted ...)', lines 281-300
 */
export function clipLines(text, max = 150, head = 100, tail = 20) {
  const s = String(text ?? '');
  if(s.length <= 4096) return s;

  const lines = s.split('\n');
  if(lines.length <= max) return s;

  const gone = lines.length - head - tail;
  return `${lines.slice(0, head).join('\n')}\n... (${lines.length} lines; ${gone} omitted: narrow it with grep or head, or redirect it to a file and read_file a range)\n${lines.slice(-tail).join('\n')}`;
}

export function capLines(name, output, caps) {
  const n = caps?.[name];
  const text = String(output ?? '');
  if(!n) return output;

  const lines = text.split('\n');
  return lines.length <= n ? output : `${lines.slice(0, n).join('\n')}\n... (output truncated to save context. Please narrow your search.)`;
}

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

/** Model-given path made usable: quotes, file:// and $HOME / ${HOME} / ~ expanded, "./" prefix dropped. */
function normalizePath(p) {
  p = String(p)
    .trim()
    .replace(/^(['"`])(.*)\1$/, '$2')
    .replace(/^file:\/\//, '');
  p = p.replace(/^\$\{?HOME\}?(?=\/|$)/, getenv('HOME') ?? '$&');
  p = expandHome(p);
  while(p.startsWith('./')) p = p.slice(2);
  return p === '.' ? '' : p;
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
function resolveBase(arg, root) {
  arg = normalizePath(arg);

  /* absolute (after ~ expansion): used as is, not joined to root */
  if(arg.startsWith('/')) return { base: '.', rel: arg, prefix: '' };

  const slash = arg.indexOf('/');
  const name = slash === -1 ? arg : arg.slice(0, slash);
  const dir = qjsProjectDirs(root).get(name);

  if(dir == null) return { base: root, rel: arg, prefix: '' };

  return { base: dir, rel: slash === -1 ? '' : arg.slice(slash + 1), prefix: name };
}

/* line ranges read so far, by file: { a, b, stamp (size:mtime of the file then), text }.
   A read that lies inside ranges whose text is still in the conversation (their result message is not cut, the file is
   unchanged) is answered with a line, not the text again. */
const readRanges = new Map();
const OVERLAP_NOTE = '[Note: This range overlaps a previous read. Here is the text again to ensure your context is accurate.]\n';

/* a changed file is new text again: its earlier reads no longer count */
const forgetReads = full => readRanges.delete(full);

/* index in `scope` (the conversation) of an uncut tool result that holds `text`, -1 when none does (cut, compacted,
   reset). The text itself is the identity: tool call ids repeat (`read_file#0` every round). */
function liveRead(scope, text) {
  if(!text.trim()) return -1;

  for(let i = scope.length - 1; i >= 0; i--) {
    const m = scope[i];
    if(m.role === 'tool' && typeof m.content === 'string' && !isStub(m) && !isStub(m.content) && m.content.includes(text)) return i;
  }

  return -1;
}

/* whether the lines a..b are inside the union of the ranges */
function covered(ranges, a, b) {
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

/** whether the text is a pasted chat transcript: two lines of its first 60 start with a prompt mark (`❯`, `▐▛`) */
export const looksLikeTranscript = text => String(text).split('\n', 60).filter(l => /^\s*(❯|▐▛)/.test(l)).length >= 2;

const TRANSCRIPT_TAIL = 120;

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

/** Lines `start`..`end` (1-based, inclusive; both optional) of a file. */
function readFile(path, root, start, end, readBytes = MAX_READ_BYTES, ctx = {}) {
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

/** Path a tool may write: inside `root` or the session scratchpad, no "..". Returns the full path or null. */
function writablePath(path, root) {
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
const scratchHint = path => (runtime.scratchPadDir ? `; a throwaway file goes to ${runtime.scratchPadDir}/${path.split('/').pop()}` : '');
const pathError = path =>
  path ? `error: ${path}: path must be relative to the project root and must not contain ".."${scratchHint(path)}` : 'error: the path argument is missing - give the file to change, e.g. path: "lib/path.h"';

const isScratch = path => !!runtime.scratchPadDir && path.startsWith('/') && isInScratch(path, runtime.scratchPadDir);

/* Original content (null = file did not exist) of every file written since
   the last resetJournal(), first write wins - what /undo restores. */
const journal = new Map();

export const resetJournal = () => journal.clear();
export const journalPaths = () => [...journal.keys()];

/* number of file writes so far - a loop that wants to know whether *it* changed anything compares before/after */
export let writeCount = 0;

export function undoJournal() {
  const paths = journalPaths();

  for(const [full, original] of journal) {
    if(original === null) remove(full);
    else writeFile(full, original, false);
  }

  journal.clear();
  return paths;
}

function writeFile(full, content, record = true) {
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

const shellQuote = s => `'${String(s).replaceAll("'", "'\\''")}'`;

/** "Did you mean" lines for a text that was not found: the lines of `content` containing the longest identifier of `text`. */
function nearLines(content, text) {
  const candLines = text.split('\n').map(l => l.trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  for(const target of candLines) {
    const contentLines = content.split('\n');
    const matches = [];
    for(let i = 0; i < contentLines.length; i++) {
      if(contentLines[i].includes(target)) {
        matches.push(`${i + 1}: ${contentLines[i]}`);
      }
    }
    if(matches.length)
      return `\nLines of the file containing "${target}":\n${matches.slice(0, 4).join('\n')}\nCopy the text to match from these (this tool edits the file given as path, not the file you read the function from).`;
  }

  return '';
}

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
function anchorLines(content, anchor) {
  const lines = content.split('\n');
  const rows = [];

  for(let p = content.indexOf(anchor); p !== -1 && rows.length < 4; p = content.indexOf(anchor, p + 1)) {
    const n = content.slice(0, p).split('\n').length;
    rows.push(`${n}: ${lines[n - 1]}`);
  }

  return `\nIt occurs at:\n${rows.join('\n')}`;
}
/** Inserts `text` as new line(s) directly above the (unique) line containing `anchor`. */
function insertAbove({ path, anchor, text }, root) {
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
const stemOf = name => name.replace(/\.[^.]*$/, '').toLowerCase().replace(/[-_.\s]*(new|old|copy|bak|backup|fixed|final|tmp|v\d+|\d+)$/g, '').replace(/[-_.\s]+/g, '');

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
function planEdit(args, root) {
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

/* why an edit_file call can only fail, else null; asked before an approval
   prompt, so the user is never asked about such a call */
export function writeProblem(name, args, root) {
  if(name !== 'edit_file' || !args || args.__unparsed !== undefined) return null;

  const path = typeof args.path === 'string' ? toRelativePath(args.path, root) : args.path;
  const plan = planEdit({ ...args, path }, root);
  return typeof plan === 'string' ? plan : null;
}

/** Exact-text replacement of `oldStr` by `newStr` in one file; the match must be unique. */
function editFile(args, root) {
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
function planEditMany({ path, edits }, root) {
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

function writeEditMany({ path, edits }, { full, content, after }) {
  if(!writeFile(full, after)) return `error: cannot write ${path}`;
  forgetReads(full);

  const count = x => x.split('\n').length;
  return `edited ${path}: ${edits.length} edits, ${count(content)} -> ${count(after)} lines`;
}

const INTERACTIVE = new Set(['nc', 'netcat', 'top', 'htop', 'vim', 'nano', 'less', 'more']);
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'time', 'sudo', 'env', 'nice', 'nohup', 'exec', 'command']);

/* the interactive program a script starts as a command, or null. Only command words count: quoted text,
   heredoc bodies and arguments are skipped, and `timeout 5 nc ...` starts `timeout`, so it passes.
   interactiveCommand('echo more | less')  // 'less'
   interactiveCommand('grep -n vim a.txt') // null */
export function interactiveCommand(cmd) {
  if(typeof cmd !== 'string') return null;

  const bare = cmd
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, '')
    .replace(/'[^']*'|"(?:[^"\\]|\\[\s\S])*"/g, "''");

  for(const seg of bare.split(/[;&|\n(){}`]+/)) {
    const words = seg.trim().split(/\s+/).filter(Boolean);

    while(words.length && (/^\w+=/.test(words[0]) || SHELL_KEYWORDS.has(words[0]))) words.shift();

    const word = words[0]?.replace(/^.*\//, '');

    if(INTERACTIVE.has(word)) return word;
  }

  return null;
}

/* read_file as the bounded guard needs it (<=400 lines per call, start and end required) */
const READ_FILE_BOUNDED = {
  name: 'read_file',
  description: 'Reads a bounded slice of a file (path relative to the project root). Always pass 1-based start and end (<=400 lines per call); omitted start/end defaults to lines 1-400.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'e.g. "lib/path.h"' },
      start: { type: 'integer', description: 'first line to read (1-based, required)' },
      end: { type: 'integer', description: 'last line to read (1-based, required, max 400 lines)' },
      ranges: { type: 'array', items: { type: 'array', items: { type: 'integer' } }, description: 'several slices of the file in one call, e.g. [[10,40],[200,230]] (at most 6; instead of start/end)' },
    },
    required: ['path', 'start', 'end'],
  },
};

/** `{ name, description, parameters }` triples - see 17_ARCHITECTURE.md section 8's shared
    message/tool-use format; passed straight through to whichever wire
    shape a given client needs (OllamaClient#toTools()/OpenAIClient#toTools()/
    GeminiClient's functionDeclarations wrapping). */
/* The descriptions carry the guards the session triage asked for (2026-12-09, agnes and nemotron-3-ultra turnarounds): results over
   4 KB (19 of 30 failed nemotron turns), the same or an overlapping call again, a missing path tried again, timeouts rerun unchanged. */
export const TOOLS = [
  {
    name: 'list_directory',
    description: 'Lists the source files (and README*) under a directory, recursively, newest first, at most 300 entries. On a big tree give a subdirectory, or use grep or run_command (find -name).',
    parameters: {
      type: 'object',
      properties: { dir: { type: 'string', description: 'Directory relative to the project root, e.g. "." or "lib/path"' } },
      required: ['dir'],
    },
  },
  READ_FILE_BOUNDED,
  {
    name: 'outline',
    description: 'Lists the functions, classes, macros or headings of one file with their line numbers (e.g. "324: static int tar_step_create(...)"). Use it before read_file on a big file: it shows where to read, so you do not page through the file.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'file relative to the project root' } }, required: ['path'] },
  },
  {
    name: 'grep',
    description: 'Searches files for a regular expression (grep -rn); returns "file:line/text" matches, at most 60 lines and capped at ~4,000 bytes output. Use it first to find where something is, instead of reading whole files; give a path to narrow it. Not the command-line grep: no flags (-r, -i, --version), only the regex in pattern.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'regular expression' },
        path: { type: 'string', description: 'file or directory to search, default project root (--root)' },
        context: { type: 'integer', description: 'lines to show around each match, 0-5 (default 0): saves a read_file' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'insert_above',
    description:
      'Inserts new line(s) directly above an existing line of a file, e.g. a comment above a function declaration. Nothing existing is changed or removed. anchor must identify that line (copy it, or its beginning, from read_file) and occur exactly once in the file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'file to edit, relative to the project root' },
        anchor: { type: 'string', description: 'text of the existing line to insert above (unique in the file)' },
        text: { type: 'string', description: 'the new line(s) to insert' },
      },
      required: ['path', 'anchor', 'text'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Edits an existing file by replacing old_string with new_string. old_string must be the exact existing text (copy it from read_file) and must occur exactly once - include a neighbouring line to make it unique. To only add lines, use insert_above instead. old_string and new_string must differ. Changes are applied immediately.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'file to edit, relative to the project root' },
        old_string: { type: 'string', description: 'exact text to replace (unique in the file)' },
        new_string: { type: 'string', description: 'replacement text' },
        edits: { type: 'array', description: 'several edits of this file in one call, instead of old_string/new_string: [{old_string, new_string}, ...]; applied in order, all or none', items: { type: 'object', properties: { old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['old_string', 'new_string'] } },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'CRITICAL: creates NEW files only. If the file exists the call FAILS - change existing files with edit_file or insert_above, never by writing them again.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'file to write, relative to the project root' },
        content: { type: 'string', description: 'complete file content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'for_each',
    description:
      'Runs the same task once for each item of a list, every item in its own fresh, short conversation (with all the file tools). Use it whenever a job repeats over many things - every function in a header, every file in a directory - instead of doing them all yourself in one go: the results are much more reliable that way. Write the task once with {item} where the item goes; each run reads the files it needs itself, so the task should say where to look.',
    parameters: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'string' }, description: 'the items, e.g. function names or file paths' },
        task: { type: 'string', description: 'what to do for one item, e.g. "In lib/path.h add a 1-2 line comment above the declaration of {item}, based on what lib/path/{item}.c does"' },
      },
      required: ['items', 'task'],
    },
  },
  {
    name: 'run_command',
    description:
      'Runs a shell script in the project root (--root) and returns its combined stdout+stderr and exit code (sh syntax: pipes, &&, heredocs). Use it for git (status/diff/log), builds and tests, and to cut big files down (head, tail, sed -n, grep -n). Plain sh: no `source`, no bash-isms. Output over about 32KB is cut (head and tail kept): filter it in the command. A command is killed after 20 s: never rerun a timed-out command unchanged, narrow it or run it with background: true (returns a log file). The user approves each script before it runs. Commands ALWAYS start at the project root — do NOT prefix with "cd .." or "cd ../".',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell script to execute - one line or many (run from project root, no cd .. needed)' },
        timeout_seconds: { type: 'number', description: 'Time limit, default 120, at most 600; the whole process group is killed when it runs out. Builds and test runs may need more than the default.' },
        background: { type: 'boolean', description: 'If true, the command runs as a background shell and the call returns at once with its id and a log file. When it ends, a "[harness] background shell ..." message with its exit code and last lines arrives with your next turn; read more of the log with read_file, or block on it with wait_background. For jobs that take longer than the time limit.' },
      },
      required: ['command'],
    },
  },
  {
    name: 'wait_background',
    description: 'Waits for background shells (started with run_command background: true) to finish and returns, for each, its state, exit code, elapsed time, log path and last lines. Without ids it waits for every active background shell. At the timeout it returns what is still running instead of failing; then call it again or carry on.',
    parameters: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'shell ids such as "bg-1"; omit to wait for all active background shells' },
        timeout_seconds: { type: 'number', description: 'give up waiting after this long, default 120, at most 600' },
      },
    },
  },
  {
    name: 'shell_parse',
    description: 'Parses a shell script with shparse and returns its AST as JSON (every node has a byte range `range: [start, end]`). Nothing runs. Use it to find the exact bytes of a command or word before shell_splice.',
    parameters: {
      type: 'object',
      properties: { script: { type: 'string', description: 'Shell script to parse' } },
      required: ['script'],
    },
  },
  {
    name: 'shell_splice',
    description: 'Replaces byte ranges of a shell script and returns the new script (nothing runs). Offsets are UTF-8 byte offsets as in shell_parse; ranges must not overlap.',
    parameters: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'The original script' },
        edits: {
          type: 'array',
          description: 'Replacements',
          items: {
            type: 'object',
            properties: { start: { type: 'integer' }, end: { type: 'integer' }, text: { type: 'string', description: 'replaces bytes start..end (end exclusive)' } },
            required: ['start', 'end', 'text'],
          },
        },
      },
      required: ['script', 'edits'],
    },
  },
  {
    name: 'shell_execute_harness',
    description: 'Runs a shell script through shish\'s AST filter: dangerous commands are intercepted and the user is asked before anything runs. Returns the exit code and combined output, or "rejected" if the user said no.',
    parameters: {
      type: 'object',
      properties: { script: { type: 'string', description: 'Shell script to execute' } },
      required: ['script'],
    },
  },
  {
    name: 'ask_user',
    description: 'Asks the human user a question and waits for the typed answer - use when the task is ambiguous or information is missing that only the user has.',
    parameters: {
      type: 'object',
      properties: { question: { type: 'string', description: 'The question to ask the user' } },
      required: ['question'],
    },
  },
  {
    name: 'yield_control',
    description: 'Call this when you have finished a logical sub-task. It will stop the tool loop, summarize your progress, and suggest the next prompt to the user. Do not start the next task yourself.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'What you just completed.' },
        suggested_next_prompt: { type: 'string', description: 'The exact prompt the user should run next.' },
      },
      required: ['summary', 'suggested_next_prompt'],
    },
  },
  {
    name: 'restart_harness',
    description:
      'Restarts phalanx itself with the current session (messages, model, mode). Call it after changing its own files. When it runs from the source tree it first runs smoke.sh; if that fails the restart is refused, this session stays as it is and the failure output comes back so you can fix it. If the new version dies at startup anyway, the version this one started from is run instead.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'load_skill',
    description: 'Loads a skill (an instruction file for a kind of task, named in the system prompt) and returns its text; follow it for the rest of the task. Load a skill once; an unknown name lists the skills.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The skill name, e.g. "comment-style"' },
      },
      required: ['name'],
    },
  },
  {
    name: 'spawn_agent',
    description:
      'Spawns a sub-agent with an isolated conversation to handle a bounded task, on a cheaper model where one is available (documentation, build wiring, summaries, simple repetitive jobs). The sub-agent runs with read-only tools when read_only is true, and returns only its final summary to the parent conversation. Start independent jobs together: several spawn_agent calls with background: true in the same reply, since every reply costs one tool round.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The task for the sub-agent to perform' },
        kind: {
          type: 'string',
          enum: ['docs', 'build', 'summary', 'repetitive', 'other'],
          description:
            'What kind of job it is: docs (documentation), build (build-system wiring), summary (summarizing files or logs), repetitive (simple repeated edits). The harness picks the weaker model that did this kind best before',
        },
        model: {
          type: 'string',
          description:
            'Usually leave empty so the harness chooses by kind. Optional model name to use for the sub-agent, with its provider in front when it is another than yours (gemini:NAME, groq:NAME, ollama:NAME, bridge:SITE); "standby" uses the warm standby model of the gateway (when /standby is on), which spares the main model\'s quota',
        },
        stateless: { type: 'boolean', description: 'With files: the harness reads them and feeds each to the sub-agent model, which then has NO tools and only answers the task from the text (at most 60 files, notes per file). Leave it out for the normal sub-agent that explores with read_file, grep and list_directory.' },
        files: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Paths, directories or globs under the project root the sub-agent should start from (with stateless: true they are read and ingested instead).',
        },
        max_turns: { type: 'integer', description: 'Maximum tool-calling rounds for the sub-agent (default 10)' },
        read_only: { type: 'boolean', description: 'If true, restrict the sub-agent to read-only tools (default false)' },
        background: { type: 'boolean', description: 'If true, the call returns at once and the sub-agent runs while you continue; its result arrives later as a message and your answer waits for it. Use it for independent jobs on different files.' },
      },
      required: ['task'],
    },
  },
];

/**
 * Executes one tool call and returns its result as a string (the `tool`
 * message's `content` - see doc/17_ARCHITECTURE.md section 8).
 *
 * @param {string} name
 * @param {object} args
 * @param {string} root
 * @param {(cmd: string) => Promise<boolean>} [confirmRun] - asked before a
 *   `run_command` call actually executes; a declined script is reported
 *   back to the model as declined, not run. Omit to run unconditionally
 *   (used for repl.js's own startup project-scan reads, which never call
 *   `run_command` in the first place).
 * @param {(items: string[], task: string) => Promise<string>} [forEach] -
 *   runs `task` once per item in fresh sub-conversations (repl.js
 *   `runForEach()`); omit inside such a sub-conversation (no nesting).
 * @param {(question: string) => Promise<string>} [askUser] - asked for
 *   `ask_user` calls; omit where there's no user to ask (same startup-scan
 *   case as `confirmRun`).
 */
/* the agent whose tool call is running, for warn(): set around the synchronous start of runTool, where every warning of the file tools is written */
let warnAgent;

/** a warning to stderr, with the gutter of the sub-agent that caused it (none for the main agent) */
function warn(text) {
  console.warn(warnAgent ? agentLines(warnAgent, text) : text);
}

/* an optional `done` tool for models that call tools reliably; TOOLS stays as it is, a caller adds it with withDoneTool */
export const DONE_TOOL = {
  name: 'done',
  description: 'Call this once the task is finished and nothing is left to change. It ends the turn; put the result in summary.',
  parameters: { type: 'object', properties: { summary: { type: 'string', description: 'What was done, in a few lines.' } }, required: ['summary'] },
};

/** `tools` plus the done tool when `enabled` (never twice) */
export const withDoneTool = (tools, enabled = false) => (enabled && !tools.some(t => t.name === 'done') ? [...tools, DONE_TOOL] : tools);

export async function executeTool(name, args, root, confirmRun, askUser, forEach, confirmAst, limits = {}) {
  if(args?.__unparsed !== undefined) return `error: the arguments of ${name} are not valid JSON (cut off?), nothing was run; send the call again: ${args.__unparsed}`;
  /* a tool that throws (e.g. a missing argument) is reported to the model
     like any other tool error, not allowed to abort the whole turn */
  try {
    // Normalize path arguments and legacy cmd->command alias
    const normalizedArgs = { ...args };
    if(normalizedArgs.path && typeof normalizedArgs.path === 'string') {
      normalizedArgs.path = toRelativePath(normalizedArgs.path, root);
    }
    if(name === 'run_command' && normalizedArgs.cmd !== undefined && normalizedArgs.command === undefined) {
      normalizedArgs.command = normalizedArgs.cmd;
      delete normalizedArgs.cmd;
    }
    /* bounded mode (limits.bounded): a slice is at most 400 lines and a call without start/end reads the first 400 */
    if(name === 'read_file' && limits.bounded && !Array.isArray(normalizedArgs.ranges)) {
      const s = Number.isFinite(Number(normalizedArgs.start)) ? Math.max(1, Number(normalizedArgs.start)) : 1;
      const e = Number.isFinite(Number(normalizedArgs.end)) ? Number(normalizedArgs.end) : s + 399;
      normalizedArgs.start = s;
      normalizedArgs.end = Math.min(e, s + 399);
    }
    warnAgent = limits.agentId;
    const done = runTool(name, normalizedArgs ?? {}, root, confirmRun, askUser, forEach, confirmAst, limits);
    warnAgent = undefined; /* the synchronous part of runTool has run; a later tick belongs to whoever sets it next */
    return await done;
  } catch(e) {
    return toolThrew(name, e);
  }
}

const GREP_EXCLUDES = [
  '--exclude-dir=.git',
  '--exclude-dir=node_modules',
  '--exclude-dir=build*',
  '--exclude-dir=dist',
  '--exclude-dir=out',
  '--exclude-dir=.*',
  '--exclude=.*',
  '--exclude=*.min.js',
  '--exclude=*.min.css',
  '--exclude=package-lock.json',
  '--exclude=yarn.lock',
  '--exclude=pnpm-lock.yaml',
  '--exclude=*.map',
  '--exclude=*.semantic-card-*.json',
  '--exclude=ej.diff',
  '--exclude=migration-plan.sh',
  '--exclude=*.orig',
  '--exclude=*.rej'
].join(' ');

async function runTool(name, args, root, confirmRun, askUser, forEach, confirmAst, limits = {}) {
  if(name === 'load_skill') return loadSkillResult(args.name);

  if(name === 'list_directory') {
    const dir = args.dir === '.' || !args.dir ? '' : String(args.dir);
    const { base, rel, prefix } = resolveBase(dir, root);
    const files = listFiles(rel, base).map(f => {
      // Rewrite absolute paths to be relative to opts.root
      if(!f.startsWith('./') && !f.startsWith('~')) {
        const normalized = toRelativePath(f, root);
        return normalized === '' ? './' : normalized;
      }
      return f;
    });
    return files.length ? files.join('\n') : '(no matching files)';
  }

  if(name === 'outline') {
    if(typeof args.path !== 'string' || !args.path) return 'error: the path argument is missing - give the file, e.g. path: "src/main.c"';
    const { base, rel } = resolveBase(args.path, root);
    const norm = toRelativePath(rel, base).replace(/^\.\//, '');
    const full = norm.startsWith('/') || base === '.' ? norm : `${base.replace(/\/$/, '')}/${norm}`;
    const text = fileMode(full) === 0 ? null : loadFile(full);
    return text == null ? `error: cannot read ${args.path}` : outlineOf(text, args.path);
  }

  if(name === 'read_file') {
    if(typeof args.path !== 'string' || !args.path) return 'error: the path argument is missing - give the file to read, e.g. path: "lib/path.h"';
    const { base, rel } = resolveBase(args.path, root);
    /* several slices of one file in one call: [[10, 40], [200, 230]] */
    if(Array.isArray(args.ranges) && args.ranges.length) {
      const pairs = args.ranges.slice(0, limits.maxRanges ?? MAX_RANGES).map(r => (Array.isArray(r) ? r : [r?.start, r?.end]));
      return pairs.map(([x, y]) => readFile(rel, base, x, y, limits.readBytes, limits)).join('\n\n');
    }

    return readFile(rel, base, args.start, args.end, limits.readBytes, limits);
  }

  if(name === 'grep') {
    if(!args.pattern) return 'error: pattern is required';

    if(/^-{1,2}[A-Za-z0-9]/.test(String(args.pattern))) return `error: pattern "${args.pattern}" looks like a command-line flag. This grep is not the CLI: pass only the regular expression in pattern (directories are searched recursively, no -r needed) and the file or directory in path. To search for text that starts with "-", escape it: \\-\\-name.`;

    const around = Math.max(0, Math.min(5, Math.trunc(+args.context) || 0));
    const target = args.path || root;
    const full = target.startsWith('/') ? target : `${root.replace(/\/$/, '')}/${target}`;
    /* shish's builtin grep mishandles -r on a single file: on one file drop it (and search the file itself); on a directory prefer the real grep, which the builtin shadows */
    const isFile = fileMode(full) === S_IFREG;
    const flags = isFile ? '-nE' : '-rnE';
    const cmd = isFile
      ? `grep ${flags}${around ? ` -C ${around}` : ''} -- ${shellQuote(args.pattern)} ${shellQuote(target)} 2>&1 | head -n ${MAX_GREP_LINES}`
      : `GREP=/usr/bin/grep; [ -x "$GREP" ] || GREP=grep; "$GREP" ${flags}${around ? ` -C ${around}` : ''} ${GREP_EXCLUDES} -- ${shellQuote(args.pattern)} ${shellQuote(target)} 2>&1 | head -n ${MAX_GREP_LINES}`;
    const { output, status } = await runCommand(cmd, { cwd: root });
    if(status > 1 || /invalid option|usage:/i.test(output)) return `error: grep failed: ${output.trim()}`;
    noteShellGaps({ tool: 'grep', command: cmd, output, root });
    recordShell({ tool: 'grep', command: cmd, output, status, root });
    const trimmed = output.trim();
    if(!trimmed) return '(no matches)';
    if(trimmed.length <= MAX_GREP_BYTES) return trimmed;
    const head = Math.floor(MAX_GREP_BYTES / 3);
    const tail = Math.floor(MAX_GREP_BYTES / 3);
    const gone = trimmed.length - head - tail;
    return `${trimmed.slice(0, head)}\n... (output truncated to ${MAX_GREP_BYTES} bytes; ${gone} more bytes omitted: narrow your search with a more specific pattern or path)\n${trimmed.slice(-tail)}`;
  }

  if(name === 'for_each') {
    if(!forEach) return 'error: for_each is not available here';

    let items = args.items;
    if(typeof items === 'string') items = items.trim().startsWith('[') ? JSON.parse(items) : items.split(/[\n,]+/);
    items = (items ?? []).map(i => String(i).trim()).filter(Boolean);

    if(!items.length || typeof args.task !== 'string' || !args.task) return 'error: items (non-empty list) and task are required';

    return await forEach(items, args.task);
  }

  if(name === 'edit_file') return editFile(args, root);

  if(name === 'insert_above') return insertAbove(args, root);

  if(name === 'write_file') {
    const full = writablePath(args.path, root);
    if(!full) return pathError(args.path);
    if(typeof args.content !== 'string' || !args.content) return 'error: content is required and must be the complete, non-empty file text; to change an existing file use edit_file or insert_above';
    /* existing-file guard: see doc/12_TRIAGE.md (0 occurrences in the cache; kept, it came from a delegated-task report) */
    if(fileMode(full) !== 0) return `error: File ${args.path} already exists. You MUST use edit_file or insert_above to modify existing files.`;
    if(!writeFile(full, args.content)) return `error: cannot write ${args.path} -> ${full} (root ${root}; parent does not exist)`;
    const twins = nearDuplicates(full);
    return `wrote ${args.path} (${args.content.split('\n').length} lines)${twins.length ? `\nWARNING: the same directory has ${twins.join(', ')} - a near-duplicate name. If ${args.path} replaces it, move the work into the existing file and delete the extra one (run_command rm); do not leave both.` : ''}`;
  }

  if(name === 'run_command') {
    /* a model can send `run_command({})`: say what is missing, ask nobody */
    if(typeof args.command !== 'string' || !args.command.trim()) return 'error: run_command needs "command", the shell script to run; it was empty or missing';

    if(interactiveCommand(args.command)) return 'error: Do not run interactive commands.';
    const tmp = bareTmpWrite(args.command, runtime.scratchPadDir);
    if(tmp) return `error: ${tmp}: do not write to bare /tmp, nothing was run${scratchHint(tmp)}`;
    const gitWhy = destructiveGit(args.command);
    if(gitWhy && !confirmRun) return gitRefusal(gitWhy);
    const shells = runtime.bgShells;

    if(args.background === true && shells) {
      const id = shells.start(args.command, { cwd: root, approve: confirmRun ? () => confirmRun(args.command) : undefined, confirmAst });
      await shells.approved(id); /* one question at a time: the turn waits for the answer, as for any command */
      const job = shells.get(id);
      if(job.state === 'failed' || job.state === 'killed') return `(${job.reason || job.state} - background shell ${id} not started)`;
      return `started background shell ${id}${job.state === 'pending-approval' ? ' (waits for the shell contract to be confirmed)' : ''}; full output goes to ${job.logPath}. When it ends you get a message with its exit code and last lines; wait_background blocks on it, read_file reads the log.`;
    }

    if(args.background === true) {
      if(confirmRun && !(await confirmRun(args.command))) return '(declined by user - not executed)';
      const log = `${cacheDir()}/runs/${Date.now()}.log`;
      const { output } = await runCommand(backgroundScript(args.command, log), { cwd: root });
      const [pid] = output.trim().split(' ');
      return /^\d+$/.test(pid) ? `started in the background, pid ${pid}; output goes to ${log} (read it with tail or read_file; kill ${pid} stops it)` : `error: could not start the command in the background:\n${output}`;
    }

    /* a foreground command is asked before it runs; a background one waits in pending-approval (above) */
    if(confirmRun && !(await confirmRun(args.command))) return '(declined by user - not executed)';

    const guarded = limits.bounded === false ? null : guardGrep(args.command);
    const fg = shells?.beginFg(args.command, root);
    let ran;

    try {
      /* a check piped into tail or grep must still report its own failure */
      const pipefail = !!checkOf(args.command)?.piped && shellIsShish();
      ran = await runCommand(guarded?.command ?? args.command, { cwd: root, trace: true, pipefail, onSpawn: fg?.spawned, isStopped: () => runtime.stopRequested || !!fg?.isStopped(), ...(Number(args.timeout_seconds) > 0 ? { timeoutMs: Number(args.timeout_seconds) * 1000 } : {}) });
    } finally {
      fg?.end(ran?.status ?? null, ran?.stopped);
    }

    const { output: raw, status, timedOut, trace } = ran;
    let output = guarded ? `${raw}${raw.endsWith('\n') || !raw ? '' : '\n'}${guarded.note}\n` : raw;
    if(status === 141 && checkOf(args.command)?.piped) output += '\n(exit 141: the reader closed the pipe early, e.g. head; this says nothing about the check - run it again without it)\n';
    if(/\bsh:\s*\d+:\s*Bad substitution/i.test(output))
      return `error: POSIX sh Bad substitution (plain sh does not support bash \${var//...} — use sed, tr, or awk):\n${clipMiddle(clipLines(output), limits.cmdBytes ?? MAX_CMD_BYTES)}`;
    // Hint if command starts with `cd ..` and fails (non-zero exit or "No such file")
    const cmd = args.command.trim();
    const cdDotDot = /^cd\s+\.\.(\s|$|&&)/;
    if(cdDotDot.test(cmd) && (status !== 0 || /No such file or directory/i.test(output))) {
      const hint = 'HINT: run_command already starts in the project root — do not prefix commands with "cd ..".';
      noteShellGaps({ tool: 'run_command', command: args.command, output, root });
      recordShell({ tool: 'run_command', command: args.command, output, status, timedOut, root, trace });
      return `(exit ${status}${timedOut ? ', timed out' : ''})\n${clipMiddle(clipLines(output || '(no output)'), limits.cmdBytes ?? MAX_CMD_BYTES)}${timedOut ? TIMEOUT_HINT : ''}\n\n${hint}`;
    }
    noteShellGaps({ tool: 'run_command', command: args.command, output, root });
    recordShell({ tool: 'run_command', command: args.command, output, status, timedOut, root, trace });
    return `(exit ${status}${timedOut ? ', timed out' : ''})\n${clipMiddle(clipLines(output || '(no output)'), limits.cmdBytes ?? MAX_CMD_BYTES)}${timedOut ? TIMEOUT_HINT : ''}`;
  }

  if(name === 'wait_background') {
    const shells = runtime.bgShells;
    if(!shells) return 'error: background shells are not available here';

    const secs = Math.min(600, Math.max(1, Number(args.timeout_seconds) || 120));
    const ids = Array.isArray(args.ids) ? args.ids.map(String) : typeof args.ids === 'string' && args.ids ? args.ids.split(/[\s,]+/) : [];
    if(!ids.length && !shells.active('bg').length) return 'no background shell is running';

    return formatWait(await shells.wait(ids, { timeoutMs: secs * 1000, isStopped: () => runtime.stopRequested }));
  }

  if(name === 'shell_parse') return await parseScript(args.script);

  if(name === 'shell_splice') return spliceScript(args.script, args.edits);

  if(name === 'shell_execute_harness') {
    if(typeof args.script !== 'string' || !args.script) return 'error: script is required';
    if(!harnessAvailable()) return 'error: this shish has no --ast-harness mode; use run_command';
    const gitWhy = destructiveGit(args.script);
    if(gitWhy && !confirmAst) return gitRefusal(gitWhy);

    const { output, status, rejected } = await runHarness(args.script, { cwd: root, confirm: confirmAst, group: true, isStopped: () => runtime.stopRequested });
    return rejected ? 'error: rejected by the user - the script was not run' : `(exit ${status})\n${output || '(no output)'}`;
  }

  if(name === 'ask_user') {
    if(!askUser) return '(no user prompt mechanism available)';
    return await askUser(args.question);
  }

  /* a foreign tool name (glob, ls, cat, bash, ...) the model used out of habit */
  const alias = aliasToolCall(
    name,
    args,
    TOOLS.map(t => t.name),
  );
  if(alias.name !== name) return runTool(alias.name, alias.args, root, confirmRun, askUser, forEach, confirmAst, limits);

  return `unknown tool: ${name}`;
}

/**
 * read_file for a session with /bounded off: the whole file by default, a slice only when asked, no 120-line cap.
 *
 *   unboundedTools(TOOLS)   // the same list, its read_file takes just `path` (start, end and ranges optional)
 */
export function unboundedTools(tools) {
  return tools.map(t =>
    t.name !== 'read_file'
      ? t
      : {
          name: 'read_file',
          description: 'Reads a file (path relative to the project root): the whole file by default, or a slice when you pass 1-based start and end. A file over the size limit must be read in slices.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'e.g. "lib/path.h"' },
              start: { type: 'integer', description: 'first line to read (1-based, optional)' },
              end: { type: 'integer', description: 'last line to read (1-based, optional)' },
              ranges: t.parameters.properties.ranges,
            },
            required: ['path'],
          },
        },
  );
}
