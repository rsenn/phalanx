/**
 * shish-gaps: what the model asked shish for and shish could not do.
 *
 * `run_command` and the `grep` tool run through `shish -c`; a missing
 * option, builtin or syntax shows up in the tool result as a line
 * `<string>:LINE:COL: ...`. The harness records each such line in
 * `~/.cache/phalanx/shish-gaps.jsonl` so the gaps get implemented in shish.
 *
 * ```js
 * detectGaps('<string>:1:1: grep: -r: invalid option\n')
 * // [{ kind: 'option', builtin: 'grep', option: '-r' }]
 * ```
 *
 *   qjsm lib/shish-gaps.js    summary of the recorded gaps, most frequent first
 */
import { loadFile, open as fopen } from 'std';
import { open, exec, O_WRONLY } from 'quickjs:os';
import { cacheDir } from './session/session-cache.js';
import { shellIsShish } from './run-command.js';

const PREFIX = /^<string>:\d+:\d+: /;
const NAME = '[\\w.\\[-]+';

export const gapsFile = () => `${cacheDir()}/shish-gaps.jsonl`;

/**
 * the shish gaps in a command's output: [{ kind, builtin?, option?, message? }]
 *
 *   kind     option   `X: -o: invalid option`
 *            sigpipe  `X: write error: Broken pipe` (kept for historical/unwrapped
 *                     log rows; the harness now mitigates SIGPIPE via
 *                     `env --default-signal=PIPE` (lib/run-command.js), so new
 *                     runs no longer emit this noise)
 *            syntax   `unexpected token ...`
 *            missing  `X: command not found` / `not implemented`
 *
 * Only lines with shish's `<string>:L:C:` prefix count, so another
 * program's own message never does.
 */
export function detectGaps(output) {
  const gaps = [];
  const seen = new Set();

  for(const raw of String(output).split('\n')) {
    if(!PREFIX.test(raw)) continue;

    const line = raw.replace(PREFIX, '');
    let m, gap;

    if((m = new RegExp(`^(${NAME}): (--?[\\w-]+): invalid option`).exec(line))) gap = { kind: 'option', builtin: m[1], option: m[2] };
    else if((m = new RegExp(`^(${NAME}): write error: Broken pipe`).exec(line))) gap = { kind: 'sigpipe', builtin: m[1] };
    else if((m = /^(unexpected token .*)$/.exec(line))) gap = { kind: 'syntax', message: m[1] };
    else if((m = new RegExp(`^(${NAME}): (command not found|not implemented)`).exec(line))) gap = { kind: 'missing', builtin: m[1], message: m[2] };

    const key = gap && JSON.stringify(gap);

    if(gap && !seen.has(key)) {
      seen.add(key);
      gaps.push(gap);
    }
  }

  return gaps;
}

/* does a real sh parse `script`? (sh -n runs nothing); null when it cannot be told */
function shParses(script) {
  try {
    const null_ = open('/dev/null', O_WRONLY);
    return exec(['sh', '-n', '-c', script], { block: true, stdout: null_, stderr: null_ }) === 0;
  } catch(e) {
    return null;
  }
}

/**
 * appends one row per gap of a tool result to the gaps file; does nothing unless run_command
 * runs through shish, and never throws (the tool result must not depend on it)
 *
 *   object  { tool, command, output, root }
 */
export function noteShellGaps({ tool, command, output, root }) {
  try {
    if(!shellIsShish()) return;

    const gaps = detectGaps(output);

    if(!gaps.length) return;

    const f = fopen(gapsFile(), 'a');
    if(!f) return;

    for(const gap of gaps) {
      const row = { at: new Date().toISOString(), ...gap, tool, command: String(command).slice(0, 300), root };

      if(gap.kind === 'syntax') row.shParses = shParses(String(command));
      f.puts(`${JSON.stringify(row)}\n`);
    }

    f.close();
  } catch(e) {
    /* recording is best effort */
  }
}

/** the rows of the gaps file */
export function readGaps(file = gapsFile()) {
  const rows = [];

  try {
    for(const line of (loadFile(file) ?? '').split('\n'))
      if(line) rows.push(JSON.parse(line));
  } catch(e) {}

  return rows;
}

/** [{ key, count, last }] by key `kind builtin option`, most frequent first; syntax gaps count only when real sh parses them */
export function summarizeGaps(rows) {
  const by = new Map();

  for(const r of rows) {
    if(r.kind === 'syntax' && r.shParses === false) continue;

    const key = [r.kind, r.builtin, r.option].filter(Boolean).join(' ') || `${r.kind}: ${r.message}`;
    const e = by.get(key) ?? { key, count: 0, last: '' };

    e.count++;
    e.last = r.command;
    by.set(key, e);
  }

  return [...by.values()].sort((a, b) => b.count - a.count);
}

if(import.meta.main) {
  const sum = summarizeGaps(readGaps());

  if(!sum.length) console.log(`no gaps recorded in ${gapsFile()}`);
  for(const { key, count, last } of sum) console.log(`${String(count).padStart(4)}  ${key.padEnd(28)} ${last.replace(/\s+/g, ' ').slice(0, 70)}`);
}
