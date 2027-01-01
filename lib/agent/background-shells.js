/**
 * BackgroundShells: the registry of shell jobs, foreground and background, and their exit events.
 *
 * ```js
 * const sh = new BackgroundShells({ logDir: '/tmp/x/shells' });
 * const id = sh.start('make -j8', { cwd, approve: () => confirmRun('make -j8') });   // 'bg-1' at once
 * sh.list();                       // [{ id, kind, command, state, exitCode, pid, elapsedMs, logPath, ... }]
 * await sh.wait(id, { timeoutMs: 30000 });   // { id, state: 'exited', exitCode: 0, tail: [...], ... }
 * sh.stop(id);                     // SIGTERM to the group, SIGKILL after 2 s; state becomes 'killed'
 * sh.takeEvents();                 // [{ type: 'shell-exit', id, state, exitCode, tail, ... }], each once
 *
 * const fg = sh.beginFg('ls');     // a run_command the model waits for: shown in the list, stoppable
 * runCommand('ls', { onSpawn: fg.spawned, isStopped: fg.isStopped }).then(r => fg.end(r.status));
 * ```
 *
 * A job is `pending-approval` until its `approve()` answers yes (no process, no event), then `running`, then
 * `exited`, `killed` (a stop) or `failed` (declined, spawn error). Every background job that ends enqueues one
 * `shell-exit` event, whatever its state; foreground jobs enqueue none (the tool call carries the result).
 *
 * Output: the child writes the full log to `logPath`; a bounded tail (`tailBytes`) stays in memory for the TUI
 * and the events. This is not lib/agent/background-agents.js (sub-agents).
 */
import { close, kill, mkdir, open, read, remove, seek, setTimeout, clearTimeout, waitpid, write, WNOHANG, O_APPEND, O_CREAT, O_RDONLY, O_RDWR } from 'quickjs:os';
import { open as openStream } from 'std';
import { toString } from 'lws.so';
import { exitCode, spawnShell } from '../run-command.js';
import { recordShell } from '../shell-record.js';
import { harnessAvailable, runHarness } from './shell-ast.js';

const SIGTERM = 15;
const SIGKILL = 9;
const KILL_AFTER_MS = 2000;
const DAY_MS = 24 * 3600 * 1000;

const ACTIVE = new Set(['pending-approval', 'running']);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** mkdir -p */
function mkdirp(dir) {
  let path = '';

  for(const part of dir.split('/')) {
    path += `${part}/`;
    if(part) mkdir(path, 0o700);
  }
}

/** the last `n` lines of `text`, without a trailing empty line */
export function lastLines(text, n) {
  const lines = text.split('\n');
  if(lines.at(-1) === '') lines.pop();
  return lines.slice(-n);
}

/* what /proc says of a process: its start time tells a reused pid apart
 *
 *   returns  { state, start, status } (status as waitpid gives it), or null
 */
export function procStat(pid) {
  /* not loadFile: /proc files report size 0 */
  const file = openStream(`/proc/${pid}/stat`, 'r');
  if(!file) return null;

  const text = file.readAsString();
  file.close();

  /* the fields after the command, which may hold spaces: state is the 3rd */
  const f = text.slice(text.lastIndexOf(')') + 2).trim().split(' ');
  return { state: f[0], start: +f[19], status: +f[49] };
}

export class BackgroundShells {
  #jobs = new Map(); /* id -> job (see #make) */
  #seq = 0;
  #events = [];
  #eventSeq = 0;
  #logDir;
  #tailBytes;
  #tickMs;
  #tailLines;

  /** set by the wiring: called with each event as it is enqueued (the idle wake-up) */
  onEnqueue = null;
  /** set by "move to background and exit": the jobs outlive the process, the exit hook must not stop them */
  detached = false;

  constructor({ logDir = '/tmp/phalanx-shells', tailBytes = 32 * 1024, tickMs = 60, tailLines = 20 } = {}) {
    this.#logDir = logDir;
    this.#tailBytes = tailBytes;
    this.#tickMs = tickMs;
    this.#tailLines = tailLines;
  }

  setLogDir(dir) {
    this.#logDir = dir;
  }

