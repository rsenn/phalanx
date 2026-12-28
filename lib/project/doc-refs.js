/**
 * scanDocRefs: a deterministic scan of the project's docs for references to
 * other files - markdown links [label](target), backticked paths, and
 * INDEX.md "key: path, ..." entries - resolved relative to each doc's own
 * directory, so the explore preload can see the docs' link neighbourhood
 * without the model having to follow every link itself.
 *
 * Fenced code blocks (``` and ~~~), HTML comment blocks (<!-- ... -->, also
 * across lines) and URLs with schemes are skipped, the hits are deduped and
 * sorted, and each keeps the doc that named it first (deterministic: the
 * input order of docPaths, the in-file order of refs).
 *
 * README.md is scanned for markdown links and backticked paths, INDEX.md
 * additionally for "key: path" entries and bullet/tree entries naming a
 * file, a directory or a glob before a dash/colon separator. Passing the
 * project's path list (knownPaths) marks every ref with exists and pins
 * down 'dir' vs 'file' for the ones the list confirms.
 *
 * ```js
 * const refs = scanDocRefs(root, ['README.md', 'lib/INDEX.md'], paths);
 * // [{ path: 'lib/foo.js', kind: 'file', source: 'README.md', docs: 2, exists: true }, ...]
 * ```
 */
import { loadFile } from 'std';
import { expandHome, normalizePath, toRelativePath } from '../paths.js';
import { isGlobPattern } from '../match.js';

/* schemes and pure in-page anchors are not repo paths */
const SCHEME_RE = /^[a-z][\w+.-]*:/i;

/* [label](target), no newlines or nested parens in the target */
const MD_LINK_RE = /\[[^\]\n]*\]\(([^()\n]+)\)/g;
/* a backticked token that starts like a path, glob or URL */
const BACKTICK_RE = /`([.\/*\w][^`\n]{0,200})`/g;
/* INDEX.md: "key: path, other key: path, ..." - the value up to the comma or end of line */
const INDEX_RE = /\b[\w.\-]+:\s+(?:((?:\.\.?\/)?[.\/*\w][^,\n]*[.\/*\w]))/g;
/* INDEX.md bullet or tree entry: "- lib/foo.js - the scanner", "├── paths.js:",
   "  * lib/bar/*.c: sources" - the path is the token before the dash/colon */
const INDEX_ENTRY_RE = /^\s*(?:[-*+]|\||[+`\\]|[─└├│])*[ \t]*((?:\.\.?\/)?[.\/*\w[{\]][^\s:|`]*)(?=[ \t]*(?:[-–—:]|$))/;

/** 'file', 'dir' or 'glob' for a resolved repo path */
const kindOf = p => isGlobPattern(p) ? 'glob' : p.endsWith('/') ? 'dir' : 'file';

/** strip the trailing punctuation a ref can pick up from prose ("see lib/foo.js.") */
const cleanTarget = t => t.trim().replace(/[.,;:!?)\]]+$/, '').split('?')[0].split('#')[0];

