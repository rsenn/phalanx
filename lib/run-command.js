/**
 * Runs a shell command/script (via `shish -c` if `shish` is on PATH,
 * otherwise `sh -c` - see resolveShell() below) - `-c` takes one
 * argument, an arbitrary script (multi-line, heredocs, pipes, `find`/
 * `xargs`/`head`/`tail`, ...), not just a single command line - and
 * captures its combined stdout+stderr, for the `run_command` tool (see
 * lib/agent/tool-requests.js).
 *
 * The output goes to an unlinked temporary file, not to a pipe. Reading a
 * pipe to EOF blocks while any descendant of the shell still holds its write
 * end (`ss ... | grep` after the shell was killed on a timeout, `cmd &`), and
 * a blocking read stops the whole single-threaded REPL; a file is read to its
 * end at once whatever is still running. A pipe also stopped a command that
 * wrote more than its buffer (~64KB) before exiting. The child's exit is
 * polled with os.waitpid(pid, os.WNOHANG) on a short timer.
 */
import { close, exec, getpid, kill, open, read, remove, seek, setTimeout, signal, waitpid, WNOHANG, O_APPEND, O_CREAT, O_EXCL, O_RDONLY, O_RDWR } from 'quickjs:os';
import { getenv, popen } from 'std';
import { toString } from 'lws.so';

const MAX_OUTPUT_BYTES = 32 * 1024;
/* a command that writes more than this is killed: the file would fill the disk */
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const POLL_MS = 40;
/* default and longest time a command may run, ms */
export const DEFAULT_TIMEOUT_MS = 120000;
export const MAX_TIMEOUT_MS = 600000;
const SIGTTIN = 21;
const SIGTTOU = 22;
const SIGKILL = 9;
const SEEK_SET = 0;
const SEEK_END = 2;

/* the shell that runs every command: `shish` when it is on PATH, else `sh`;
   PHALANX_SHELL=sh (or any program taking -c) overrides. Probed once:
   `shish -c 'exit 0'` exits 0 when it exists (127 when not). */
let shellArgv;
let envSignalOk;

function envSignalPrefix() {
  if(envSignalOk !== undefined) return envSignalOk ? ['env', '--default-signal=PIPE'] : [];
  try {
    const f = popen("env --default-signal=PIPE sh -c 'exit 0' >/dev/null 2>&1", 'r');
    envSignalOk = f.close() === 0;
  } catch(e) {
    envSignalOk = false;
  }
  return envSignalOk ? ['env', '--default-signal=PIPE'] : [];
}

function shishExists() {
  try {
    const f = popen("shish -c 'exit 0' >/dev/null 2>&1", 'r');
    return f.close() === 0;
  } catch(e) {
    return false;
  }
}

function resolveShell() {
  if(shellArgv) return shellArgv;

  const forced = getenv('PHALANX_SHELL');
  const found = forced || (shishExists() ? 'shish' : 'sh');

  shellArgv = [...envSignalPrefix(), found, '-c'];
  return shellArgv;
}

/* the traced shish of PHALANX_SHELL_TRACE (a shish built with -DENABLE_TRACE=ON), '' when the trace is off */
export const traceShell = () => getenv('PHALANX_SHELL_TRACE') || '';

const TRACE_MODULES = 'exec,builtin,eval,expand,redir,sh,job';
/* a runaway loop traces without end: past this the process group is killed */
const MAX_TRACE_BYTES = 64 * 1024 * 1024;
const READ_TRACE_BYTES = 16 * 1024 * 1024;

/* argv of a run through the traced shish. `os.exec` closes every descriptor from 3 up in the child, so the trace file is
   not inherited: the child opens it by its /proc path (same user) */
function tracedArgv(cmd, traceFd, flags) {
  const env = envSignalPrefix();

  return [...sessionPrefix(), ...(env.length ? env : ['env']), `SHISH_TRACE=${TRACE_MODULES}`, 'SHISH_TRACE_TIME=1', `SHISH_TRACE_FILE=/proc/${getpid()}/fd/${traceFd}`, traceShell(), ...flags, '-c', cmd];
}

