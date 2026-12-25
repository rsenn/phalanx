/**
 * check-state: whether the code a task changed has been checked by a test or
 * build (doc/17_ARCHITECTURE.md "Checked or not, tasks, /ledger").
 *
 * ```js
 * const s = createCheckState({ pipefail: true });
 * s.tool('edit_file', { path: 'a.js' }, 'edited a.js');
 * s.tool('run_command', { command: 'make test | tail -3' }, '(exit 0)\nok');
 * s.snapshot();   // { state: 'passed', cmd: 'make test | tail -3', exit: 0, ... }
 * ```
 *
 *   boolean  pipefail  run_command keeps a piped check's exit code
 *   object   saved     what toJSON() gave, to go on after a restart
 *
 *   returns  { tool, judged, report, edits, snapshot, toJSON }
 */
import { WRITE_TOOLS } from './modes.js';

/* a command that RUNS a test or build, not one that names such a file */
const RUN = /^\s*(?:(?:\w+=\S*|rtk(?:\s+proxy)?|timeout\s+\S+|sudo(?:\s+-n)?|env|time|nice|if|then|do|!|\(|\{)\s+)*(?:ctest\b|make\b(?!\s*-n\b)|ninja\b|cmake\s+--build|(?:\S*\/)?(?:qjsm|qjs|bun|node)\s+(?:-\S+\s+)*(?:test\b|build\b|--check|\S*tests?\/|\S*test[-_]|\$)|(?:npm|cargo|go)\s+(?:run\s+)?(?:test|build|check)|pytest\b|(?:g?cc|clang|tcc)\s|(?:(?:ba)?sh\s+(?:-\S+\s+)*)?(?:\S*\/)?(?:smoke|build|run-tests?|test[-_]?\w*)\.sh\b|(?:ba)?sh\s+(?:-\S+\s+)*\S*tests?\/|\.\/\S*test\S*)/;
const HEREDOC = /<<-?\s*\\?['"]?(\w+)['"]?([^\n]*)\n[\s\S]*?(?:\n\s*\1(?=\n|$)|$)/g;
const QUOTED = /(>>?\s*)?('[^']*'|"(?:\\.|[^"\\])*")/g;
const DOCS = /\.(md|txt|done)$|(^|\/)(ChangeLog|TODO|BUGS|PROMPTS)$/i;
const NOT_A_FILE = /^(\/dev\/|\/tmp\/|\/mnt\/data\/tmp\/|\$)|\.(log|out)$/;

/* the script without heredoc bodies and with quoted text as `Q`; a quoted
 * redirect target stays, and so does a quoted `$var` */
const bare = script =>
  String(script ?? '')
    .replace(HEREDOC, ' $2 ')
    .replace(QUOTED, (m, redirect, q) => (redirect ? redirect + q.slice(1, -1) : q.includes('$') ? '$Q' : 'Q'));

/* the script as commands and the separators between them */
const parts = script => bare(script).split(/(\n|;|&&|\|\|)/);

/**
 * checkOf: the check a script runs, null when it runs none.
 *
 *   checkOf('make test | tail -3')   // { piped: true, followed: false }
 *   checkOf('grep -n x tests/a.js')  // null
 */
export function checkOf(script) {
  const list = parts(script);
  let found = null;

  for(let i = 0; i < list.length; i += 2) {
    const pipe = list[i].split('|');

    if(RUN.test(pipe[0])) found = { at: i, piped: pipe.length > 1 };
  }

  if(!found) return null;

  /* only `&&` after the check carries its failure to the script's status */
  const rest = list.slice(found.at + 1);
  const followed = list.includes('||') || rest.some((p, i) => i % 2 === 0 && p !== '&&' && (rest[i + 1] ?? '').trim() !== '');

  return { piped: found.piped, followed };
}

/**
 * shellWrites: the files a script writes, `?` for one it does not name.
 *
 *   shellWrites("sed -i 's/a/b/' lib/x.js")  // ['lib/x.js']
 *   shellWrites('make > /tmp/build.log')     // []
 */
export function shellWrites(script) {
  const text = bare(script);
  const files = [];

  for(const m of text.matchAll(/(?<![0-9&=<-])>>?\s*(?!&)([^\s;|&<>()]+)/g)) files.push(m[1]);
  for(const m of text.matchAll(/\btee\s+(?:-a\s+)?([^\s;|&<>()]+)/g)) files.push(m[1]);
  for(const m of text.matchAll(/\bsed\s+(?:-\w+\s+)*-i[^;|&\n]*?\s([^\s;|&<>()]+)\s*(?=$|[;|&\n])/g)) files.push(m[1]);
  if(/\bgit\s+apply\b|\bpatch\s+-/.test(text)) files.push('?');
  if(/python3?\b[^\n]*<</.test(script) && /open\([^)]*['"][wa]\+?['"]|write_text|\.write\(/.test(script)) files.push('?');

  return [...new Set(files.filter(f => f === '?' || (!NOT_A_FILE.test(f) && /\.\w+$|^(ChangeLog|TODO|BUGS)$/.test(f))))];
}

const refused = output => /^(error|\(declined|\(rejected)/.test(String(output ?? ''));

export function createCheckState({ pipefail = false, saved } = {}) {
  const files = new Set(saved?.files);
  const pending = new Map();
  let seq = saved?.seq ?? 0;
  let edits = saved?.edits ?? 0;
  let shellEdits = saved?.shellEdits ?? 0;
  let editAt = saved?.editAt ?? 0;
  let last = saved?.last ?? null;

  const edit = path => {
    files.add(path);
    if(DOCS.test(path)) return;
    edits++;
    editAt = ++seq;
  };

  /* a finished check: proven only when its status was the script's */
  const ran = (cmd, exit, check, at, kept) => {
    const proven = !check.followed && (!check.piped || kept || /set -o pipefail/.test(cmd)) && exit !== 141;

    last = { cmd: cmd.slice(0, 200), exit, proven, at };
  };

  const report = text => {
    for(const m of String(text ?? '').matchAll(/^- (\S+): .*\n {2}state exited, exit code (\d+)/gm)) {
      const job = pending.get(m[1]);

      if(!job) continue;
      pending.delete(m[1]);
      ran(job.cmd, +m[2], job.check, job.at, false);
    }
  };

  return {
    /* one tool call and what it answered */
    tool(name, args = {}, output = '') {
      if(refused(output)) return;
      if(WRITE_TOOLS.has(name) || name === 'shell_splice') return void edit(String(args.path ?? args.file ?? '?'));
      if(name === 'wait_background') return void report(output);
      /* an alias (`bash`, ...) answers like run_command */
      if(name !== 'run_command' && name !== 'shell_execute_harness' && !/^\(exit \d/.test(output)) return;

      const cmd = String(args.command ?? args.cmd ?? args.script ?? '');
      const written = shellWrites(cmd);
      const check = checkOf(cmd);

      if(written.length) {
        shellEdits++;
        written.forEach(edit);
      }

      if(!check) return;

      const job = /^started background shell (\S+?)[;\s(]/.exec(output);
      const exit = /^\(exit (\d+)/.exec(output);

      if(job) pending.set(job[1], { cmd, check, at: ++seq });
      else if(exit) ran(cmd, +exit[1], check, ++seq, pipefail && name === 'run_command');
    },

    /* a command the harness ran to judge the task: its status counts as it is */
    judged(cmd, exit) {
      last = { cmd: cmd.slice(0, 200), exit, proven: true, at: ++seq };
    },

    /* the text of a background-shell report that arrived as a message */
    report,

    /* how many code edits so far: compare two calls to see whether any came between */
    edits: () => edits,

    snapshot() {
      const checked = last && last.at > editAt;
      const state = !edits ? 'none' : !checked ? 'unchecked' : !last.proven ? 'masked' : last.exit === 0 ? 'passed' : 'failed';

      return { state, ...(last ? { cmd: last.cmd, exit: last.exit } : {}), files: [...files], edits, shellEdits };
    },

    toJSON: () => ({ seq, edits, shellEdits, editAt, last, files: [...files].slice(-50) }),
  };
}

/** what the model is sent when it ends a turn with code nothing has checked */
export const CHECK_NUDGE = '(you changed code that no test or build has checked since: run the check for it now, unpiped; if the project has none, say so in one line)';

/** the snapshot as the few words shown to the user, '' when no code changed */
export function checkLabel({ state, files = [] }) {
  if(state === 'none') return '';

  const what = { unchecked: 'not checked', masked: 'check unclear', passed: 'checked ✔', failed: 'check ✖' }[state];

  return `edited ${files.length} · ${what}`;
}
