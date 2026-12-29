/**
 * explore: a local model explores a project root with read-only tools and
 * writes the brief. Used by `/brief explore` (repl.js).
 *
 * ```js
 * const r = await exploreProject(root, { size: 6000, model: 'qwen3:4b-instruct', onProgress: console.log });
 * // r = { brief, rounds, reads, tokens } or null when the model failed
 * ```
 *
 * A 4B model calls tools well but stops early, so the harness steers it:
 * it lists the root itself, refuses a final answer before MIN_READS files
 * were read (a nudge names unread docs), and caps rounds and result sizes.
 * The tree in the brief is rendered here, never copied by the model.
 */
import { stat } from 'quickjs:os';
import { loadFile } from 'std';
import { OllamaClient } from '../clients/ollama-client.js';
import { HANDOFF_MODEL } from '../failover/handoff.js';
import { unwrapArgs } from '../clients/text-tool-calls.js';
import { TOOLS, executeTool } from '../agent/tool-requests.js';
import { listFiles, pickDocs, renderTree } from './project-brief.js';
import { docRefList, scanDocRefs } from './doc-refs.js';
import { PRELOAD, isStateFile, parseBrief, sectionPrompt, toolSupport } from './brief-spec.js';
import { askForText } from '../clients/empty-reply.js';

export const MIN_READS = 3;
export const MAX_ROUNDS = 6;
/* rounds in a row with no new result before the last, tool-less round */
export const MAX_STALE = 2;
export const MAX_NUDGES = 2;
const RESULT_CHARS = 4000;
const TOOL_NAMES = ['list_directory', 'read_file', 'grep'];

const SYSTEM = `You explore a software project with tools and write a brief for another assistant that has not seen it.
Use list_directory, read_file and grep. Read the README, CLAUDE.md or architecture doc first, then the entry points.
Answer only from what you read; never invent file names. Find the languages, the build system, the entry points and
the components with their tech. Final answer: plain text, under {chars} characters.
{sections}`;

/** the files read so far, from the read_file calls of the conversation */
const readPaths = messages => new Set(messages.flatMap(m => (m.toolCalls ?? []).filter(c => c.name === 'read_file').map(c => String(c.args?.path ?? ''))));

/**
 * @param {string} root
 * @param {object} o
 * @param {number} o.size     characters of brief
 * @param {string} [o.model]
 * @param {string} [o.host]
 * @param {number} [o.port]
 * @param {number} [o.preload]  docs (pickDocs order) the harness reads first, as if the model had asked (default 3)
 * @param {object} [o.spec]     parseBrief's result: sections, and whether state files may be read
 * @param {(e: Error) => void} [o.onError]
 * @param {object} [o.client]  anything with chat(messages, { tools }) -> { content, toolCalls }, instead of an OllamaClient
 * @param {(line: string) => void} [o.onProgress]
 * @param {(ev: object) => void} [o.onStep]  { type: 'begin', text, weight } and { type: 'end' } around each model round (text replaces its onProgress line)
 * @param {(stop: () => void) => void} [o.register]
 * @returns {Promise<{brief: string, rounds: number, reads: number, tokens: number}|null>}
 */
