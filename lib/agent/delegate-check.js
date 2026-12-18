/**
 * missingPaths: the automatic check of a sub-agent's notes (kinds docs,
 * summary): files it cites in backticks that do not exist.
 *
 * ```js
 * missingPaths('see `lib/a.js` and `lib/nope.js`', root);  // ['lib/nope.js']
 * ```
 *
 *   string  text  the sub-agent's answer
 *   string  root  project root the paths are relative to
 *
 *   returns  up to 8 cited paths that are not there ([] when all exist)
 */
import { stat } from 'quickjs:os';
import { loadFile } from 'std';

/* `lib/x.js`, `README.md`, `a/b/` - a path shape: no spaces, a slash or a file extension, no wildcard or call */
const CITED = /`((?:\.{0,2}\/)?[\w.-]+(?:\/[\w.-]+)*\/?)`/g;
const looksLikePath = p => (p.includes('/') || /\.[A-Za-z0-9]{1,5}$/.test(p)) && !/^\d+(\.\d+)+$/.test(p) && !/^(?:https?:|[\w.-]+\.(?:com|org|net|io)$)/.test(p);

export function missingPaths(text, root, max = 8) {
  const seen = new Set();
  const out = [];

  for(const m of String(text ?? '').matchAll(CITED)) {
    const p = m[1];
    if(seen.has(p) || !looksLikePath(p)) continue;
    seen.add(p);

    const [, err] = stat(p.startsWith('/') ? p : `${root}/${p}`);
    if(err !== 0) out.push(p);
    if(out.length >= max) break;
  }

  return out;
}

/** the line appended to a sub-agent's answer, or '' when every cited file exists */
export function checkNote(text, root) {
  const bad = missingPaths(text, root);
  return bad.length ? `\n\n(Automatic check: these files the sub-agent cites do not exist: ${bad.join(', ')}. Its notes are partly invented: verify before using them.)` : '';
}

/* a docs result that is a stub: placeholder words, or no real tables */
const PLACEHOLDER = /\b(?:TBD|TODO|etc\.|and so on|various)\b/i;
const TABLE_ROW = /^\|.+\|.+\|\s*$/;
const TABLE_RULE = /^\|[\s:|-]+\|\s*$/;

/* deterministic density check of a written document
 *
 *   string  text  the document
 *   number  min   non-whitespace characters it needs
 *
 *   returns  { sections, rows, chars, problems: string[] }
 *   `## A\n| a | b |\n|---|---|\n| 1 | 2 |` -> sections 1, rows 1
 */
export function docDensity(text, min = 1500) {
  const lines = String(text ?? '').split('\n');
  const sections = lines.filter(l => /^##\s+\S/.test(l)).length;
  const rows = lines.filter(l => TABLE_ROW.test(l) && !TABLE_RULE.test(l)).length - lines.filter(l => TABLE_RULE.test(l)).length;
  const chars = String(text ?? '').replace(/\s+/g, '').length;
  const problems = [];

  if(chars < min) problems.push(`only ${chars} non-blank characters (floor ${min})`);
  if(!sections) problems.push('no ## sections');
  if(rows < 1) problems.push('no table rows');

  const hit = String(text ?? '').match(PLACEHOLDER);
  if(hit) problems.push(`placeholder "${hit[0]}"`);
  return { sections, rows, chars, problems };
}

/** the line appended to a docs result when the file the task names is missing or a stub, or '' when it is dense enough */
export function docWriteNote(task, root) {
  const path = String(task ?? '').match(/\b((?:doc|docs)\/[\w.-]+\.md)\b/)?.[1];
  if(!path) return '';

  const text = loadFile(`${root}/${path}`);
  if(text == null) return `\n\n(Automatic check: ${path} was not written: the claim of a finished document is not true. Do it yourself or retry.)`;

  const { sections, rows, problems } = docDensity(text);
  return problems.length ? `\n\n(Automatic check: ${path} looks like a stub, ${sections} sections, ${rows} table rows: ${problems.join('; ')}. Do not accept it as it is.)` : '';
}
