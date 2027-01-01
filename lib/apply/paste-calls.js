/**
 * paste-calls: what is pasted after `/apply ` as tool calls in phalanx's own shape
 * (doc/33_APPLY.md). Nothing is executed here.
 *
 * ```js
 * const { calls, why, skipped } = await pasteCalls(text, { root, scratch, run, dryrun });
 * // calls:   [{ id: 'paste-1', name: 'write_file', args: { path, content } }, ...]
 * // why:     null, or why a script stays one run_command
 * // skipped: prose beside the calls, not run
 * ```
 *
 *   function  run     (command, { cwd }) -> { output, status }
 *   string    dryrun  shish's tools/dryrun.js, null when there is none
 *
 *   throws  Error on an unknown tool, a part that is not closed, or nothing to run
 */
import { open } from 'std';
import { toolCall } from '../data/message.js';
import { extractParts } from '../extract/parts.js';
import { callShapes } from '../extract/call-shapes.js';

const KNOWN = new Set(['read_file', 'list_directory', 'grep', 'outline', 'write_file', 'edit_file', 'insert_above', 'replace_declaration', 'run_command']);
const CHANGES = new Set(['write_file', 'edit_file', 'insert_above', 'replace_declaration', 'run_command']);

const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

/* a part as one call of a known tool */
function checked({ name, args, given }) {
  if(!KNOWN.has(name)) throw new Error(`unknown tool "${given}"`);
  if(!args) throw new Error(`${given}: no arguments`);
  return { name, args };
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
      .map(l => checked(callShapes(JSON.parse(l))[0]));

    if(!calls.length) return { why: 'it changes no file' };
    if(calls.some(c => c.args.path !== undefined && !c.args.path.startsWith(`${root}/`))) return { why: 'it writes outside the project' };
    return { calls };
  } catch(e) {
    return { why: `dryrun.js: ${e.message}` };
  }
}

const whole = part => {
  if(part.cut) throw new Error(`the ${part.kind === 'call' ? `${part.name} call` : `${part.kind} part${part.path ? ` of ${part.path}` : ''}`} is not closed, nothing was run`);
  return part;
};

export async function pasteCalls(text, env) {
  const body = String(text).trim();
  let parts = extractParts(body).filter(p => p.kind !== 'code');

  /* JSON that names no tool is not a script either */
  if(/^(\{\s*("|\}|$)|\[\s*(\{|$))/.test(body) && parts[0]?.kind === 'text') throw new Error('not a tool call: this JSON names none');

  /* a here-document among unfenced lines: the whole paste is one script */
  const fenced = /^[ \t]*(```|~~~)/m.test(body);
  if(!parts.some(p => p.kind !== 'text' && p.kind !== 'shell') && !fenced) parts = [{ kind: 'shell', script: `${body}\n`, cut: parts.some(p => p.cut) }];

  if(!parts.some(p => p.kind !== 'text')) throw new Error('no tool call in it');

  const calls = [],
    skipped = [];
  let why = null;

  for(const part of parts.map(p => (p.kind === 'text' ? p : whole(p)))) {
    if(part.kind === 'text') skipped.push(part.text);
    else if(part.kind === 'call') calls.push(checked(part));
    else if(part.kind === 'file') calls.push({ name: 'write_file', args: { path: part.path, content: part.content } });
    else if(part.kind === 'patch') calls.push(part.old ? { name: 'edit_file', args: { path: part.path, old_string: part.old, new_string: part.new } } : { name: 'write_file', args: { path: part.path, content: part.new } });
    else {
      /* a dry run reads the disk as it is now: only before anything changes it */
      const r = calls.some(c => CHANGES.has(c.name)) ? { why: 'it runs after other changes' } : await scriptCalls(part.script, env);
      why = r.why ?? why;
      calls.push(...(r.calls ?? [{ name: 'run_command', args: { command: part.script.replace(/\n$/, '') } }]));
    }
  }

  return { calls: calls.map((c, i) => toolCall(`paste-${i + 1}`, c.name, c.args)), why, skipped };
}
