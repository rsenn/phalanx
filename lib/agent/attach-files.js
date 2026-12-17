/**
 * attach-files: the files a prompt names, put whole into its first request, so a route with few requests left
 * (20 per day) spends none on read rounds.
 *
 * ```js
 * const { block, files } = namedFiles('fix the parser in lib/parse.js and its test tests/parse.js', root);
 * // block: "\n\n[attached by the harness: ...]\n=== lib/parse.js ===\n..." , files: [{ path, bytes }]
 * ```
 *
 *   string  text   the prompt
 *   string  root   project root, a path outside it is ignored
 *   object  caps   { fileBytes, totalBytes, files } instead of the defaults (limits.js: attachFileBytes, attachTotalBytes, attachFiles)
 *
 *   returns  { block, files, skipped }; block is '' when nothing is named
 */
import { loadFile } from 'std';
import { fileMode } from '../match.js';
import { limitOf } from './limits.js';

export const MAX_FILE_BYTES = limitOf('attachFileBytes');
export const MAX_TOTAL_BYTES = limitOf('attachTotalBytes');
export const MAX_ATTACHED = limitOf('attachFiles');

const S_IFREG = 0o100000;
const SKIP = /(^|\/)(node_modules|\.git|build[^/]*|dist|out)\/|\.min\.(js|css)$|(^|\/)(package-lock\.json|yarn\.lock)$|\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|so|a|o|wasm|bin)$/i;
const WORD = /(?:^|[\s"'`(\[])@?((?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]{1,6})(?=$|[\s"'`)\]:,;?!])/g;

export function namedFiles(text, root = '.', { fileBytes = MAX_FILE_BYTES, totalBytes = MAX_TOTAL_BYTES, files: maxFiles = MAX_ATTACHED } = {}) {
  const files = [];
  const skipped = [];
  const seen = new Set();
  let total = 0;

  for(const m of String(text).matchAll(WORD)) {
    // m[1] is the path without leading @ (captured by WORD without @)
    const rel = m[1].replace(/^\.\//, '');
    if(seen.has(rel) || rel.split('/').includes('..') || SKIP.test(rel)) continue;
    seen.add(rel);

    const full = root === '.' ? rel : `${root.replace(/\/$/, '')}/${rel}`;
    if((fileMode(full) & 0o170000) !== S_IFREG) continue;

    const body = loadFile(full);
    if(body == null || body.includes('\0')) continue;
    if(body.length > fileBytes || total + body.length > totalBytes || files.length >= maxFiles) {
      skipped.push(rel);
      continue;
    }

    total += body.length;
    files.push({ path: rel, bytes: body.length, body });
  }

  if(!files.length) return { block: '', files: [], skipped };

  const block = `\n\n[attached by the harness, whole, so read_file is not needed for them: ${files.map(f => f.path).join(', ')}]\n${files.map(f => `=== ${f.path} ===\n${f.body}${f.body.endsWith('\n') ? '' : '\n'}`).join('')}`;
  return { block, files: files.map(({ path, bytes }) => ({ path, bytes })), skipped };
}

export const MAX_SLICE_LINES = 150;
export const MAX_SLICES = 6;
const SLICE = /((?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]{1,6})(?::|,?\s+\(?(?:lines?|L)\s*)(\d+)(?:\s*[-–]\s*(\d+))?/g;

/**
 * namedSlices: the line ranges a prompt names, numbered, for its first
 * request, so no read round is spent on them.
 *
 * ```js
 * namedSlices('fix src/a.c:200-280', root).block
 * // "[attached ...]\n=== src/a.c lines 200-280 ===\n200: ..."
 * ```
 *
 *   string  text     the prompt: `a.c:200-280`, `a.c lines 200-280`
 *   string  root     project root, a path outside it is ignored
 *   Array   exclude  paths already attached whole
 *
 *   returns  { block, slices: [{ path, start, end }] }; '' when none
 *
 * A single line (`a.c:324`) gets 10 lines before and 30 after.
 */
export function namedSlices(text, root = '.', exclude = []) {
  const slices = [];
  const parts = [];
  const seen = new Set(exclude);

  for(const m of String(text).matchAll(SLICE)) {
    const rel = m[1].replace(/^\.\//, '');
    if(rel.split('/').includes('..') || SKIP.test(rel) || seen.has(rel)) continue;

    let start = +m[2];
    let end = m[3] ? +m[3] : start + 30;
    if(!m[3]) start = Math.max(1, start - 10);
    if(end < start) continue;

    const key = `${rel}:${start}-${end}`;
    if(seen.has(key) || slices.length >= MAX_SLICES) continue;
    seen.add(key);

    const full = root === '.' ? rel : `${root.replace(/\/$/, '')}/${rel}`;
    if((fileMode(full) & 0o170000) !== S_IFREG) continue;

    const body = loadFile(full);
    if(body == null || body.includes('\0')) continue;

    const lines = body.split('\n');
    if(lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    end = Math.min(end, lines.length, start + MAX_SLICE_LINES - 1);
    if(start > end) continue;

    slices.push({ path: rel, start, end });
    parts.push(`=== ${rel} lines ${start}-${end} ===\n${lines.slice(start - 1, end).map((l, i) => `${start + i}: ${l}`).join('\n')}\n`);
  }

  if(!slices.length) return { block: '', slices };

  return { block: `\n\n[attached by the harness, the line ranges the task names, so read_file is not needed for them: ${slices.map(s => `${s.path}:${s.start}-${s.end}`).join(', ')}]\n${parts.join('')}`, slices };
}
