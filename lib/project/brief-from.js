/**
 * brief-from: a brief built from the files that a text file names, and
 * nothing else of the project (no tree, no source code).
 *
 * ```js
 * const { paths, missing } = collectRefs('~/Desktop/docs.txt', { depth: 2 });
 * const r = await briefFrom('~/Desktop/docs.txt', { size: 6000, model, onProgress });
 * ```
 *
 * The harness finds the paths (`~/a/b.md`, `/abs/x.txt`, `doc/y.md`), the
 * model only condenses. Only doc files count (`.md .txt .rst`, README,
 * TODO...); a path to source code is ignored, also inside a followed file.
 *
 * S2: a file bigger than about `each*1.3` is sliced into sequential chunks and
 * each chunk is condensed separately, joined by a `<!-- slice -->` marker, so a
 * huge file is condensed across its whole length. The hard safety cap is
 * READ_CHARS (250000) per file; nothing past that is read into the prompt.
 *
 * Deferred (not in scope): phalanx-ctl cannot switch a running session's
 * provider yet.
 */
import { loadFile } from 'std';
import { stat, S_IFREG, S_IFMT } from 'quickjs:os';
import { OllamaClient } from '../clients/ollama-client.js';
import { HANDOFF_MODEL } from '../failover/handoff.js';
import { expandHome } from '../paths.js';
import { condense } from './project-brief.js';

const READ_CHARS = 250000;
const MAX_FILES = 40;
const DOC = /(\.(md|txt|rst|markdown)|(^|\/)(README|TODO|BUGS|ChangeLog|CHANGELOG|NOTES|CLAUDE|AGENTS)[^/]*)$/;
const TOKEN = /(?:~|\.{1,2})?\/?[\w.+@-]+(?:\/[\w.+@-]+)+|~\/[\w.+@-]+|\/[\w.+@-]+\.(?:md|txt|rst)\b|\b[\w.+-]+\.(?:md|txt|rst)\b/g;

/**
 * S2: split a file body into sequential chunks of about `each*1.3` so a huge
 * file is condensed across its whole length (not truncated at READ_CHARS).
 * The last chunk may be shorter; preserves order and never drops the tail.
 */
export const sliceForCondense = (text, each) => {
  const size = Math.max(1, Math.round(each * 1.3));
  const chunks = [];
  for(let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
};

const isFile = p => {
  const [st] = stat(p);
  return !!st && (st.mode & S_IFMT) === S_IFREG;
};
const dirOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) || '/' : '.');

/** path-like tokens of `text`, without trailing punctuation, `:line` and `#anchor` */
export function pathTokens(text) {
  const out = [];
  for(const m of text.matchAll(TOKEN)) out.push(m[0].replace(/[.,;:)\]]+$/, '').replace(/[:#]\d*$/, ''));
  return out;
}

/**
 * the doc files `file` names, and those they name, down to `depth` levels
 *
 *   string  file   the text file that starts it (~ allowed)
 *   number  depth  1 = only the named files, 2 = also theirs (default 1)
 *   string  cwd    where a bare relative path is tried after the file's directory
 *
 *   returns  { paths: absolute files in reading order, missing: tokens that name no doc file }
 */
export function collectRefs(file, { depth = 1, cwd = '.' } = {}) {
  const start = expandHome(file);
  const seen = new Set([start]);
  const paths = [];
  const missing = new Set();
  let level = [start];

  for(let d = 0; d < depth && level.length; d++) {
    const next = [];
    for(const f of level) {
      const text = loadFile(f) ?? '';
      for(const tok of pathTokens(text)) {
        const t = expandHome(tok);
        const tries = t.startsWith('/') ? [t] : [`${dirOf(f)}/${t}`, `${cwd}/${t}`];
        const hit = tries.find(p => isFile(p));
        if(!hit) {
          if(DOC.test(tok)) missing.add(tok);
          continue;
        }
        if(!DOC.test(hit) || seen.has(hit) || paths.length >= MAX_FILES) continue;
        seen.add(hit);
        paths.push(hit);
        next.push(hit);
      }
    }
    level = next;
  }

  return { paths, missing: [...missing] };
}

/**
 * one condensed brief of the files `file` names (see `collectRefs`)
 *
 *   string  file    the text file that names the others
 *   number  size    characters of brief
 *   string  model   the local condenser (default HANDOFF_MODEL)
 *   number  depth   levels of references to follow (default 1)
 *   function show     (path) -> the path as the model and the brief name it (default: as is)
 *   function onError  gets the error that made it fail (timeout, refused, empty reply)
 *   function onStep ({ type: 'begin', text, weight } | { type: 'end' }) around each file's model call; text is the log line. Given, it replaces onProgress for those lines
 *
 *   returns  { brief, files, missing, by } or null when the model fails or nothing is named
 */
export async function briefFrom(file, { size, model = HANDOFF_MODEL, host = 'localhost', port = 11434, depth = 1, cwd = '.', show = x => x, onProgress = () => {}, onStep = null, register = () => {}, onClient = () => {}, onError = () => {} } = {}) {
  const { paths, missing } = collectRefs(file, { depth, cwd });
  if(!paths.length) return { brief: null, files: 0, missing, by: model };

  const client = new OllamaClient({ host, port, model, think: false, numCtx: 8192, temperature: 0.2, timeoutSecs: 180 });
  register(() => client.abort());
  onClient(client);

  try {
    /* the budget of a document grows with the square root of its length: a big file gets more, not all */
    const texts = paths.map(p => (loadFile(p) ?? '').slice(0, READ_CHARS).trim());
    const weight = texts.map(t => Math.sqrt(t.length));
    const wsum = weight.reduce((a, b) => a + b, 0) || 1;
    const sections = [];

    for(const [i, p] of paths.entries()) {
      const full = texts[i];
      if(!full) continue;

      const each = Math.max(600, Math.round((size * weight[i]) / wsum));
      if(full.length <= each * 1.3) {
        sections.push(`## ${show(p)}\n${full}`);
        continue;
      }

      const chunks = sliceForCondense(full, each);
      let acc = [];
      for(const [ci, chunk] of chunks.entries()) {
        const text = `brief: ${show(p)} chunk ${ci + 1}/${chunks.length} (${i + 1}/${paths.length}, ${chunk.length} chars -> ~${each})`;
        if(onStep) onStep({ type: 'begin', text, weight: chunk.length });
        else onProgress(text);
        const s = await condense(client, chunk, each, `file ${show(p)}`, onProgress);
        onStep?.({ type: 'end' });
        if(s === null) return void onError(new Error('the model sent an empty reply'));
        acc.push(s);
      }
      sections.push(`## ${show(p)}\n${acc.join('\n\n<!-- slice -->\n\n')}`);
    }

    let body = sections.join('\n\n');

    /* the model overshoots its targets by up to 25%: only a body far over the size is condensed again */
    if(body.length > size * 1.5) {
      onProgress(`brief: condensing all ${sections.length} documents together (${body.length} -> ${size} chars)`);
      const all = await condense(client, body, size, 'set of documents (each starts with ## FILENAME, keep those headings)', onProgress);
      if(all === null) return void onError(new Error('the model sent an empty reply'));
      body = all;
    }

    return { brief: `Brief of the ${paths.length} documents named in ${show(file)} (condensed by ${model}; read the real files for detail)\n\n${body}`, files: paths.length, missing, by: model };
  } catch(e) {
    onError(e);
    return null;
  } finally {
    client.destroy();
  }
}
