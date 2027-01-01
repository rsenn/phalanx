/* brief-recon: the harness gathers the facts of a project itself and a model
 * without tools writes the brief from them in one call.
 *
 * ```js
 * const facts = reconFacts(root, await listFiles(root), spec, 30000);   // text for the model
 * const r = await reconProject(root, { spec, size: 6000, model });      // { brief, files } or null
 * ```
 */
import { loadFile } from 'std';
import { stat, realpath } from 'quickjs:os';
import { OllamaClient } from '../clients/ollama-client.js';
import { HANDOFF_MODEL } from '../failover/handoff.js';
import { listFiles, pickDocs, renderTree } from './project-brief.js';
import { isStateFile, sectionPrompt, toolSupport } from './brief-spec.js';
import { askForText } from '../clients/empty-reply.js';
import { systemMessage, userMessage } from '../data/message.js';

export const SKIP_PARTS = new Set(['.git', 'node_modules', 'build', 'dist', 'target', '__pycache__', '.cache', 'vendor', 'out']);
const EXT = /\.(md|txt|c|h|cpp|hpp|rs|js|mjs|cjs|ts|cmake|toml|json)$/i;
const BARE = /(^|\/)(README|Makefile|GNUmakefile|Dockerfile|meson\.build)$/;
const JUNK = /(^|\/)(package-lock\.json|[^/]*\.min\.js)$/;
const CENTRAL = /^(README[^/]*|CLAUDE\.md|AGENTS\.md|CMakeLists\.txt|package\.json|Makefile|Cargo\.toml|pyproject\.toml|meson\.build)$/;
const INDEX = /^[^/]+\/(README[^/]*|index\.[cm]?[jt]s|mod\.rs|lib\.rs|CMakeLists\.txt|package\.json)$/;
const URL_RE = /https?:\/\/(?!localhost|127\.|probe|x\.example)[^\s)"'<>\]`]+/g;
const DATED = /(^|\/)\d{4}-\d\d-\d\d-[^/]*$/;
/* tests and scratch directories say little about what the project is */
const ASIDE = /(^|\/)(\.[^/]+|tests?|scratch[^/]*)\//;

const NUM_CTX = 16384;
const MAX_FILE = 200000;
const MAX_SCAN = 3000;

/** the files worth looking at: wanted extensions, no generated or vendored directories */
export const filterPaths = (paths, spec) =>
  paths.filter(p => (EXT.test(p) || BARE.test(p)) && !JUNK.test(p) && !DATED.test(p) && !p.split('/').slice(0, -1).some(d => SKIP_PARTS.has(d)) && (spec?.state || !isStateFile(p)));

/* grepRefs: the lines around mentions of the project's names and URLs.
 *
 *   Array     files     [[path, text]]
 *   string[]  names     literal texts to look for, besides URLs
 *   object    opts      { ctx: lines around a match, perFile, total: byte caps, times: per name or URL }
 *
 *   returns  'path:line\nsnippet' blocks; overlapping windows are one, a
 *            repeated snippet, name or URL is left out
 */
export const grepRefs = (files, names, opts) => joinRefs(findRefs(files, names, opts));

const joinRefs = blocks => blocks.map(b => b.text).join('\n--\n');