  #make(kind, command, cwd) {
    const id = `${kind}-${++this.#seq}`;
    const job = {
      id,
      kind,
      command,
      cwd,
      startedAt: Date.now(),
      endedAt: 0,
      state: 'running',
      exitCode: null,
      pid: 0,
      logPath: null,
      reason: '',
      stopRequested: false,
      tail: '',
      readFd: -1,
      ownsReadFd: false,
      readOff: 0,
      logFd: -1,
      killAt: 0,
    };

    job.done = new Promise(res => (job.settle = res));
    job.gate = new Promise(res => (job.openGate = res)); /* resolves when the job leaves pending-approval */
    this.#jobs.set(id, job);
    return job;
  }

  /** the id for what a user typed: 'bg-3', '3', 'bg3' */
  resolveId(text) {
    const t = String(text ?? '').trim();
    if(this.#jobs.has(t)) return t;

    const n = /(\d+)$/.exec(t)?.[1];
    return [...this.#jobs.keys()].find(id => id.endsWith(`-${n}`)) ?? null;
  }

  /**
   * starts a background job and returns its id at once
   *
   *   string    command     the script
   *   object    opts        cwd; approve() async, true to run (the job waits in pending-approval);
   *                         confirmAst(info, payload) given: runs through shish --ast-harness when it exists
   */
  start(command, { cwd = '.', approve, confirmAst } = {}) {
    const job = this.#make('bg', command, cwd);
    job.logPath = `${this.#logDir}/${job.id}-${job.startedAt}.log`;
    if(approve) job.state = 'pending-approval';
    else job.openGate();

    this.#drive(job, { approve, confirmAst }).catch(e => this.#finish(job, 'failed', null, `internal error: ${e?.message ?? e}`));
    return job.id;
  }

  /**
   * registers a run_command the model waits for
   *
   *   returns  { id, spawned(pid, fd), isStopped(), end(status, stopped) }
   */
  beginFg(command, cwd = '.') {
    const job = this.#make('fg', command, cwd);

    return {
      id: job.id,
      spawned: (pid, fd) => {
        job.logPath = `${this.#logDir}/${job.id}-${job.startedAt}.log`;
        job.pid = pid;
        job.readFd = fd;
        this.#pumpLoop(job);
      },
      isStopped: () => job.stopRequested,
      end: (status, stopped = false) => this.#finish(job, stopped || job.stopRequested ? 'killed' : status === null || status === undefined ? 'failed' : 'exited', status),
    };
  }

  async #drive(job, { approve, confirmAst }) {
    if(approve) {
      const ok = await approve();
      job.openGate();
      if(job.state !== 'pending-approval') return; /* stopped while it waited */
      if(!ok) return void this.#finish(job, 'failed', null, 'declined by the user, not run');
      job.state = 'running';
    }

    mkdirp(this.#logDir);
    job.logFd = open(job.logPath, O_RDWR | O_CREAT | O_APPEND, 0o600);
    if(job.logFd < 0) return void this.#finish(job, 'failed', null, `cannot create ${job.logPath}`);

    if(confirmAst && harnessAvailable()) return void (await this.#driveHarness(job, confirmAst));

    job.readFd = open(job.logPath, O_RDONLY);
    job.ownsReadFd = true;
    job.pid = spawnShell(job.command, { cwd: job.cwd, fd: job.logFd });
    close(job.logFd);
    job.logFd = -1;
    if(job.pid < 0) return void this.#finish(job, 'failed', null, `cannot start the shell (${job.pid})`);

    this.#pumpLoop(job);

    for(;;) {
      this.#escalate(job);

      const [rpid, st] = waitpid(job.pid, WNOHANG);
      if(rpid === job.pid) return void this.#finish(job, job.stopRequested ? 'killed' : 'exited', exitCode(st));

      await sleep(this.#tickMs);
    }
  }

  /* through shish --ast-harness: its output reaches us as it arrives and is written to the log here */
  async #driveHarness(job, confirmAst) {
    const confirm = async (info, payload) => {
      job.state = 'pending-approval';

      try {
        return await confirmAst(info, payload);
      } finally {
        if(ACTIVE.has(job.state)) job.state = 'running';
      }
    };

    job.raw = `${job.logPath}.out`;

    const r = await runHarness(job.command, {
      cwd: job.cwd,
      timeoutMs: DAY_MS,
      confirm,
      group: true,
      capture: job.raw,
      onSpawn: (pid, hangUp) => ((job.pid = pid), (job.hangUp = hangUp)),
      onOutput: text => this.#teeLog(job, text),
      isStopped: () => job.stopRequested,
    });

    if(!this.detached) remove(job.raw);
    if(r.rejected) this.#finish(job, 'failed', r.status, 'rejected at the shell contract, not run');
    else this.#finish(job, job.stopRequested ? 'killed' : 'exited', r.status);
  }

  /* the log file is written by us (harness mode) */
  #teeLog(job, text) {
    const bytes = new TextEncoder().encode(text);
    if(job.logFd >= 0) write(job.logFd, bytes.buffer, 0, bytes.length);
    this.#tailAdd(job, text);
  }

  #tailAdd(job, text) {
    job.tail += text;

    if(job.tail.length > this.#tailBytes) {
      const cut = job.tail.slice(-this.#tailBytes);
      const nl = cut.indexOf('\n');
      job.tail = nl >= 0 && nl < cut.length - 1 ? cut.slice(nl + 1) : cut;
    }
  }

  /* reads what the child appended since the last time (a lossy decode: output may be binary) */
  #pump(job) {
    if(job.readFd < 0) return;

    seek(job.readFd, job.readOff, 0);
    const buf = new Uint8Array(16384);
    const chunks = [];

    for(;;) {
      const n = read(job.readFd, buf.buffer, 0, buf.length);
      if(n <= 0) break;

      chunks.push(buf.slice(0, n));
      job.readOff += n;
    }

    if(!chunks.length) return;

    const all = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
    let at = 0;
    for(const c of chunks) (all.set(c, at), (at += c.length));
    this.#tailAdd(job, toString(all.buffer, true));
    /* a foreground job's own file goes when it ends: copy it to the log */
    if(job.kind === 'fg') this.#copyLog(job, all);
  }

  #copyLog(job, bytes) {
    if(job.logFd < 0) {
      mkdirp(this.#logDir);
      job.logFd = open(job.logPath, O_RDWR | O_CREAT | O_APPEND, 0o600);
    }
    if(job.logFd >= 0) write(job.logFd, bytes.buffer, 0, bytes.length);
  }

  async #pumpLoop(job) {
    while(ACTIVE.has(job.state)) {
      this.#pump(job);
      await sleep(this.#tickMs);
    }
  }

  /* SIGTERM first, SIGKILL when the group is still there after KILL_AFTER_MS */
  #escalate(job) {
    if(job.killAt && Date.now() > job.killAt) {
      job.killAt = 0;
      this.#signal(job, SIGKILL);
    }
  }

  #signal(job, sig) {
    if(job.pid <= 0) return;

    for(const target of [-job.pid, job.pid]) {
      try {
        kill(target, sig);
      } catch(e) {
        /* gone already */
      }
    }
  }

  #finish(job, state, code, reason = '') {
    if(!ACTIVE.has(job.state)) return;

    job.state = state;
    job.exitCode = code ?? null;
    job.reason = reason;
    job.endedAt = Date.now();
    this.#pump(job);

    if(job.ownsReadFd && job.readFd >= 0) close(job.readFd);
    if(job.logFd >= 0) close(job.logFd);
    job.readFd = job.logFd = -1;
    job.openGate();
    job.settle();

    if(job.kind !== 'bg') return void this.#trimFg();

    recordShell({ tool: 'run_command', command: job.command, output: job.tail, status: job.exitCode ?? (state === 'exited' ? 0 : 1), root: job.cwd });

    const ev = { type: 'shell-exit', seq: ++this.#eventSeq, id: job.id, kind: job.kind, command: job.command, exitCode: job.exitCode, state, elapsedMs: job.endedAt - job.startedAt, logPath: job.logPath, tail: lastLines(job.tail, this.#tailLines), reason, delivered: false };
    this.#events.push(ev);
    this.onEnqueue?.(ev);
  }

  /* the ended foreground jobs are kept for a while in the list, the last 10 */
  #trimFg() {
    const ended = [...this.#jobs.values()].filter(j => j.kind === 'fg' && !ACTIVE.has(j.state));
    for(const j of ended.slice(0, Math.max(0, ended.length - 10))) {
      if(j.logPath) remove(j.logPath);
      this.#jobs.delete(j.id);
    }
  }

  /**
   * asks a job to end; true when it was active
   * (a job in pending-approval ends at once, one that runs gets SIGTERM and then SIGKILL)
   */
  stop(id) {
    const job = this.#jobs.get(this.resolveId(id));
    if(!job || !ACTIVE.has(job.state)) return false;

    job.stopRequested = true;

    if(job.state === 'pending-approval' && job.pid <= 0 && job.logFd < 0 && job.readFd < 0) this.#finish(job, 'killed', null, 'stopped before it ran');
    else if(job.kind === 'bg' && job.pid > 0) {
      this.#signal(job, SIGTERM);
      job.killAt = Date.now() + KILL_AFTER_MS;
    }

    return true;
  }

  /** stops every active job; the ids */
  stopAll() {
    return this.active().filter(j => this.stop(j.id)).map(j => j.id);
  }

  /**
   * "move to background and exit": foreground jobs end (nothing could take their output), background jobs are left
   * running, the exit hook leaves them alone; returns the background jobs that go on
   */
  detach() {
    for(const j of this.active('fg')) this.stop(j.id);

    this.detached = true;

    /* nothing tees a harness run from here on: what it writes is its log */
    for(const { id } of this.active('bg')) {
      const job = this.#jobs.get(id);
      if(job.raw) job.logPath = job.raw;
    }

    return this.active('bg');
  }

  /**
   * detach() for a restart: what the next process needs to follow the jobs
   * that run; those not yet started are stopped
   */
  handover() {
    for(const j of this.active('bg')) if(j.pid <= 0) this.stop(j.id);

    return this.detach()
      .filter(j => j.pid > 0)
      .map(({ id, command, cwd, pid, startedAt, logPath }) => {
        this.#jobs.get(id).hangUp?.();
        return { id, command, cwd, pid, startedAt, logPath, start: procStat(pid)?.start ?? 0 };
      });
  }

  /* takes up the jobs handover() listed */
  adopt(list = []) {
    for(const { id, command, cwd, pid, startedAt, logPath, start } of list) {
      const n = +/\d+$/.exec(id)[0];

      this.#seq = n - 1;
      const job = this.#make('bg', command, cwd);

      this.#seq = Math.max(n, ...list.map(j => +/\d+$/.exec(j.id)[0]));
      Object.assign(job, { pid, startedAt, logPath, readFd: open(logPath, O_RDONLY), ownsReadFd: true });
      job.openGate();
      this.#pumpLoop(job);
      this.#follow(job, start);
    }
  }

  /* waits for a process that is not our child */
  async #follow(job, start) {
    for(;;) {
      this.#escalate(job);

      const p = procStat(job.pid);
      const same = p && p.start === start;

      if(!same || p.state === 'Z') {
        const code = same ? exitCode(p.status) : null;
        return void this.#finish(job, job.stopRequested ? 'killed' : 'exited', code, same ? '' : 'its exit code is not known');
      }

      await sleep(this.#tickMs);
    }
  }

  /** SIGKILL to every active job at once (the process is going away); the ids */
  killAll() {
    const live = this.active();

    for(const j of live) {
      const job = this.#jobs.get(j.id);
      job.stopRequested = true;
      this.#signal(job, SIGKILL);
    }

    return live.map(j => j.id);
  }

  /** a snapshot of one job (no live fields) */
  #row(job) {
    return {
      id: job.id,
      kind: job.kind,
      command: job.command,
      cwd: job.cwd,
      state: job.state,
      exitCode: job.exitCode,
      pid: job.pid,
      startedAt: job.startedAt,
      elapsedMs: (job.endedAt || Date.now()) - job.startedAt,
      logPath: job.logPath,
      reason: job.reason,
      tailBuffer: job.tail,
    };
  }

  list() {
    return [...this.#jobs.values()].map(j => this.#row(j));
  }

  get(id) {
    const job = this.#jobs.get(this.resolveId(id));
    return job ? this.#row(job) : undefined;
  }

  /** resolves when the job is out of pending-approval: running, or already over (declined, stopped) */
  approved(id) {
    return this.#jobs.get(this.resolveId(id))?.gate ?? Promise.resolve();
  }

  /** the jobs still pending approval or running, optionally of one kind */
  active(kind) {
    return this.list().filter(j => ACTIVE.has(j.state) && (!kind || j.kind === kind));
  }

  /**
   * what a job wrote: the whole log from disk (at most `bytes` from the end), the memory tail for a foreground job
   *
   *   returns  the text, undefined for an unknown id
   */
  logs(id, bytes = 256 * 1024) {
    const job = this.#jobs.get(this.resolveId(id));
    if(!job) return undefined;
    if(!job.logPath) return job.tail;

    const fd = open(job.logPath, O_RDONLY);
    if(fd < 0) return job.tail;

    try {
      const size = seek(fd, 0, 2);
      const from = Math.max(0, size - bytes);
      const buf = new Uint8Array(size - from);

      seek(fd, from, 0);
      let got = 0;
      while(got < buf.length) {
        const n = read(fd, buf.buffer, got, buf.length - got);
        if(n <= 0) break;
        got += n;
      }

      return toString(buf.buffer.slice(0, got), true);
    } finally {
      close(fd);
    }
  }

  /** the row a wait or an event shows: id, command, state, exitCode, elapsedMs, logPath, tail (lines) */
  summary(id) {
    const job = this.#jobs.get(this.resolveId(id));
    if(!job) return undefined;

    const { id: i, command, state, exitCode: code, elapsedMs, logPath, reason } = this.#row(job);
    return { id: i, command, state, exitCode: code, elapsedMs, logPath, reason, tail: lastLines(job.tail, this.#tailLines) };
  }

  /**
   * waits for jobs to end, without blocking the loop: other jobs go on, their events still queue
   *
   *   Array   ids        job ids, omitted = every background job that is active now
   *   object  opts       timeoutMs: give up after this long (default none); ack: false leaves the events queued;
 *                      isStopped(): polled, true ends the wait like a timeout (the user's Esc ×3 or /stop)
   *
   *   returns  one summary per id; a job still running at the timeout has timedOut: true. An event already
   *            queued for a job returned here is marked delivered: the model has its result.
   */
  async wait(ids, { timeoutMs = 0, ack = true, isStopped } = {}) {
    const list = (ids?.length ? ids.map(i => this.resolveId(i) ?? String(i)) : this.active('bg').map(j => j.id)).filter((id, k, a) => a.indexOf(id) === k);
    const out = [];
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;

    for(const id of list) {
      const job = this.#jobs.get(id);

      if(!job) {
        out.push({ id, state: 'unknown', exitCode: null, tail: [], timedOut: false });
        continue;
      }

      let timer;
      let poll;
      let timedOut = false;

      if(ACTIVE.has(job.state)) {
        const left = deadline ? Math.max(0, deadline - Date.now()) : 0;
        const stop = deadline ? new Promise(res => (timer = setTimeout(() => ((timedOut = true), res()), left))) : new Promise(() => {});
        const halt = isStopped
          ? new Promise(res => {
              const look = () => (isStopped() ? ((timedOut = true), res()) : (poll = setTimeout(look, 150)));
              look();
            })
          : new Promise(() => {});

        await Promise.race([job.done, stop, halt]);
        if(timer !== undefined) clearTimeout(timer);
        if(poll !== undefined) clearTimeout(poll);
      }

      const s = this.summary(id);
      if(ack && (!timedOut || !ACTIVE.has(job.state))) this.#ack(id);
      out.push({ ...s, timedOut: timedOut && ACTIVE.has(job.state) });
    }

    return out;
  }

  /** resolves when every active job has ended */
  waitAll(opts) {
    return this.wait(undefined, opts);
  }

  #ack(id) {
    for(const ev of this.#events) if(ev.id === id) ev.delivered = true;
  }

  /** the exit events not delivered yet, in exit order; each comes back once */
  takeEvents() {
    const out = this.#events.filter(e => !e.delivered);
    for(const e of out) e.delivered = true;
    return out;
  }

  pendingEvents() {
    return this.#events.filter(e => !e.delivered).length;
  }

  /** forgets the jobs that ended (their logs stay on disk); how many */
  prune() {
    let n = 0;

    for(const [id, j] of this.#jobs)
      if(!ACTIVE.has(j.state)) {
        this.#jobs.delete(id);
        n++;
      }

    this.#events = this.#events.filter(e => !e.delivered);
    return n;
  }
}
