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
 *
 *   returns  { block, files, skipped }; block is '' when nothing is named
 */
import { loadFile } from 'std';
import { fileMode } from '../match.js';

export const MAX_FILE_BYTES = 48 * 1024;
export const MAX_TOTAL_BYTES = 120 * 1024;
export const MAX_ATTACHED = 6;

const S_IFREG = 0o100000;
const SKIP = /(^|\/)(node_modules|\.git|build[^/]*|dist|out)\/|\.min\.(js|css)$|(^|\/)(package-lock\.json|yarn\.lock)$|\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|so|a|o|wasm|bin)$/i;
const WORD = /(?:^|[\s"'`(\[])@?((?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]{1,6})(?=$|[\s"'`)\]:,;?!])/g;

export function namedFiles(text, root = '.') {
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
    if(body.length > MAX_FILE_BYTES || total + body.length > MAX_TOTAL_BYTES || files.length >= MAX_ATTACHED) {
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
