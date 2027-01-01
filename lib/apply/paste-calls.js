/**
 * paste-calls: what is pasted after `/apply ` as tool calls in phalanx's own shape
 * (doc/33_APPLY.md). Nothing is executed here.
 *
 * ```js
 * const { calls, why } = await pasteCalls(text, { root, scratch, run, dryrun });
 * // calls: [{ id: 'paste-1', name: 'write_file', args: { path, content } }, ...]
 * // why:   null, or why a script stays one run_command
 * ```
 *
 *   function  run     (command, { cwd }) -> { output, status }
 *   string    dryrun  shish's tools/dryrun.js, null when there is none
 *
 *   throws  Error on JSON that is not a list of known tool calls
 */
import { open } from 'std';
import { toolCall } from '../data/message.js';

const NAMES = { Write: 'write_file', Edit: 'edit_file', Bash: 'run_command', Read: 'read_file' };
const KNOWN = new Set(['read_file', 'list_directory', 'grep', 'write_file', 'edit_file', 'insert_above', 'replace_declaration', 'run_command']);

const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

/* one call of any of the common shapes */
function oneCall(value) {
  const c = value?.function ?? value;
  const given = c?.name ?? c?.tool;
  const name = NAMES[given] ?? given;
  if(!KNOWN.has(name)) throw new Error(given ? `unknown tool "${given}"` : 'not a tool call (no "name")');

  let args = c.input ?? c.arguments ?? c.args ?? c.parameters;
  if(typeof args === 'string') args = JSON.parse(args);
  if(!args || typeof args !== 'object' || Array.isArray(args)) throw new Error(`${given}: no arguments`);

  const { file_path, ...rest } = args;
  return { name, args: file_path === undefined ? rest : { path: file_path, ...rest } };
}

/* a value, an array, a message with tool_calls or content blocks */
const callsIn = value => {
  if(Array.isArray(value)) return value.flatMap(callsIn);
  const list = value?.tool_calls ?? value?.toolCalls;
  if(list) return callsIn(list);
  if(Array.isArray(value?.content)) return value.content.filter(b => b?.type === 'tool_use').map(oneCall);
  return [oneCall(value)];
};

/* the text without its one outer ``` fence */
export const unfence = text => {
  const t = String(text).trim();
  const m = /^(`{3,})[^\n`]*\n([\s\S]*?)\n\1$/.exec(t);
  return m ? m[2] : t;
};

/* the calls of pasted JSON (one value, or one per line); null when it is a shell script */
export function jsonCalls(text) {
  if(!/^\s*(\{\s*("|\}|$)|\[\s*(\{|$))/.test(text)) return null;

  let values;
  try {
    values = [JSON.parse(text)];
  } catch(e) {
    try {
      values = text
        .split('\n')
        .filter(l => l.trim())
        .map(l => JSON.parse(l));
    } catch(e2) {
      throw new Error(`not valid JSON: ${e.message}`);
    }
  }

  return values.flatMap(callsIn);
}

const lastJson = output => {
  const line = output.split('\n').findLast(l => l.startsWith('{"call"'));
  return line ? JSON.parse(line) : null;
};

/* the file calls a script amounts to, or { why } it has to run as it is */
async function scriptCalls(script, { root, scratch, run, dryrun }) {
  if(!dryrun) return { why: 'no dryrun.js' };
  if(/(^|[;&|(]|\bthen\b|\bdo\b)\s*(chmod|ln)\b/m.test(script)) return { why: 'dryrun.js drops chmod and ln' };

  const file = `${scratch}/paste.sh`;
  const f = open(file, 'w');
  if(!f) return { why: `cannot write ${file}` };
  f.puts(script);
  f.close();

  const dry = format => run(`qjsm ${q(dryrun)} -C ${q(root)} -f ${format} ${q(file)}`, { cwd: root });

  try {
    const r = lastJson((await dry('json')).output);
    if(!r) return { why: 'dryrun.js gave no result' };
    if(r.status !== 'ok') return { why: `the dry run cannot follow it: ${r.reasons?.join(', ')}` };
    if(r.exit !== 0 || r.stderr) return { why: `the dry run failed (exit ${r.exit}): ${r.stderr.trim()}` };

    const calls = (await dry('calls')).output
      .split('\n')
      .filter(l => l.startsWith('{"name"'))
      .map(l => oneCall(JSON.parse(l)));

    if(!calls.length) return { why: 'it changes no file' };
    if(calls.some(c => c.args.path !== undefined && !c.args.path.startsWith(`${root}/`))) return { why: 'it writes outside the project' };
    return { calls };
  } catch(e) {
    return { why: `dryrun.js: ${e.message}` };
  }
}

export async function pasteCalls(text, env) {
  const body = unfence(text);
  let calls = jsonCalls(body),
    why = null;

  if(!calls) {
    const r = await scriptCalls(`${body}\n`, env);
    why = r.why ?? null;
    calls = r.calls ?? [{ name: 'run_command', args: { command: body } }];
  }

  if(!calls.length) throw new Error('no tool call in it');
  return { calls: calls.map((c, i) => toolCall(`paste-${i + 1}`, c.name, c.args)), why };
}
