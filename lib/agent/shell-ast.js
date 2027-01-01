/* shell AST tools: parse a script, splice byte ranges, run it under the
 * shish AST harness with a confirmation.
 *
 * Wire protocol of `shish --ast-harness -c SCRIPT` (doc/17_ARCHITECTURE.md
 * section 9): stdin is the control channel, stdout+stderr go to a file;
 * shish prints `\x1e{"harness":"confirm",...}` + newline, then waits for
 * `y` or `n` + newline on stdin.
 */
import { close, exec, kill, pipe, read, seek, setTimeout, waitpid, write, WNOHANG, open, O_RDWR, O_CREAT, O_TRUNC } from 'quickjs:os';
import { getenv, popen } from 'std';
import { toString } from 'lws.so';
import { exitCode, runCommand, scratchFile, sessionPrefix } from '../run-command.js';
import { panePayload, parseConfirm } from './shell-contract.js';

export { astDetail, panePayload, parseConfirm } from './shell-contract.js';

const POLL_MS = 40;
const MAX_OUTPUT = 32 * 1024;
const MARK = '\x1e';
const quote = s => `'${String(s).replaceAll("'", "'\\''")}'`;

/* shparse -r range -n -c SCRIPT -> the AST as one JSON string */
export async function parseScript(script) {
  if(typeof script !== 'string' || !script) return 'error: script is required';

  const { output, status } = await runCommand(`shparse -r range -m -c ${quote(script)} 2>&1`);
  return status === 0 && output.trim() ? output.trim() : `error: parse failed: ${output.trim() || 'no output'}`;
}

/*
 *   string  script  the original script
 *   Array   edits   [{ start, end, text }], byte offsets into the UTF-8 script
 *
 *   returns  the new script, or a string starting with `error:`
 */
export function spliceScript(script, edits) {
  if(typeof script !== 'string') return 'error: script is required';
  if(typeof edits === 'string') {
    try {
      edits = JSON.parse(edits);
    } catch(e) {
      return 'error: edits is not valid JSON';
    }
  }
  if(!Array.isArray(edits) || !edits.length) return 'error: edits must be a non-empty list of { start, end, text }';

  const bytes = new TextEncoder().encode(script);
  const list = [];

  for(const e of edits) {
    const { start, end, text } = e ?? {};

    if(!Number.isInteger(start) || !Number.isInteger(end) || typeof text !== 'string') return 'error: each edit needs integer start and end and a string text';
    if(start < 0 || end < start || end > bytes.length) return `error: range ${start}-${end} is outside the script (${bytes.length} bytes)`;
    list.push({ start, end, bytes: new TextEncoder().encode(text) });
  }

  list.sort((a, b) => a.start - b.start);
  for(let i = 1; i < list.length; i++) if(list[i].start < list[i - 1].end) return `error: edits ${list[i - 1].start}-${list[i - 1].end} and ${list[i].start}-${list[i].end} overlap`;

  const parts = [];
  let at = 0;

  for(const e of list) {
    parts.push(bytes.subarray(at, e.start), e.bytes);
    at = e.end;
  }
  parts.push(bytes.subarray(at));

  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;

  for(const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return new TextDecoder().decode(out);
}

let available;

/* whether the installed shish has --ast-harness (asked once) */
export function harnessAvailable() {
  if(available === undefined) {
    try {
      const f = popen(`${harnessCommand} --help 2>&1`, 'r');
      available = /ast-harness/.test(f.readAsString());
      f.close();
    } catch(e) {
      available = false;
    }
  }
  return available;
}

/* test hook: a fake shish and a fresh probe */
export function setHarnessCommand(argv0) {
  harnessCommand = argv0;
  available = undefined;
}
/* PHALANX_SHISH=/path/to/shish: a build with --ast-harness that is not installed */
let harnessCommand = getenv('PHALANX_SHISH') || 'shish';

/*
 *   string    script   what to run
 *   object    opts     cwd, timeoutMs (default 60000, not counting the wait for the user);
 *                      onOutput(text) gets the command's output as it arrives (a tee), onSpawn(pid),
 *                      isStopped() polled: true kills the process group; group: true runs it in its own
 *                      session, so that kill reaches what the script started
 *   function  confirm  async (info, payload) => boolean, called when shish asks; info is its
 *                      validated JSON, payload the 3-pane content (panePayload)
 *
 *   returns  { output, status, rejected }
 */
export async function runHarness(script, { cwd = '.', timeoutMs = 60000, confirm, onOutput, onSpawn, isStopped, group = false, capture } = {}) {
  const fd = capture ? open(capture, O_RDWR | O_CREAT | O_TRUNC, 0o600) : scratchFile();
  const [rfd, wfd] = pipe();
  const pid = exec([...(group ? sessionPrefix() : []), harnessCommand, '--ast-harness', '-c', script], { block: false, stdout: fd, stderr: fd, stdin: rfd, cwd });

  close(rfd);
  if(pid < 0) {
    close(fd);
    close(wfd);
    return { output: `error: cannot start shish (${pid})`, status: pid, rejected: false };
  }

  /* the second argument ends the questions: the child reads EOF and declines */
  let asking = true;
  const hangUp = () => asking && ((asking = false), close(wfd));

  onSpawn?.(pid, hangUp);
  let deadline = Date.now() + timeoutMs;
  let stopped = false;
  let offset = 0;
  let pending = '';
  let rejected = false;
  let status = null;
  let timedOut = false;
  const buf = new Uint8Array(4096);

  const answer = async line => {
    const info = parseConfirm(line);

    const t0 = Date.now();
    const ok = confirm ? await confirm(info, panePayload(info)) : false;

    deadline += Date.now() - t0;
    if(!ok) rejected = true;
    const msg = new TextEncoder().encode(ok ? 'y\n' : 'n\n');
    write(wfd, msg.buffer, 0, msg.length);
  };

  const drain = async () => {
    seek(fd, offset, 0);
    for(;;) {
      const n = read(fd, buf.buffer, 0, buf.length);
      if(n <= 0) break;
      offset += n;
      pending += toString(buf.buffer.slice(0, n));
    }
  };

  let output = '';
  const take = async () => {
    await drain();
    for(let nl; (nl = pending.indexOf('\n')) >= 0; ) {
      const line = pending.slice(0, nl);
      pending = pending.slice(nl + 1);
      if(line.startsWith(MARK)) await answer(line.slice(1));
      else {
        output += line + '\n';
        onOutput?.(line + '\n');
      }
    }
  };

  for(;;) {
    await take();

    if(!stopped && isStopped?.()) {
      stopped = true;
      for(const target of [-pid, pid]) {
        try {
          kill(target, 9);
        } catch(e) {}
      }
    }

    if(!timedOut && Date.now() > deadline) {
      timedOut = true;
      try {
        kill(pid, 9);
      } catch(e) {}
    }

    const [rpid, st] = waitpid(pid, timedOut ? 0 : WNOHANG);
    if(rpid === pid) {
      status = exitCode(st);
      break;
    }
    await new Promise(r => setTimeout(r, POLL_MS));
  }

  await take();
  output += pending;
  if(pending) onOutput?.(pending);
  hangUp();
  close(fd);
  if(output.length > MAX_OUTPUT) output = output.slice(0, MAX_OUTPUT) + '\n... (truncated)';
  if(timedOut) output += `\n... (timed out after ${timeoutMs}ms, process killed)`;
  return { output, status, rejected, stopped };
}
