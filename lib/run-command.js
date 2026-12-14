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
import { close, exec, kill, open, read, remove, seek, setTimeout, waitpid, WNOHANG, O_APPEND, O_CREAT, O_EXCL, O_RDWR } from 'os';
import { getenv, popen } from 'std';
import { toString } from 'lws.so';

const MAX_OUTPUT_BYTES = 32 * 1024;
/* a command that writes more than this is killed: the file would fill the disk */
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const POLL_MS = 40;
const SIGKILL = 9;
const SEEK_SET = 0;
const SEEK_END = 2;

/* the shell that runs every command: `shish` when it is on PATH, else `sh`;
   PHALANX_SHELL=sh (or any program taking -c) overrides. Probed once:
   `shish -c 'exit 0'` exits 0 when it exists (127 when not). */
let shellArgv;

/* GNU coreutils env --default-signal=PIPE (since 8.31) resets SIGPIPE to
   default before exec, so a pipeline like `grep x bigfile | head -1` does not
   emit "grep: write error: Broken pipe". Probed once on first use. */
let envDefaultSignalPipe = null;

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

  shellArgv = [found, '-c'];
  return shellArgv;
}

function probeEnvDefaultSignalPipe() {
  if(envDefaultSignalPipe !== null) return envDefaultSignalPipe;
  try {
    const pid = exec(['/usr/bin/env', '--default-signal=PIPE', 'true'], { block: true });
    envDefaultSignalPipe = pid === 0;
  } catch(e) {
    envDefaultSignalPipe = false;
  }
  return envDefaultSignalPipe;
}

function shellArgvFor(cmd) {
  const [shell, flag] = resolveShell();
  if(probeEnvDefaultSignalPipe()) {
    return ['/usr/bin/env', '--default-signal=PIPE', shell, flag, cmd];
  }
  return [shell, flag, cmd];
}

/** whether run_command runs through shish (its gaps are worth recording, see lib/shish-gaps.js) */
export const shellIsShish = () => resolveShell()[0].replace(/^.*\//, '') === 'shish';

/* the shell's exit code from a raw waitpid status
 *
 *   exitCode(1024)  // 4 (exit 4)
 *   exitCode(9)     // 137 (killed by signal 9)
 */
export function exitCode(st) {
  return (st & 0x7f) === 0 ? (st >> 8) & 0xff : 128 + (st & 0x7f);
}

let counter = 0;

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
 * @param {string} cmd
 * @param {object} [opts]
 * @param {string} [opts.cwd]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ output: string, status: number|null, timedOut: boolean }>}
 */
export async function runCommand(cmd, { cwd = '.', timeoutMs = 20000 } = {}) {
  try {
    const fd = scratchFile();
    const pid = exec(shellArgvFor(cmd), { block: false, stdout: fd, stderr: fd, cwd });
    if (pid < 0) return { output: 'exec returned ' + pid, status: pid, timedOut: false };
    const deadline = Date.now() + timeoutMs;
    let timedOut = false;
    let tooBig = false;
    let status = null;

    for(;;) {
      if(!timedOut && !tooBig) {
        const over = Date.now() > deadline;
        tooBig = !over && seek(fd, 0, SEEK_END) > MAX_FILE_BYTES;

        if(over || tooBig) {
          timedOut = over;

          try {
            kill(pid, SIGKILL);
          } catch(e) {
            /* already exited */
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
    const head = Math.floor(MAX_OUTPUT_BYTES / 3);
    const out = size <= MAX_OUTPUT_BYTES ? readRange(0, size) : `${readRange(0, head)}\n... (truncated: ${size - MAX_OUTPUT_BYTES} bytes cut) ...\n${readRange(size - (MAX_OUTPUT_BYTES - head), MAX_OUTPUT_BYTES - head)}`;

    close(fd);

    return { output: timedOut ? `${out}\n... (timed out after ${timeoutMs}ms, process killed)` : tooBig ? `${out}\n... (more than ${MAX_FILE_BYTES >> 20} MB of output, process killed)` : out, status, timedOut };
  } catch(err) {
    return { output: 'ERROR: ' + err.stack + ' / ' + err.message, status: 1, timedOut: false };
  }
}