/** base + p with "." and ".." segments folded, still relative */
const joinRel = (base, p) => {
  const parts = base ? base.split('/') : [];
  for(const seg of p.split('/')) {
    if(!seg || seg === '.') continue;
    if(seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
};

/** a backticked word is a path only when it names a directory, a file or a glob:
    "the `foo` flag", `config set KEY VALUE` or `127.0.0.1` are not */
const backtickedLooksLikePath = t =>
  !/\s/.test(t) && !/^\d+(\.\d+)*$/.test(t) &&
  (t.includes('/') || /[*?\[\]{}]/.test(t) || /\/$/.test(t) || /\.[A-Za-z0-9]{1,6}$/.test(t));

/** one line with its HTML comments cut out, "<!-- a --><b><!-- c -->" -> " b ",
    an unterminated "<!-- a" -> "" (the rest of the block is a comment) */
const stripHtmlComment = line =>
  line.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');

/**
 * @param {string} root  the project root, relative, as listFiles()/exploreProject() use it ("." or "lib/sub")
 * @param {string[]} docPaths  the docs to scan, relative to root, in input order
 * @param {string[]} [knownPaths]  all files/dirs under root ("lib/foo.js", "lib/foo/"); when given, each ref gets an exists flag and confirmed kinds
 * @returns {{path: string, kind: 'file'|'dir'|'glob', source: string, docs: number, exists?: boolean}[]}  one per path, sorted; docs: how many name it
 */
export function scanDocRefs(root, docPaths, knownPaths) {
  /* absolute targets resolve under root only when root itself is absolute:
     a relative root ("." or "lib/sub") has no outside to compare against */
  const absRoot = root.startsWith('/') ? normalizePath(root) : null;
  /* the tree as two Sets: known files, and known dirs (every entry plus the
     ancestors of every entry), both normalized (no leading "./") */
  const known = knownPaths ? new Set() : null;
  const knownDirs = known ? new Set() : null;
  if(known) for(const p of knownPaths) {
    const e = String(p ?? '').replace(/^\.\//, '');
    if(!e || e.startsWith('../')) continue;
    if(e.endsWith('/')) knownDirs.add(e);
    else known.add(e);
    for(let i = e.indexOf('/'); i >= 0; i = e.indexOf('/', i + 1)) knownDirs.add(e.slice(0, i + 1));
  }
  const underRoot = abs => {
    if(!absRoot) return null;
    const rel = toRelativePath(abs, absRoot);
    return rel.startsWith('./') ? rel.slice(2) : null;
  };

  /* one extracted target: skip schemes and anchors, resolve against the doc's
     directory, keep only what resolves inside the repo, classify it */
  const take = (raw, docDir, out, seen, source, strict) => {
    const t = cleanTarget(raw);
    if(!t || t.startsWith('#') || SCHEME_RE.test(t)) return;
    let rel;
    if(t.startsWith('~')) {
      rel = underRoot(expandHome(t));
      if(!rel) return;
    } else if(t.startsWith('/')) {
      rel = underRoot(normalizePath(t));
      if(!rel) return;
    } else {
      rel = joinRel(docDir, t);
      if(rel === '..' || rel.startsWith('../')) return;
      if(strict && !backtickedLooksLikePath(rel)) return;
    }
    const known1 = seen.get(rel);
    if(known1) {
      if(!known1.named.has(source)) (known1.named.add(source), known1.entry.docs++);
      return;
    }
    let kind = kindOf(rel);
    let exists;
    if(known) {
      const bare = rel.replace(/\/+$/, '');
      const dir = bare ? `${bare}/` : '';
      /* a glob is only ever the literal entry an index documents for it */
      exists = kind === 'glob' ? known.has(rel) || knownDirs.has(rel) : known.has(bare) || knownDirs.has(dir);
      if(exists) kind = rel.endsWith('/') ? 'dir' : known.has(bare) ? 'file' : 'dir';
    }
    const entry = { path: rel, kind, source, docs: 1, ...(exists === undefined ? null : { exists }) };
    seen.set(rel, { entry, named: new Set([source]) });
    out.push(entry);
  };

  const out = [];
  const seen = new Map();

  for(const doc of docPaths ?? []) {
    const text = loadFile(root === '.' ? doc : `${root}/${doc}`);
    if(!text) continue;
    /* the doc's own directory, repo-relative: "lib/INDEX.md" -> "lib", "README.md" -> "" */
    const docDir = doc.includes('/') ? doc.slice(0, doc.lastIndexOf('/')) : '';
    const isIndex = doc.endsWith('INDEX.md');
    let inFence = false;
    for(const rawLine of text.split('\n')) {
      if(/^(```|~~~)/.test(rawLine.trim())) {
        inFence = !inFence;
        continue;
      }
      if(inFence) continue; /* refs inside a fenced block are code, not links */
      const line = stripHtmlComment(rawLine); /* refs inside a comment are not refs */
      if(!line.trim()) continue;
      for(const m of line.matchAll(MD_LINK_RE)) take(m[1], docDir, out, seen, doc, false);
      for(const m of line.matchAll(BACKTICK_RE)) take(m[1], docDir, out, seen, doc, true);
      if(isIndex) {
        for(const m of line.matchAll(INDEX_RE)) take(m[1], docDir, out, seen, doc, false);
        /* the bullet/tree entry is a path only when it names a file, a dir or a glob */
        const e = INDEX_ENTRY_RE.exec(line);
        if(e) take(e[1], docDir, out, seen, doc, true);
      }
    }
  }

  out.sort((a, b) =>
    a.path === b.path
      ? a.source < b.source ? -1 : a.source > b.source ? 1 : 0
      : a.path < b.path ? -1 : 1);
  return out;
}

/* the references worth showing a model: existing ones, named by the most docs first.
 *
 *   object[]  refs  what scanDocRefs() returned with knownPaths
 *   number    max   lines at most
 *
 *   returns  'lib/a.js (2 docs)\nlib/b.js', '' when none exists
 */
export const docRefList = (refs, max = 50) =>
  refs
    .filter(r => r.exists && r.path)
    .sort((a, b) => b.docs - a.docs || (a.path < b.path ? -1 : 1))
    .slice(0, max)
    .map(r => (r.docs > 1 ? `${r.path} (${r.docs} docs)` : r.path))
    .join('\n');