/* the blocks of grepRefs, each with the file it is from: [{ path, text }] */
function findRefs(files, names, { ctx = 2, perFile = 600, total = 6000, times = 2 } = {}) {
  const seen = new Map();
  const snippets = new Set();
  const out = [];
  let used = 0;

  for(const [path, text] of files) {
    const lines = text.split('\n');
    const spans = [];

    lines.forEach((line, i) => {
      const keys = [...(line.match(URL_RE) ?? []), ...names.filter(n => line.includes(n))];
      const fresh = keys.filter(k => (seen.get(k) ?? 0) < times);
      if(!fresh.length) return;

      for(const k of fresh) seen.set(k, (seen.get(k) ?? 0) + 1);
      const from = Math.max(0, i - ctx);
      const to = Math.min(lines.length - 1, i + ctx);
      const last = spans[spans.length - 1];
      if(last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
      else spans.push([from, to]);
    });

    let mine = 0;
    for(const [from, to] of spans) {
      const body = lines.slice(from, to + 1).map(l => l.slice(0, 200)).join('\n');
      const block = `${path}:${from + 1}\n${body}`;
      if(snippets.has(body) || mine + block.length > perFile || used + block.length > total) continue;

      snippets.add(body);
      mine += block.length;
      used += block.length;
      out.push({ path, text: block });
    }
  }

  return out;
}

const FILLER = new Set(['about', 'and', 'are', 'does', 'from', 'how', 'into', 'role', 'that', 'the', 'their', 'this', 'what', 'where', 'which', 'with']);

/* 'the /agent command, planner' -> ['/agent', 'command', 'planner'] */
export const focusWords = focus => [...new Set(String(focus ?? '').split(/[\s,;:.!?()"'`]+/))].filter(w => w.length > 2 && !FILLER.has(w.toLowerCase()));

/* reconFacts: the text the model gets, at most `budget` characters: the tree,
 * the heads of the central and directory index files, the lines about the
 * focus, then the references.
 * returns { text, files (heads), sent: { paths, tree, heads, refs, dropped } } */
export function reconFacts(root, paths, spec, budget) {
  const kept = filterPaths(paths, spec);
  const abs = p => (root === '.' ? p : `${root}/${p}`);
  const read = p => ((stat(abs(p))[0]?.size ?? Infinity) > MAX_FILE ? '' : loadFile(abs(p)) ?? '');

  const project = (realpath(root)[0] ?? root).split('/').pop();
  const tree = renderTree(kept, Math.round(budget * 0.25));
  const heads = [];
  let used = 0;
  let dropped = 0;
  const central = kept.filter(p => CENTRAL.test(p));
  const index = kept.filter(p => INDEX.test(p));
  const docs = pickDocs(kept).filter(p => !central.includes(p)).slice(0, 3);
  const taken = new Set();

  for(const [list, cap] of [[central, 2000], [docs, 1500], [index, 400]]) {
    for(const p of list) {
      if(taken.has(p)) continue;
      taken.add(p);
      const full = read(p).trim();
      const head = full.slice(0, cap).trim();
      if(!head) continue;
      const part = `## ${p}\n${head}`;
      /* whole or not at all, so the list of what was sent stays true */
      if(used >= budget * 0.5 || used + part.length > budget * 0.7) {
        dropped++;
        continue;
      }
      heads.push({ path: p, chars: head.length, of: full.length, part });
      used += part.length + 2;
    }
  }

  const base = `Project directory: ${project}\n\nTree:\n${tree}\n\n${heads.map(h => h.part).join('\n\n')}`;
  const names = [...new Set([project, ...central, ...docs])].filter(n => n && n.length > 3);
  /* references: central files and docs first, so they get the byte budget */
  const order = [...new Set([...central, ...pickDocs(kept), ...kept])].filter(p => !ASIDE.test(p));
  const files = order.slice(0, MAX_SCAN).map(p => [p, read(p)]);
  const label = '\n\nReferences and URLs:\n';
  /* the separators between blocks count too: 4 characters each, well under a tenth */
  const room = Math.max(0, Math.min(8000, Math.floor((budget - base.length - label.length) * 0.9)));
  /* the focus lines come first and may take half of the room */
  const about = spec.focus ? findRefs(files, focusWords(spec.focus), { ctx: spec.ctx, total: Math.floor(room / 2), times: 6 }) : [];
  const spent = about.reduce((n, b) => n + b.text.length + 4, 0);
  const found = findRefs(files, names, { ctx: spec.ctx, total: room - spent });
  const focused = about.length ? `\n\nLines about "${spec.focus}":\n${joinRefs(about)}` : '';
  const text = `${base}${focused}${found.length ? `${label}${joinRefs(found)}` : ''}`.slice(0, budget);
  const blocks = [...about, ...found];

  const refs = new Map();
  for(const b of blocks) {
    const r = refs.get(b.path) ?? { path: b.path, blocks: 0, chars: 0 };
    r.blocks++;
    r.chars += b.text.length;
    refs.set(b.path, r);
  }

  return { text, files: heads.length, sent: { paths: kept.length, tree: tree.length, heads, refs: [...refs.values()], dropped } };
}

/* reconProject: one call, no tools.
 *
 *   object  o  { spec, size, model, host, port, client (anything with chat()), onProgress, onError, register, onClient }
 *
 *   returns  { brief, files } or null when the model failed
 */
export async function reconProject(root, { spec, size, model = HANDOFF_MODEL, host = 'localhost', port = 11434, client, onProgress = () => {}, onStep = null, onError = () => {}, register = () => {}, onClient = () => {} }) {
  const own = !client;
  client ??= new OllamaClient({ host, port, model, think: false, numCtx: NUM_CTX, temperature: 0.2, timeoutSecs: 240 });
  register(() => client.abort?.());
  onClient(client);

  try {
    onProgress('recon: reading the project');
    /* the input has to fit the window beside the answer; 3 characters a token errs on the safe side */
    const budget = Math.max(4000, (NUM_CTX - Math.ceil(size / 3) - 600) * 3);
    const paths = await listFiles(root);
    const facts = reconFacts(root, paths, spec, budget);

    const { sent } = facts;
    onProgress(`recon: sending the tree, ${sent.paths} paths, ${sent.tree} chars`);
    for(const h of sent.heads) onProgress(`recon: head ${h.path}  ${h.chars}${h.of > h.chars ? ` of ${h.of}` : ''} chars`);
    for(const r of sent.refs) onProgress(`recon: refs ${r.path}  ${r.blocks} snippet${r.blocks > 1 ? 's' : ''}, ${r.chars} chars`);
    if(sent.dropped) onProgress(`recon: left out ${sent.dropped} more file heads, no room`);
    onProgress(`recon: ${facts.text.length} of ${budget} input chars; window ${NUM_CTX} tokens, the ${size}-char brief reserves ~${Math.ceil(size / 3)}`);
    onProgress(`recon: ${model} ${await toolSupport(client)}; recon offers none: one call, it sees only the above`);
    const step = `recon: waiting for ${model}`;
    if(onStep) onStep({ type: 'begin', text: step, weight: facts.text.length });
    else onProgress(step);
    /* streamed where the client can: a slow generation is not a dead connection */
    const ask = (messages, opts) => (client.chatStream ? client.chatStream(messages, opts, () => {}) : client.chat(messages, opts));
    const res = await askForText(
      m => ask(m, { numPredict: Math.ceil(size / 2) + 256 }),
      [
        systemMessage(`You write a brief about a software project for another assistant that has not seen it. Use only the facts given; never invent names or paths. Plain text, under ${size} characters.\n${sectionPrompt(spec)}`),
        userMessage(facts.text),
      ],
      { prefill: client.prefills, onNote: line => onProgress(`brief: ${line}`) },
    );
    onStep?.({ type: 'end' });
    const answer = res.content.trim();

    const body = answer.length > size ? `${answer.slice(0, size).trimEnd()}\n...` : answer;
    return { brief: `Project brief (written by ${model} from facts the harness gathered${spec.focus ? `; focus: ${spec.focus}` : ''}; read the real files for detail)\n\nLayout:\n${renderTree(filterPaths(paths, spec), Math.round(size * 0.3))}\n\n${body}`, files: facts.files };
  } catch(e) {
    onError(e);
    return null;
  } finally {
    if(own) client.destroy();
  }
}
