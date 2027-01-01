/**
 * project-brief: collects what a project says about itself (CLAUDE.md,
 * README, TODO, BUGS, ChangeLog, doc/, the other text files) and its tree,
 * and has a local Ollama instruct model condense it to a size chosen for
 * the model that will read it. Used by /brief (repl.js); nothing here talks
 * to the model that does the coding.
 *
 * ```js
 * const size = briefSize(16384);                               // characters for a 16k-token window
 * const { brief, files } = await buildBrief(root, { size, model: 'qwen3:4b-instruct', onProgress: console.log });
 * ```
 *
 * The tree is rendered here, not by the model: a small model cannot be
 * trusted to copy a listing, so the tree is cut to its share of the size by
 * making it shallower. The documents are condensed by the model, each to
 * its share, then (when the shares still add up to more than the size) all
 * together; a document that is already short is kept as it is. The
 * result is cached per project (keyed by size, model and the files'
 * mtimes and sizes), so /brief on an unchanged project is free.
 */

import { loadFile } from 'std';
import { stat, remove, setTimeout, readdir, S_IFDIR } from 'quickjs:os';
import { OllamaClient } from '../clients/ollama-client.js';
import { HANDOFF_MODEL } from '../failover/handoff.js';
import { runCommand } from '../run-command.js';
import { SKIP_DIRS, fileMode } from '../match.js';
import { configDir, writeConfigFile } from '../config.js';
import { briefFile } from '../session/session-cache.js';
import { SOURCE_EXT } from './file-refs.js';
import { toRelativePath } from '../paths.js';
import { askForText, EmptyReplyError } from '../clients/empty-reply.js';
import { systemMessage, userMessage } from '../data/message.js';

const CHUNK_CHARS = 10000;
const MAX_FILES = 40;
const READ_CHARS = 40000;

/** characters of brief for a context window of `ctxTokens`: about 8% of it, between 1500 and 12000 */
export function briefSize(ctxTokens) {
  return Math.max(1500, Math.min(12000, Math.round(ctxTokens * 3.5 * 0.08)));
}

/* the output of `cmd` in `root`, whole: through a file, because runCommand cuts its output at 32 KB */
export async function listToFile(cmd, root) {
  const tmp = `${configDir()}/list-${hash(root)}-${Date.now()}.tmp`;
  await runCommand(`mkdir -p '${configDir()}'`, { cwd: root });
  const { status } = await runCommand(`(${cmd}) > '${tmp}' 2>/dev/null`, { cwd: root });
  const text = loadFile(tmp) ?? '';
  remove(tmp);
  return { text, status };
}

/** the project's files: git's list (tracked and untracked, not ignored), else a walk of the tree */
export async function listFiles(root) {
  const { text, status } = await listToFile('git ls-files -co --exclude-standard', root);
  if(status === 0 && text.trim()) return text.split('\n').filter(Boolean);

  const { text: found } = await listToFile(`find . -type f ${[...SKIP_DIRS].map(d => `-not -path '*/${d}/*'`).join(' ')} | head -5000`, root);
  return found
    .split('\n')
    .filter(Boolean)
    .map(p => p.replace(/^\.\//, ''));
}

/* listFiles() plus what is inside each submodule, tracked and new (ls-files
 * cannot recurse for new ones).
 *
 *   returns  { files, submodules, tracked }, a submodule's own path is in
 *            submodules; tracked is empty without git
 */
export async function listWithSubmodules(root) {
  const files = await listFiles(root);
  const { text } = await listToFile(
    `git ls-files -c --recurse-submodules; git submodule --quiet foreach --recursive 'git ls-files -o --exclude-standard | while IFS= read -r p; do printf "%s/%s\\n" "$displaypath" "$p"; done'`,
    root,
  );
  const all = [...new Set([...files, ...text.split('\n').filter(p => p && !p.startsWith('../'))])],
    dirs = new Set(all.flatMap(p => p.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))));

  const { text: own } = await listToFile('git ls-files -c --recurse-submodules', root);

  return { files: all.filter(p => !dirs.has(p)), submodules: files.filter(p => dirs.has(p)), tracked: own.split('\n').filter(Boolean) };
}

const NAMED = /(^|\/)(CLAUDE|AGENTS|README|TODO|BUGS|CHANGELOG|ChangeLog|NOTES|HACKING|CONTRIBUTING|ARCHITECTURE|DESIGN)[^/]*$/;
const NOISE = /(^|\/)(\d{4}-\d\d-\d\d-[^/]*|[^/]*\.log|[^/]*lock[^/]*|CMakeCache\.txt)$/;

