/* shell-approval: the question before an agent's shell script runs. The
 * script is first dry-run (shish's tools/dryrun.js), and the question says
 * whether it writes.
 *
 * ```js
 * if(await approveShell('cat a.c', 'agent-1')) run();
 * ```
 */
import { loadFile, getenv } from 'std';
import { stripAnsi } from 'terminal';
import { runCommand } from '../run-command.js';
import { note } from '../look.js';
import { setPhase, showPanel } from '../tui/session-ui.js';
import { runtime } from '../session/runtime.js';
import { phase } from '../session/state.js';

export const dryrunPath = () => {
  const path = getenv('PHALANX_DRYRUN') ?? `${getenv('HOME')}/Sources/shish/tools/dryrun.js`;
  return loadFile(path) === null ? null : path;
};

const quote = s => `'${String(s).replace(/'/g, `'\\''`)}'`;

/* commands whose effect the dry run drops; `eval` and friends hide theirs */
const DROPPED = /(^|[;&|(){\n!]|\b(if|then|elif|else|while|until|do|command|exec|builtin)\s)\s*(\w+=\S*\s+)*(mkdir|chmod|chown|ln|kill|eval|trap|source|\.)(?=$|[\s;&|)])/;
/* the dry run has HOME = the project and few variables */
const EXPANDS = /\$[\w{(@*#?!$-]|(^|[\s=:<>])~/;
const BARE_CD = /(^|[;&|(){\n]|\b(then|else|do)\s)\s*cd(\s+-[LP-]*)*\s*($|[;&|)\n}])/;

/* why a clean dry run of `script` still proves nothing, '' when it does */
export function dryRunBlind(script) {
  const bare = String(script).replace(/\\\n/g, '').replace(/['"\\]/g, '');

  if(DROPPED.test(bare)) return 'it uses a command the dry run cannot follow';
  if(EXPANDS.test(script)) return 'it expands variables or ~, which differ in the real run';
  if(BARE_CD.test(bare)) return 'it changes to the home directory';
  return '';
}

/* what a dry run says about a script; anything doubtful is 'unknown'.
 *
 *   string  script  the script
 *   object  result  dryrun.js's json line, null when it gave none
 *   string  root    the project, cut off the changed paths
 *
 *   returns  { kind: 'read' | 'writes' | 'unknown', text }
 */
export function shellVerdict(script, result, root = '') {
  const unknown = why => ({ kind: 'unknown', text: `cannot tell whether it writes: ${why}` });

  if(!result || !Array.isArray(result.changes)) return unknown('the dry run gave no result');
  if(result.changes.length)
    return { kind: 'writes', text: `it WRITES: ${result.changes.map(c => `${c.op} ${String(c.path).replace(`${root}/`, '')}`).join(', ')}` };
  if(result.status !== 'ok') return unknown(result.reasons?.join(', ') || 'the dry run could not follow it');
  if(result.after_unknown) return unknown('an earlier call was not followed');

  const blind = dryRunBlind(script);
  if(blind) return unknown(blind);
  if(result.exit !== 0 || result.stderr) return unknown(`the dry run failed (exit ${result.exit}) ${String(result.stderr).trim().slice(0, 200)}`);
  return { kind: 'read', text: 'read-only: the dry run changes no file' };
}

const resultOf = output => {
  const line = String(output)
    .split('\n')
    .findLast(l => l.startsWith('{"call"'));

  try {
    return line ? JSON.parse(line) : null;
  } catch {
    return null;
  }
};

/* the verdict on `script` run in `root`; the directory is not written */
export async function dryRunShell(script, root) {
  const dryrun = dryrunPath();
  if(!dryrun) return { kind: 'unknown', text: 'cannot tell whether it writes: no dryrun.js' };

  const { output, status } = await runCommand(`qjsm ${quote(dryrun)} -C ${quote(root)} --timeout 5 -c ${quote(script)}`, { cwd: root, timeoutMs: 20000, maxBytes: 4 * 1024 * 1024 });

  return shellVerdict(script, status === 0 ? resultOf(output) : null, root);
}

const ALWAYS_READ = 'ALWAYS for read-only scripts';
const ALWAYS_ANY = 'ALWAYS when read OR write (dangerous!)';

/* asks whether `from`'s script may run, unless an ALWAYS answer covers it.
 *
 *   string  script  the shell script
 *   string  from    who sent it: 'agent-1', 'the model'
 *
 *   string  outside  a path it names outside the project and scratchpad;
 *                    then it is asked each time
 *
 *   returns  true to run it
 */
export async function approveShell(script, from = 'the model', outside = '') {
  const { agent, opts, repl, tui } = runtime;
  const always = agent.allowedAlways;

  if(!outside && always.has(`shell-any:${from}`)) return true;

  const verdict = await dryRunShell(script, opts.root);

  if(!outside && verdict.kind === 'read' && always.has(`shell-read:${from}`)) {
    console.log(note(`${from}: read-only script, run without asking`));
    return true;
  }

  const title = `$ shell script from ${from}`,
    question = `Execute shell script from ${from}?`,
    says = outside ? `${verdict.text}; it reaches OUTSIDE the project and scratchpad: ${outside}` : verdict.text,
    detail = `${says}\n\n${script}`,
    options = outside ? ['Yes', 'No'] : ['Yes', ALWAYS_READ, ...(verdict.kind === 'read' ? [] : [ALWAYS_ANY]), 'No'];

  if(tui?.active) showPanel(title, detail, { type: 'warn' });
  else console.log(`${title}\n  ${stripAnsi(detail).split('\n').join('\n  ')}`);

  const before = { ...phase };
  setPhase('you');
  const k = await repl.choose(question, options, { message: `${question} (${says})`, detail: stripAnsi(detail), ...(tui?.active ? { view: () => repl.openPager(title, detail) } : {}) });
  Object.assign(phase, before, { since: Date.now() });

  /* k is -1 or past the end when the question is dismissed */
  const answer = options[k];
  if(answer === ALWAYS_READ) always.add(`shell-read:${from}`);
  if(answer === ALWAYS_ANY) always.add(`shell-any:${from}`);
  return answer !== undefined && answer !== 'No';
}
