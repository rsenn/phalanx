/**
 * shell-record: one row per shell a tool call ran, in `shell.jsonl` of the session dir.
 *
 * ```js
 * recordShell({ tool: 'run_command', command: 'nosuch', output: 'sh: 1: nosuch: not found', status: 127 });
 * // shell.jsonl: {"at":"...","tool":"run_command","command":"nosuch","exit":127,
 * //   "diag":[{"kind":"not-found","line":"sh: 1: nosuch: not found"}],"tail":[...]}
 * ```
 *
 * A row is written when the exit code is not 0 or the output holds a diagnostic. stdout and
 * stderr share one file (the model sees them merged), so `diag` is read from the merged text.
 * tools/triage.js reads these rows (--tools).
 */
import { open as fopen } from 'std';
import { runtime } from './session/runtime.js';
import { sessionFile } from './session/session-cache.js';

const MAX_LINE = 200;
const TAIL_LINES = 8;
const MAX_DIAG = 5;

/* [kind, regex on one output line] */
const DIAG = [
  ['not-found', /(?:^|[:\s])[^\s:]+: (?:command )?not found\b/],
  ['syntax', /syntax error|unexpected token|unexpected EOF|unterminated (?:quoted|string)|unmatched /i],
  ['bad-substitution', /bad substitution/i],
  ['permission', /permission denied|operation not permitted/i],
  ['no-file', /no such file or directory/i],
  ['bad-option', /invalid option|unrecognized option|unknown option|illegal option/i],
];

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * the diagnostics in a shell's output: [{ kind, line }], one per kind and line, at most 5
 *
 *   detectShellDiag('sh: 1: foo: not found\nSyntax error: ")" unexpected', 127)
 *   // [{ kind: 'not-found', line: '...' }, { kind: 'syntax', line: '...' }]
 *
 *   string  output  merged stdout and stderr
 *   number  status  exit code; 127 makes `NAME: No such file or directory` a
 *                   not-found (shish's wording) and adds `not-found` and 126 `permission` when no line said so
 */
export function detectShellDiag(output, status) {
  const out = [];
  const seen = new Set();

  for(const raw of String(output ?? '').split('\n')) {
    const line = raw.trim();
    if(!line) continue;

    for(const [kind, re] of DIAG) {
      if(!re.test(line)) continue;

      const key = `${kind} ${line}`;
      if(!seen.has(key)) {
        seen.add(key);
        out.push({ kind, line: clip(line, MAX_LINE) });
      }
    }
  }

  /* shish says `<string>:1:1: nosuch: No such file or directory` for a missing command: with exit 127 that line is not-found */
  if(status === 127)
    for(const d of out)
      if(d.kind === 'no-file' && /^(?:<string>:\d+:\d+: )?(?:sh: \d+: )?[^\s:]+: No such file or directory$/i.test(d.line)) d.kind = 'not-found';

  const has = k => out.some(d => d.kind === k);
  if(status === 127 && !has('not-found')) out.push({ kind: 'not-found', line: '(exit 127)' });
  if(status === 126 && !has('permission')) out.push({ kind: 'permission', line: '(exit 126)' });

  return out.slice(0, MAX_DIAG);
}

/**
 * the row for one shell run, or null when it was clean (exit 0, no diagnostic)
 *
 *   object  { tool, command, output, status, timedOut, root }
 */
export function shellRow({ tool, command, output, status, timedOut = false, root }) {
  const diag = detectShellDiag(output, status);
  if(status === 0 && !diag.length && !timedOut) return null;

  const tail = String(output ?? '').split('\n').filter(l => l.trim()).slice(-TAIL_LINES).map(l => clip(l, MAX_LINE));

  return { at: new Date().toISOString(), tool, command: clip(String(command), 300), exit: status ?? null, ...(timedOut ? { timedOut } : {}), diag, tail, root };
}

/** `shell.jsonl` of the running session, or '' when there is none */
export const shellFile = () => (runtime.cacheKey ? sessionFile(runtime.cacheKey, 'shell.jsonl') : '');

/**
 * records a shell run (see shellRow) in shell.jsonl and as one SHELL line of session.log;
 * best effort: never throws, the tool result does not depend on it
 *
 *   returns  the row written, or null
 */
export function recordShell(info, file = shellFile()) {
  try {
    const row = shellRow(info);
    if(!row || !file) return null;

    const f = fopen(file, 'a');
    if(!f) return null;
    f.puts(`${JSON.stringify(row)}\n`);
    f.close();

    const kinds = [...new Set(row.diag.map(d => d.kind))].join(',');
    runtime.agent?.log?.shell?.(`${row.tool} exit ${row.exit}${kinds ? ` [${kinds}]` : ''}: ${row.command}${row.tail.length ? `\n${row.tail.slice(-3).join('\n')}` : ''}`);
    return row;
  } catch(e) {
    return null;
  }
}

/** the rows of a shell.jsonl */
export function readShellRows(file) {
  const rows = [];

  try {
    const f = fopen(file, 'r');
    if(!f) return rows;
    for(const line of f.readAsString().split('\n')) if(line) rows.push(JSON.parse(line));
    f.close();
  } catch(e) {}

  return rows;
}