/** the text and doc files worth reading, the ones that describe the project first */
export function pickDocs(paths) {
  const rank = p => (/(^|\/)(CLAUDE|AGENTS)[^/]*$/.test(p) ? 0 : /(^|\/)README/.test(p) ? 1 : /(^|\/)(TODO|BUGS)/.test(p) ? 2 : NAMED.test(p) ? 3 : /^docs?\//.test(p) ? 4 : 5);
  const text = p => (/\.(md|txt|rst|markdown)$/i.test(p) || NAMED.test(p)) && !NOISE.test(p);

  return paths
    .filter(text)
    .map(p => [rank(p), p.split('/').length, p])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : 1))
    .map(x => x[2])
    .slice(0, MAX_FILES);
}

/** the directory tree of `paths` as indented text, at most `maxChars` (shallower until it fits) */
export function renderTree(paths, maxChars) {
  const root = { dirs: new Map(), files: [] };

  for(const p of paths) {
    const parts = p.split('/');
    let n = root;
    for(const d of parts.slice(0, -1)) {
      if(!n.dirs.has(d)) n.dirs.set(d, { dirs: new Map(), files: [] });
      n = n.dirs.get(d);
    }
    n.files.push(parts[parts.length - 1]);
  }

  const count = n => n.files.length + [...n.dirs.values()].reduce((a, d) => a + count(d), 0);

  const draw = (n, depth, maxDepth, indent, out) => {
    const dirs = [...n.dirs].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    for(const [name, d] of dirs) {
      out.push(`${indent}${name}/ (${count(d)} files)`);
      if(depth < maxDepth) draw(d, depth + 1, maxDepth, `${indent}  `, out);
    }

    const files = n.files.sort();
    for(const f of files.slice(0, 12)) out.push(`${indent}${f}`);
    if(files.length > 12) out.push(`${indent}... +${files.length - 12} more files`);
  };

  let text = '';
  for(let depth = 3; depth >= 0; depth--) {
    const out = [];
    draw(root, 0, depth, '', out);
    text = out.join('\n');
    if(text.length <= maxChars) return text;
  }

  return `${text.slice(0, maxChars)}\n...`;
}

/* a failed call is tried again after a pause, a user abort is not; 3 tries in all */
const TRIES = 3;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* the condenser answers are kept on disk (brief-memo.json), keyed by model, size and input: a brief that failed
   half-way, or is built again, takes the finished calls from there and only redoes the rest. 7 days, 150 entries */
const MEMO_FILE = () => `${configDir()}/brief-memo.json`;
const MEMO_DAYS = 7, MEMO_MAX = 150;
let memo = null;

function memoLoad() {
  if(memo) return memo;

  let m = {};
  try {
    m = JSON.parse(loadFile(MEMO_FILE()) ?? '{}');
  } catch(e) {}

  const old = Date.now() - MEMO_DAYS * 86400000;
  memo = Object.fromEntries(Object.entries(m).filter(([, e]) => e?.at > old && typeof e.v == 'string').sort((x, y) => y[1].at - x[1].at).slice(0, MEMO_MAX));
  return memo;
}

const memoKey = (model, chars, what, text) => `${model}|${chars}|${hash(what)}|${text.length}|${hash(text)}`;

function memoSet(key, v) {
  memoLoad()[key] = { v, at: Date.now() };
  try {
    writeConfigFile(MEMO_FILE(), JSON.stringify(memo));
  } catch(e) {}
}

/* one local-model call: `text` condensed to about `chars` characters.
 * the reply is streamed: the client gives up when no data comes for its
 * timeoutSecs (a dead connection), not after a total time, so a slow
 * generation may take as long as it needs. the reply is capped at ~2x
 * `chars` in tokens, so a repetition loop stops at the cap */
async function once(client, text, chars, what, note = () => {}) {
  const key = memoKey(client.model, chars, what, text);
  const known = memoLoad()[key];
  if(known) {
    note(`brief: ${what.slice(0, 60)} kept from an earlier run`);
    return known.v;
  }

  const messages = [
    systemMessage('You condense project documentation for another assistant that has not seen it. Reply with the condensed text only, no preface.'),
    userMessage(`Condense this ${what} to at most ${chars} characters of plain text. Keep exact names (files, functions, commands, options, error messages), decisions, conventions and open tasks. Drop prose, examples, repetition and anything that only sells the project.\n\n${text}`),
  ];

  for(let n = 1; ; n++) {
    try {
      const opts = { numPredict: Math.max(256, Math.ceil(chars / 2) + 64) };
      const res = await askForText(m => client.chatStream(m, opts, () => {}), messages, { prefill: client.prefills, onNote: line => note(`brief: ${line}`) });
      const out = res.content.trim();

      memoSet(key, out);
      return out;
    } catch(e) {
      if(/interrupted/.test(String(e?.message))) throw e;

      /* no text twice: this step goes on with the text cut short, not kept */
      if(e instanceof EmptyReplyError) {
        note(`brief: ${e.message} - cutting the text instead`);
        return cut(text, chars);
      }

      if(n >= TRIES) throw Object.assign(e, { message: `${e?.message} (the finished steps are kept: /brief again continues)` });
      note(`brief: ${String(e?.message ?? e).split(' - ')[0]}, retry ${n + 1}/${TRIES} in ${n * 5}s`);
      await sleep(n * 5000);
    }
  }
}

