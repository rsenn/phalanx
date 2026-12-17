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
