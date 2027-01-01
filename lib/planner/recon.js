/* recon: a planner's read calls, answered from the project without a model.
 *
 * ```js
 * const recon = await projectRecon(root);
 * const item = await recon.call('grep', { pattern: 'watchRound' });
 * fitReply([item], 12000).text;
 * ```
 *
 *   calls  file { path, from?, to? }, grep { pattern, in? }, outline { path },
 *          imports { path }, heads { in? }, list { in? }
 *   index()  the short file list a chat is primed with
 *
 * answers go to a website, so every read passes the one gate in open(). A
 * file git ignores is read only by `file` with its exact path.
 */

import { loadFile } from 'std';
import { realpath as osRealpath, setTimeout } from 'quickjs:os';
import { outlineOf } from '../agent/outline.js';
import { listWithSubmodules } from '../project/project-brief.js';

const SECRET = /(^|\/)(\.env[^/]*|\.netrc|\.npmrc|\.pypirc|\.htpasswd|id_(rsa|dsa|ecdsa|ed25519)[^/]*|(secrets?|credentials)(\.[a-z]+)?|[^/]*\.(pem|key|p12|pfx|keystore|jks|kdbx|gpg|asc))$|(^|\/)\.(ssh|gnupg|aws)\//i;
const VALUE = /(sk-[\w-]{20,}|gh[pousr]_\w{30,}|github_pat_\w{40,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/g;
const MAX_HITS = 500;
const TESTS = /(^|\/)tests?\/|(^|\/)test-|\.test\./;

export const isSecret = path => SECRET.test(path);

/* a key inside an ordinary file is blanked */
const redact = text => text.replace(VALUE, '[redacted]');
const numbered = (lines, from) => lines.map((l, i) => `${from + i}: ${l}`).join('\n');
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function regexp(pattern, flags) {
  try {
    return new RegExp(pattern, flags);
  } catch(e) {
    return new RegExp(escape(pattern), flags);
  }
}

/* createRecon: the calls over a given file list.
 *
 *   string    root      project directory
 *   string[]  files     relative paths, ignored ones already left out
 *   string[]  submodules  directories that only a call naming them reads
 *   string[]  tracked   files the index counts; empty: all of them
 *   Function  read      (path) => text or null
 *   Function  realpath  (path) => resolved path or null
 *   Function  stopped   () => true ends a running search
 *   Function  hidden    (path) => true: never sent, listed or not
 *
 *   returns  { files, open(path), async call(name, args) }
 */
export function createRecon({ root, files, submodules = [], tracked = [], read, realpath, stopped = () => false, hidden = () => false }) {
  const base = realpath(root) ?? root,
    listed = [...new Set(files)].filter(p => !isSecret(p)).sort(),
    known = new Set(listed),
    committed = new Set(tracked);

  const barred = p => isSecret(p) || hidden(p) || /(^|\/)\.git(\/|$)/.test(p);

  /* a listed or `named`, not barred file resolving to inside, keys and all:
     nothing of it may go out without open() or redact() */
  function raw(path, named = false) {
    const rel = String(path ?? '').replace(/^\.\//, '');

    if(barred(rel) || !(named || known.has(rel))) return null;
    const real = realpath(`${root}/${rel}`);
    if(!real?.startsWith(base + '/') || barred(real.slice(base.length + 1))) return null;
    const text = read(rel);
    return text == null || text.includes('\0') ? null : text;
  }

  /* the only way to a file's text */
  function open(path, named) {
    const text = raw(path, named);
    return text == null ? null : redact(text);
  }

  /* a long search gives the terminal a turn; true: stop here. A 0 ms
     timer would run again before input is polled */
  let since = 0;
  async function breathe() {
    if(Date.now() - since < 50) return false;
    await new Promise(resolve => setTimeout(resolve, 5));
    since = Date.now();
    return stopped();
  }

  const moduleOf = p => submodules.find(s => p.startsWith(s + '/'));

  /* "." and "./" are the root, listed paths carry no "./". The root leaves
     submodules out: vendored trees are too big to search unasked */
  const under = dir => {
    const prefix = String(dir ?? '').replace(/^(\.\/)+|^\.$/g, '');

    return prefix ? listed.filter(p => p == prefix || p.startsWith(prefix.replace(/\/?$/, '/'))) : listed.filter(p => !moduleOf(p));
  };
  /* what a call on the root did not look at, a line per submodule */
  const skipped = dir =>
    under(dir).some(moduleOf) || (dir && !/^(\.\/?)+$/.test(dir))
      ? []
      : submodules.map(s => [s, listed.filter(p => p.startsWith(s + '/')).length]).filter(([, n]) => n).map(([s, n]) => `${s}/ (submodule, ${n} files: give it as "in")`);
  const one = (title, text, note) => ({ title, variants: [{ text, note }], start: 0 });

  function file({ path, from, to }) {
    const title = `file ${path}${from ? ':' + from : ''}${to ? '-' + to : ''}`,
      text = open(path, true);

    if(text == null) return one(title, '(not available)');

    const lines = text.split('\n'),
      range = (a, b) => numbered(lines.slice(a - 1, b), a),
      outline = { text: outlineOf(text, path), note: 'outline only: ask for a range' };

    if(!from) return { title, variants: [{ text: range(1, lines.length) }, outline], start: 0 };

    const a = Math.max(1, +from),
      b = Math.min(lines.length, +(to ?? from));

    return {
      title,
      variants: [{ text: range(Math.max(1, a - 40), Math.min(lines.length, b + 40)), note: '40 lines around it added' }, { text: range(a, b) }],
      start: 1,
    };
  }

  /* matching lines with `context` lines around them, per file */
  function hits(found, context) {
    return found
      .map(({ path, lines, at }) => {
        const show = new Set(at.flatMap(i => Array.from({ length: 2 * context + 1 }, (_, k) => i - context + k)));

        return `${path}\n` + [...show].filter(i => i >= 0 && i < lines.length).sort((a, b) => a - b).map(i => `${i + 1}${at.includes(i) ? ':' : '-'} ${lines[i]}`).join('\n');
      })
      .join('\n');
  }

  /* matching lines per file; past MAX_HITS only their number is kept */
  function tally() {
    const list = [];
    let total = 0;

    return {
      list,
      total: () => total,
      add(path, lines, at) {
        if(!at.length) return;
        total += at.length;
        list.push({ path, at, lines: total > MAX_HITS ? null : lines });
      },
    };
  }

  /* 'word lib/', a grep typed as in a shell, is 'word' in 'lib/'; as one
     pattern it reads the whole tree and finds nothing */
  function shellForm(pattern) {
    const [, word, path] = /^(\S+)\s+(\S+)$/.exec(pattern ?? '') ?? [];

    return path && under(path).length ? { pattern: word, in: path } : { pattern };
  }

  async function grep(args) {
    const { pattern, in: prefix } = args.in ? args : shellForm(args.pattern),
      title = `grep ${pattern}${prefix ? ' in ' + prefix : ''}`;

    if(!pattern) return one(title, '(no pattern)');

    /* one pass: the loose pattern counts until the exact one has matched */
    const strict = regexp(pattern),
      loose = regexp(pattern.replace(/\\b/g, ''), 'i'),
      exact = tally(),
      near = tally();

    for(const path of under(prefix)) {
      if(await breathe()) return one(title, '(stopped)');

      const text = raw(path),
        lines = text?.split('\n') ?? [],
        may = re => lines.some(l => re.test(l));

      if(!may(strict) && (exact.total() || !may(loose))) continue;

      /* redacted only now; a match inside a key is no match */
      const shown = redact(text).split('\n'),
        at = re => shown.flatMap((l, i) => (re.test(l) ? [i] : [])),
        own = at(strict);

      if(own.length) exact.add(path, shown, own);
      else if(!exact.total()) near.add(path, shown, at(loose));
    }

    const { list: found, total: sum } = exact.total() ? exact : near,
      total = sum();
    let retried = exact.total() ? '' : 'no exact match, searched without case and word bounds, ';

    if(!total) return one(title, ['(no match)', ...skipped(prefix)].join('\n'));
    if(skipped(prefix).length) retried += 'submodules not searched, ';

    const counts = { text: found.map(f => `${f.path}: ${f.at.length}`).join('\n'), note: `${retried}${total} matches, counts only` };

    if(total > MAX_HITS) return { title, variants: [counts], start: 0 };

    const code = found.filter(f => !TESTS.test(f.path)),
      level = (list, context, note) => ({ text: hits(list, context), note: `${retried}${total} matches${note}` }),
      variants = [level(found, 8, ', 8 context lines'), level(found, 2, ''), level(found, 0, ', no context')];

    if(code.length && code.length < found.length) variants.push(level(code, 0, ', tests left out'));
    variants.push(counts);

    return { title, variants, start: 1 };
  }

  function outline({ path }) {
    const text = open(path);

    return one(`outline ${path}`, text == null ? '(not available)' : outlineOf(text, path));
  }

  async function imports({ path }) {
    const text = open(path),
      title = `imports ${path}`;

    if(text == null) return one(title, '(not available)');

    const own = text.split('\n').filter(l => /^\s*(import\b|export .* from |#include\b|from \S+ import )/.test(l)),
      name = String(path).split('/').pop(),
      used = new RegExp(`(import|from|#include)\\b.*[/'"<]${escape(name)}['">]`, 'm'),
      users = [];

    /* only names go out, so the text needs no redaction */
    for(const p of listed) {
      if(p == path || (moduleOf(p) && moduleOf(p) != moduleOf(String(path)))) continue;
      if(await breathe()) return one(title, '(stopped)');
      if(used.test(raw(p) ?? '')) users.push(p);
    }

    return one(title, `${own.join('\n') || '(imports nothing)'}\nimported by: ${users.join(', ') || 'nothing'}`);
  }

  /* the first lines and the headings of each markdown file */
  function heads({ in: prefix }) {
    const docs = under(prefix).filter(p => p.endsWith('.md')),
      render = keep => docs.map(p => `${p}\n${keep((open(p) ?? '').split('\n')).join('\n')}`).join('\n');

    return {
      title: `heads ${prefix ?? ''}`.trim(),
      variants: [
        { text: render(l => [...l.slice(0, 5), ...l.slice(5).filter(s => /^#{1,3} /.test(s))]) },
        { text: render(l => l.filter(s => /^#{1,2} /.test(s))), note: 'headings only' },
        { text: docs.join('\n'), note: 'names only' },
      ],
      start: 0,
    };
  }

  function list({ in: prefix }) {
    const paths = under(prefix),
      dirs = new Map();

    for(const p of paths) {
      const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : './';
      dirs.set(dir, (dirs.get(dir) ?? 0) + 1);
    }

    const rest = skipped(prefix);

    /* files per entry directly under `in`, for a tree too big for the rest */
    const depth = String(prefix ?? '').split('/').filter(s => s && s != '.').length,
      tops = new Map();

    for(const p of paths) {
      const parts = p.split('/'),
        top = parts.length > depth + 1 ? parts.slice(0, depth + 1).join('/') + '/' : p;
      tops.set(top, (tops.get(top) ?? 0) + 1);
    }

    return {
      title: `list ${prefix ?? ''}`.trim(),
      variants: [{ text: [...paths, ...rest].join('\n') || '(empty)' }, { text: [...[...dirs].map(([d, n]) => `${d} (${n})`), ...rest].join('\n'), note: 'directories only' }, { text: [...[...tops].map(([d, n]) => (d.endsWith('/') ? `${d} (${n})` : d)), ...rest].join('\n'), note: 'one level: name a directory for more' }],
      start: 0,
    };
  }

  /* the root's files by name, every other directory as a count; untracked
     files are only counted, list shows them */
  function index() {
    const all = under(),
      own = committed.size ? all.filter(p => committed.has(p)) : all,
      root = own.filter(p => !p.includes('/')),
      dirs = new Map(),
      tops = new Map();

    for(const p of own) {
      if(!p.includes('/')) continue;

      const dir = p.slice(0, p.lastIndexOf('/') + 1),
        top = p.slice(0, p.indexOf('/') + 1);

      dirs.set(dir, (dirs.get(dir) ?? 0) + 1);
      tops.set(top, (tops.get(top) ?? 0) + 1);
    }

    const rest = [...skipped(), ...(all.length > own.length ? [`(${all.length - own.length} untracked files not counted: list shows them)`] : [])];
    const view = map => [...root, ...[...map].sort().map(([d, n]) => `${d} (${n})`), ...rest].join('\n') || '(empty)';

    return {
      title: 'files',
      variants: [{ text: view(dirs), note: 'directories with their file count: list names them' }, { text: view(tops), note: 'one level: list a directory for more' }],
      start: 0,
    };
  }

  const calls = { file, grep, outline, imports, heads, list };

  return {
    files: listed,
    open,
    index,
    /* a file made during the session becomes readable */
    add(path) {
      if(known.has(path) || isSecret(path)) return;
      known.add(path);
      listed.push(path);
      listed.sort();
    },
    async call(name, args = {}) {
      since = Date.now();
      return Object.hasOwn(calls, name) ? calls[name](args) : one(name, '(no such call)');
    },
  };
}

/* the recon of a project on disk */
export async function projectRecon(root) {
  return createRecon({
    root,
    ...(await listWithSubmodules(root)),
    read: path => loadFile(`${root}/${path}`),
    realpath: path => {
      const [real, err] = osRealpath(path);
      return err ? null : real;
    },
  });
}