/** cuts text to `chars` at a line end where possible */
const cut = (text, chars) => {
  if(text.length <= chars) return text;
  const at = text.lastIndexOf('\n', chars);
  return `${text.slice(0, at > chars * 0.6 ? at : chars).trimEnd()}\n...`;
};

/**
 * `text` condensed to about `chars` characters, in chunks and passes when it is longer than one call takes;
 * a small model overshoots, so the result is cut to the size in the end. throws when a call fails
 */
export async function condense(client, text, chars, what, note) {
  for(let pass = 0; text.length > chars * 1.25 && pass < 4; pass++) {
    if(text.length <= CHUNK_CHARS) {
      text = await once(client, text, chars, what, note);
      continue;
    }

    const parts = [];
    for(let i = 0; i < text.length; i += CHUNK_CHARS) parts.push(text.slice(i, i + CHUNK_CHARS));

    const each = Math.max(300, Math.floor((chars * CHUNK_CHARS) / text.length));
    const sums = [];
    for(const part of parts) {
      sums.push(await once(client, part, each, what, note));
    }

    text = sums.join('\n\n');
  }

  return cut(text, Math.round(chars * 1.25));
}

/* a short string for a cache key */
const hash = s => {
  let h = 5381;
  for(let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

/** the last brief built for this project, null if there is none */
export function lastBrief(root) {
  try {
    return JSON.parse(loadFile(briefFile(root)));
  } catch(e) {
    return null;
  }
}

/** makes `brief` the project's last brief, so /brief show and save find it */
export function storeBrief(root, brief, by) {
  writeConfigFile(briefFile(root), JSON.stringify({ sig: null, brief, by, at: Date.now() }));
}

/**
 * @param {string} root
 * @param {object} o
 * @param {number} o.size        characters of brief
 * @param {string} [o.model]     the local condenser
 * @param {string} [o.host]
 * @param {number} [o.port]
 * @param {boolean} [o.refresh]  ignore the cache
 * @param {(line: string) => void} [o.onProgress]
 * @param {(ev: object) => void} [o.onStep]  { type: 'begin', text, weight } and { type: 'end' } around each file's model call (text replaces the onProgress line)
 * @param {(stop: () => void) => void} [o.register]  gets a function that aborts the running model call
 * @param {(e: Error) => void} [o.onError]  gets the error that made the build fail (timeout, refused, empty reply)
 * @param {(client: OllamaClient) => void} [o.onClient]  gets the client of the condenser model before its first call (to watch its traffic)
 * @returns {Promise<{brief: string, files: number, cached: boolean, by: string}|null>} null if the condenser model could not be reached
 */
export async function buildBrief(root, { size, model = HANDOFF_MODEL, host = 'localhost', port = 11434, refresh = false, onProgress = () => {}, onStep = null, register = () => {}, onClient = () => {}, onError = () => {}, exclude = null, client: given } = {}) {
  const paths = (await listFiles(root)).filter(p => !exclude?.(p));
  const docs = pickDocs(paths);
  const abs = p => (root === '.' ? p : `${root}/${p}`);

  const sig = hash(JSON.stringify([size, model, paths.length, docs.map(p => [p, (stat(abs(p))[0] ?? {}).mtime, (stat(abs(p))[0] ?? {}).size])]));
  const cached = lastBrief(root);
  if(!refresh && cached?.sig === sig) return { brief: cached.brief, files: docs.length, cached: true, by: cached.by };

  const client = given ?? new OllamaClient({ host, port, model, think: false, numCtx: 8192, temperature: 0.2, timeoutSecs: 180 });

  register(() => client.abort?.());
  onClient(client);

  try {
    const tree = renderTree(paths, Math.round(size * 0.3));
    const budget = size - tree.length;
    const each = Math.max(250, Math.min(2500, Math.round((budget * 1.6) / Math.max(1, docs.length))));
    const sections = [];

    onProgress(`brief: ${docs.length} documents, no tool calls: short ones go in as they are, ${model} condenses the long ones`);

    for(const [i, p] of docs.entries()) {
      const full = (loadFile(abs(p)) ?? '').slice(0, READ_CHARS).trim();
      if(!full) continue;

      if(full.length <= each * 1.3) {
        sections.push(`## ${p}\n${full}`);
        continue;
      }

      const text = `brief: ${p} (${i + 1}/${docs.length}, ${full.length} chars)`;
      if(onStep) onStep({ type: 'begin', text, weight: full.length });
      else onProgress(text);
      const s = await condense(client, full, each, `file ${p}`, onProgress);
      onStep?.({ type: 'end' });
      sections.push(`## ${p}\n${s}`);
    }

    let body = sections.join('\n\n');

    if(body.length > budget) {
      onProgress(`brief: condensing all ${sections.length} documents together (${body.length} -> ${budget} chars)`);
      const all = await condense(client, body, budget, 'set of project documents (each starts with ## FILENAME, keep those headings)', onProgress);
      body = all;

      /* still over: every document gets an equal cut, so none is lost to the end of the text */
      if(body.length > budget * 1.25) {
        const per = Math.floor(budget / sections.length);
        body = sections.map(x => cut(x, per)).join('\n\n');
      }
    }

    const brief = `Project brief (condensed by ${model} from ${docs.length} documents; read the real files for detail)\n\nLayout:\n${tree}\n\n${body}`;
    writeConfigFile(briefFile(root), JSON.stringify({ sig, brief, by: model, at: Date.now() }));

    return { brief, files: docs.length, cached: false, by: model };
  } catch(e) {
    onError(e);
    return null;
  } finally {
    if(!given) client.destroy();
  }
}

/**
 * Top-level (first path segment) names under `root` that .gitignore would
 * exclude, via `git ls-files --others --ignored --exclude-standard
 * --directory` - reused so gatherProjectContext()'s layout listing below
 * skips the same build/log/cache noise a git checkout already knows to
 * ignore (CMakeCache.txt, *.log, core dumps, ...) instead of guessing at
 * or hardcoding those patterns itself. Empty Set, not an error, for a
 * root that isn't a git repo at all.
 */
export async function gitIgnoredTopLevel(root) {
  const { output, status } = await runCommand("git ls-files --others --ignored --exclude-standard --directory -- .", { cwd: root });
  if(status !== 0) return new Set();

  return new Set(
    output
      .split("\n")
      .filter(Boolean)
      .map(p => (p.indexOf("/") === -1 ? p : p.slice(0, p.indexOf("/")))),
  );
}

/**
 * Runs an automatic list + read of the project root's own layout - a
 * shallow, top-level-only directory listing, plus the root README.md and
 * CMakeLists.txt if the project has them (via executeTool(), the same
 * read_file the model itself calls) - seeded into `messages` once at
 * startup (see main()) so the model always starts a session already
 * knowing the project's shape, the same way Claude Code auto-reads
 * project context rather than waiting to be asked.
 *
 * Deliberately shallow: this used to run a full recursive listing (every
 * listable file in the whole tree, up to 300 entries) and read every
 * README* found anywhere under root, not just the top-level one - on this
 * project alone that came to a ~80KB first-turn payload before a single
 * word had been exchanged, which is what actually triggered
 * BUGS:tls-client-large-body-hangs-or-closes against a real API. A
 * top-level listing plus the project's own README/CMakeLists.txt is
 * enough to know the project's shape; anything deeper is exactly what the
 * tool-calling loop (runToolLoop() above) is for. Files are further
 * filtered to SOURCE_EXT (file-refs.js) - directories always stay (needed
 * to see the layout at all), but a top-level file with no source
 * extension (a cert, a lockfile, a build cache stray SKIP_DIRS/.gitignore
 * didn't already catch) is noise for "what does this project look like",
 * not signal.
 */
export async function gatherProjectContext(root) {
  const [names] = readdir(root);
  const ignored = await gitIgnoredTopLevel(root);

  const layout = (names ?? [])
    .filter(name => name !== "." && name !== ".." && !SKIP_DIRS.has(name) && !ignored.has(name))
    .map(name => ({ name, isDir: fileMode(root === "." ? name : `${root}/${name}`) === S_IFDIR }))
    .filter(({ name, isDir }) => isDir || SOURCE_EXT.has(name.slice(name.lastIndexOf(".") + 1).toLowerCase()))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ name, isDir }) => {
      const fullPath = root === "." ? name : `${root}/${name}`;
      return isDir ? `${name}/` : toRelativePath(fullPath, root);
    })
    .join("\n");

  /* Capped per file: a small model's context is precious, and the full
     text is one read_file away. */
  const reads = [];

  for(const [name, cap] of [
    ["README.md", 3000],
    ["CLAUDE.md", 3000],
    ["AGENTS.md", 3000],
    ["CMakeLists.txt", 1500],
  ]) {
    const text = loadFile(root === "." ? name : `${root}/${name}`);
    if(text) reads.push(`${name}${text.length > cap ? ` (first ${cap} of ${text.length} chars)` : ""}\n${text.slice(0, cap)}`);
  }

  return `Project layout (top-level only):\n${layout || "(empty)"}${reads.length ? `\n\n${reads.join("\n\n")}` : ""}`;
}