/** whether run_command runs through shish (its gaps are worth recording, see lib/shish-gaps.js) */
export const shellIsShish = () => resolveShell().some(a => a.replace(/^.*\//, '') === 'shish');

/* the shell's exit code from a raw waitpid status
 *
 *   exitCode(1024)  // 4 (exit 4)
 *   exitCode(9)     // 137 (killed by signal 9)
 */
export function exitCode(st) {
  return (st & 0x7f) === 0 ? (st >> 8) & 0xff : 128 + (st & 0x7f);
}

let counter = 0;

/* a stopped child's process group takes the terminal; a harness in the background group is then stopped by SIGTTOU
   itself (event stream and control socket freeze). Ignored, a write to the tty just goes through. */
signal(SIGTTOU, undefined);
signal(SIGTTIN, undefined);

let setsidFound;

/* `setsid` (util-linux): the command gets its own session and group, so no signal of the terminal reaches it and
   it can be killed as a group; without it the shell runs in the harness's group as before */
export const sessionPrefix = () => {
  if(setsidFound === undefined) {
    try {
      const f = popen('command -v setsid >/dev/null 2>&1', 'r');
      setsidFound = f.close() === 0;
    } catch(e) {
      setsidFound = false;
    }
  }

  return setsidFound ? ['setsid'] : [];
};

/** a read-write file that is already unlinked: gone when the last holder closes it;
    O_APPEND so the child writes at the end however the parent seeks to read */
export function scratchFile() {
  const dir = getenv('XDG_RUNTIME_DIR') || getenv('TMPDIR') || '/tmp';
  const path = `${dir}/phalanx-cmd-${Date.now()}-${counter++}`;
  const fd = open(path, O_RDWR | O_CREAT | O_EXCL | O_APPEND, 0o600);

  if(fd < 0) throw new Error(`cannot create ${path}`);

  remove(path);
  return fd;
}

/**
 * runCommand: runs a script detached from the terminal and returns its output.
 *
 * The child has its own session (no controlling tty), stdin from /dev/null,
 * and on a timeout or too much output its whole process group is killed.
 *
 * @param {string} cmd
 * @param {object} [opts]
 * @param {string} [opts.cwd]
 * @param {number} [opts.timeoutMs] default DEFAULT_TIMEOUT_MS, at most MAX_TIMEOUT_MS
 * @param {function} [opts.onSpawn] (pid, fd) once the shell runs; fd is the output file, readable for a live tail
 * @param {function} [opts.isStopped] polled; true kills the process group (a user stop)
 * @param {boolean} [opts.pipefail] a pipe fails when any of its commands does (shish only)
 * @param {boolean} [opts.trace] run through the traced shish (PHALANX_SHELL_TRACE) and return its trace as `trace`
 * @param {number} [opts.maxBytes] output kept, default MAX_OUTPUT_BYTES; the middle of a longer one is cut
 * @returns {Promise<{ output: string, status: number|null, timedOut: boolean, trace?: string }>}
 */
export async function runCommand(cmd, { cwd = '.', timeoutMs = DEFAULT_TIMEOUT_MS, onSpawn, isStopped, trace = false, pipefail = false, maxBytes = MAX_OUTPUT_BYTES } = {}) {
  timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(1000, timeoutMs));
  let fd = -1;
  let nullFd = -1;
  let traceFd = -1;

  try {
    fd = scratchFile();
    if(trace && traceShell()) traceFd = scratchFile();
    nullFd = open('/dev/null', O_RDONLY);
    const flags = pipefail && shellIsShish() ? ['-o', 'pipefail'] : [];
    const shell = resolveShell();
    const pid = exec(traceFd >= 0 ? tracedArgv(cmd, traceFd, flags) : [...sessionPrefix(), ...shell.slice(0, -1), ...flags, '-c', cmd], { block: false, stdin: nullFd, stdout: fd, stderr: fd, cwd });
    if(nullFd >= 0) close(nullFd);
    nullFd = -1;
    if (pid < 0) {
      if(traceFd >= 0) close(traceFd);
      return { output: 'exec returned ' + pid, status: pid, timedOut: false };
    }
    onSpawn?.(pid, fd);
    const deadline = Date.now() + timeoutMs;
    let timedOut = false;
    let tooBig = false;
    let stopped = false;
    let status = null;

    for(;;) {
      if(!stopped && isStopped?.()) {
        stopped = true;

        for(const target of [-pid, pid]) {
          try {
            kill(target, SIGKILL);
          } catch(e) {
            /* already exited */
          }
        }
      }

      if(!timedOut && !tooBig) {
        const over = Date.now() > deadline;
        tooBig = !over && (seek(fd, 0, SEEK_END) > MAX_FILE_BYTES || (traceFd >= 0 && seek(traceFd, 0, SEEK_END) > MAX_TRACE_BYTES));

        if(over || tooBig) {
          timedOut = over;

          /* the group (the shell and everything it started), then the shell itself */
          for(const target of [-pid, pid]) {
            try {
              kill(target, SIGKILL);
            } catch(e) {
              /* already exited */
            }
          }
        }
      }

      const [rpid, st] = waitpid(pid, timedOut || tooBig ? 0 : WNOHANG);


      if(rpid === pid) {
        status = exitCode(st);
        break;
      }

      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }

    /* a long output keeps its head and, more of it, its tail: the error or the result is at the end */
    const readRange = (from, len) => {
      const buf = new Uint8Array(len);
      let got = 0;

      seek(fd, from, SEEK_SET);
      while(got < len) {
        const n = read(fd, buf.buffer, got, len - got);
        if(n <= 0) break;
        got += n;
      }

      /* lossy: command output may hold binary or a cut multi-byte char */
      return toString(buf.buffer.slice(0, got), true);
    };

    const size = seek(fd, 0, SEEK_END);
    const head = Math.floor(maxBytes / 3);
    const out = size <= maxBytes ? readRange(0, size) : `${readRange(0, head)}\n... (truncated: ${size - maxBytes} bytes cut) ...\n${readRange(size - (maxBytes - head), maxBytes - head)}`;

    close(fd);

    /* the trace: its head up to 16 MB (the times need the whole run, a longer one is cut) */
    let traceText;
    if(traceFd >= 0) {
      const tsize = seek(traceFd, 0, SEEK_END);
      const buf = new Uint8Array(Math.min(tsize, READ_TRACE_BYTES));
      let got = 0;

      seek(traceFd, 0, SEEK_SET);
      while(got < buf.length) {
        const n = read(traceFd, buf.buffer, got, buf.length - got);
        if(n <= 0) break;
        got += n;
      }
      close(traceFd);
      traceFd = -1;
      traceText = toString(buf.buffer.slice(0, got), true);
    }

    const note = stopped ? 'stopped by the user, process killed' : timedOut ? `timed out after ${timeoutMs}ms, process killed` : tooBig ? `more than ${MAX_FILE_BYTES >> 20} MB of output, process killed` : '';
    /* models reach for bash's ${PIPESTATUS[0]}; neither sh nor shish has it */
    const hint = /PIPESTATUS/.test(cmd) && /bad substitution/i.test(out) ? '\n[harness] PIPESTATUS is bash only: put `set -o pipefail;` first, then $? is the failing stage.' : '';

    return { ...(traceText === undefined ? {} : { trace: traceText }), output: `${out}${note ? `\n... (${note})` : ''}${hint}`, status, timedOut, stopped };
  } catch(err) {
    if(nullFd >= 0) close(nullFd);
    if(traceFd >= 0) close(traceFd);
    return { output: 'ERROR: ' + err.stack + ' / ' + err.message, status: 1, timedOut: false };
  }
}

/**
 * backgroundScript: wraps a script so it runs detached, output in a log file, and the call returns at once.
 *
 *   backgroundScript('make -j8', '/home/u/.cache/phalanx/runs/1.log')  // sh text that prints "PID LOG"
 */
export const backgroundScript = (command, log) => `mkdir -p "$(dirname '${log}')" && ( ${command}\n) >'${log}' 2>&1 </dev/null & echo "$! ${log}"`;

/**
 * spawnShell: starts a script like runCommand does, without waiting; the caller reaps it.
 *
 *   string  cmd         the script
 *   object  opts        cwd; fd the file the output is appended to
 *
 *   returns  the pid (the group leader: kill(-pid) reaches everything it started), negative on failure
 */
export function spawnShell(cmd, { cwd = '.', fd }) {
  const nullFd = open('/dev/null', O_RDONLY);

  try {
    return exec([...sessionPrefix(), ...resolveShell(), cmd], { block: false, stdin: nullFd, stdout: fd, stderr: fd, cwd });
  } finally {
    if(nullFd >= 0) close(nullFd);
  }
}