export async function exploreProject(root, { size, model = HANDOFF_MODEL, host = 'localhost', port = 11434, client, preload = PRELOAD, spec = parseBrief(''), onError = () => {}, onProgress = () => {}, onStep = null, register = () => {}, onClient = () => {} } = {}) {
  const own = !client;
  /* the client's own wait: the first request loads the model, minutes from a slow disk */
  client ??= new OllamaClient({ host, port, model, think: false, numCtx: 16384, temperature: 0.2 });
  let tokens = 0;
  let stopped = false;
  register(() => {
    stopped = true;
    client.abort?.();
  });
  onClient(client);

  const watched = client.onMeta;
  client.onMeta = m => {
    tokens += (m?.usage?.prompt ?? 0) + (m?.usage?.completion ?? 0);
    watched?.(m);
  };

  try {
    const hidden = p => !spec.state && isStateFile(p);
    const paths = (await listFiles(root)).filter(p => !hidden(p));
    const docs = pickDocs(paths);
    /* where the docs point: the model sees it without opening each one */
    const refList = docRefList(scanDocRefs(root, docs, paths));
    const tools = TOOLS.filter(t => TOOL_NAMES.includes(t.name));
    /* state files the spec leaves out are neither read nor found */
    const call = async (name, args) => {
      /* a guessed directory: read the file of that name, the shortest path first, and say so */
      let moved = '';
      const asked = name === 'read_file' && args?.path ? String(args.path).replace(/^\.\//, '') : '';
      if(asked && !stat(asked.startsWith('/') ? asked : `${root}/${asked}`)[0]) {
        const base = asked.slice(asked.lastIndexOf('/') + 1);
        const [hit, ...others] = paths.filter(p => p === base || p.endsWith(`/${base}`)).sort((a, b) => a.length - b.length);
        if(hit) {
          args.path = hit;
          moved = `(${asked} does not exist; this is ${hit}${others.length ? `, also: ${others.slice(0, 4).join(', ')}` : ''})\n`;
        }
      }
      if((name === 'read_file' || name === 'grep') && args?.path && hidden(String(args.path))) return 'error: this file is not part of the brief';
      const out = String(await executeTool(name, args, root, async () => false, null, null, null, {}));
      /* a file over read_file's limit: its start says more than the refusal */
      const big = name === 'read_file' && /^Error: File (.*) is too large /.exec(out);
      if(big) return `${(loadFile(big[1]) ?? '').slice(0, RESULT_CHARS - 80)}\n... (only the start: the file is too big to read whole)`;
      /* `file:12:text`, and `file-12-text` for the context lines */
      return name === 'grep' ? out.split('\n').filter(l => !hidden(/^(.*?)([:-])\d+\2/.exec(l)?.[1] ?? '')).join('\n') : moved + out;
    };
    const first = { id: 'list_directory#0', name: 'list_directory', args: { dir: '.' } };
    const messages = [
      { role: 'system', content: SYSTEM.replace('{chars}', String(Math.round(size * 0.7))).replace('{sections}', sectionPrompt(spec)) },
      { role: 'user', content: `Explore the project root and write the brief.${spec.focus ? ` It is about: ${spec.focus}. Use grep to find the code and documents on that, and read them.` : ''}` },
      { role: 'assistant', content: '', toolCalls: [first] },
      { role: 'tool', toolCallId: first.id, name: first.name, content: String(await call(first.name, first.args)).slice(0, RESULT_CHARS) },
    ];

    if(refList) messages[3].content += `\n\nFiles the docs refer to, the most referred to first:\n${refList}`;
    onProgress(`explore: sent the directory listing${refList ? ` and ${refList.split('\n').length} files the docs refer to` : ''}, ${messages[3].content.length} chars`);

    if(preload > 0 && docs.length) {
      const calls = docs.slice(0, preload).map((path, i) => ({ id: `read_file#pre${i}`, name: 'read_file', args: { path } }));
      messages.push({ role: 'assistant', content: '', toolCalls: calls });
      for(const tc of calls) {
        const content = String(await call(tc.name, tc.args)).slice(0, RESULT_CHARS);
        messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content });
        onProgress(`explore: preloaded ${tc.args.path}  ${content.length} chars`);
      }
    }

    onProgress(`explore: ${model} ${await toolSupport(client)}; offered: ${TOOL_NAMES.join(', ')} (read-only), none in round ${MAX_ROUNDS}`);
    onProgress('explore: the first answer includes loading the model, which can take minutes');

    let nudges = 0;
    let stale = 0;
    let rounds = 0;
    let answer = null;
    const seen = new Set(messages.filter(m => m.role === 'tool').map(m => m.content));
    const need = Math.min(MIN_READS, docs.length || 1);

    for(let round = 1; round <= MAX_ROUNDS && !stopped; round++) {
      rounds = round;
      /* the last round has no tools: the model must write the brief from what it read */
      const last = round === MAX_ROUNDS || stale >= MAX_STALE;
      const sending = messages.reduce((n, m) => n + (m.content?.length ?? 0), 0);
      const line = `explore: round ${round}/${MAX_ROUNDS}, ${sending} chars, ${last ? 'no tools' : 'tools offered'}`;
      if(onStep) onStep({ type: 'begin', text: line, weight: 1000 });
      else onProgress(line);
      if(last) messages.push({ role: 'user', content: 'Enough exploring. Write the brief now from what you read.' });
      /* capped: a model that loops would otherwise run until the timeout */
      const numPredict = Math.ceil(size / 2) + 256;
      const res = await askForText(m => client.chat(m, last ? { numPredict } : { tools, numPredict }), messages, { prefill: last && client.prefills, onNote: line => onProgress(`explore: ${line}`) });
      onStep?.({ type: 'end' });

      if(res.toolCalls?.length && !last) {
        res.toolCalls = res.toolCalls.map(unwrapArgs);
        messages.push({ role: 'assistant', content: res.content ?? '', toolCalls: res.toolCalls });
        const known = seen.size;
        for(const tc of res.toolCalls) {
          if(!TOOL_NAMES.includes(tc.name)) {
            messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: `error: ${tc.name} is not available; use list_directory, read_file or grep` });
            continue;
          }
          const content = String(await call(tc.name, tc.args)).slice(0, RESULT_CHARS);
          onProgress(`explore: ${tc.name} ${JSON.stringify(tc.args)} -> ${content.length} chars`);
          seen.add(content);
          messages.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content });
        }
        stale = seen.size > known ? 0 : stale + 1;
        continue;
      }

      const text = (res.content ?? '').trim();
      const read = readPaths(messages);
      if(read.size < need && nudges < MAX_NUDGES && !last) {
        nudges++;
        const unread = docs.filter(p => !read.has(p)).slice(0, 4);
        messages.push({ role: 'assistant', content: text });
        messages.push({ role: 'user', content: `You read ${read.size} files; read at least ${need} before answering.${unread.length ? ` Unread: ${unread.join(', ')}.` : ''} Call read_file now.` });
        continue;
      }

      answer = text;
      break;
    }

    if(!answer && !stopped) onError(new Error('the model sent no brief'));
    /* (a reply with no text at all throws in askForText(), with why) */
    if(stopped || !answer) return null;

    const tree = renderTree(paths, Math.round(size * 0.3));
    const body = answer.length > size ? `${answer.slice(0, size).trimEnd()}\n...` : answer;
    const reads = readPaths(messages).size;
    return { brief: `Project brief (explored by ${model} with tools, ${reads} files read${spec.focus ? `; focus: ${spec.focus}` : ''}; read the real files for detail)\n\nLayout:\n${tree}\n\n${body}`, rounds, reads, tokens };
  } catch(e) {
    onError(e);
    return null;
  } finally {
    if(own) client.destroy();
  }
}
