/**
 * shell-trace: what a shish trace (SHISH_TRACE, doc/debug-output.md in the shish repo) says about one run.
 *
 * ```js
 * const r = analyzeTrace(text);    // text: lines `[pid:depth t=SEC.USEC] module.event(k=v, ...)`
 * r.missing    // [{ name: 'nosuch', loc: '<string>:1:9', how: 'lookup' }]
 * r.cmds[0]    // { kind: 'program', name: 'sleep', ms: 201.9, status: 0, loc: '<string>:1:19', at: 0.6 }
 * ```
 *
 * Lines that do not parse are skipped (concurrent writes can interleave on a pipe). Pure: no I/O.
 *
 *   string  text  the trace
 *   object  opts  top: entries of `slow` (default 5), timeline: entries of `timeline` (default 12)
 *
 *   returns  { events, wall (s|null), missing, unsupported, failed, cmds, slow, timeline, forks, procs }
 */

const LINE = /^\[(\d+):(\d+)(?: t=(\d+\.\d+))?\] ([\w.]+)(\(| =>| \{)?(.*)$/;
const KIND = { H_BUILTIN: 'builtin', H_FUNCTION: 'function', H_PROGRAM: 'program' };

/* one line as { pid, depth, t, ev, body }, or null */
export function parseLine(line) {
  const m = LINE.exec(line);
  return m ? { pid: +m[1], depth: +m[2], t: m[3] === undefined ? null : +m[3], ev: m[4], body: m[6] } : null;
}

/**
 * the value of key in a payload: `str(' name="ls", status=2', 'name')` is `ls`; a quoted string loses its quotes,
 * a [..] list stays text, anything else ends at `,` or `)`; null when the key is absent
 */
export function field(body, key) {
  const m = new RegExp(`(?:^|[ ,(])${key}=`).exec(body);
  if(!m) return null;

  const r = body.slice(m.index + m[0].length);
  if(r[0] === '"') {
    let i = 1;
    while(i < r.length && r[i] !== '"') i += r[i] === '\\' ? 2 : 1;
    return r.slice(1, i);
  }
  if(r[0] === '[') {
    const i = r.indexOf(']');
    return i < 0 ? r : r.slice(0, i + 1);
  }
  return r.replace(/[,)].*$/, '');
}

const num = v => (v === null || v === '' || Number.isNaN(+v) ? null : +v);
const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

export function analyzeTrace(text, { top = 5, timeline = 12 } = {}) {
  const missing = [];
  const unsupported = [];
  const failed = [];
  const cmds = [];
  const open = new Map(); /* pid -> [open command] */
  const loc = new Map(); /* pid -> source location of the simple command being run */
  const last = new Map(); /* pid -> time of its last event */
  const seen = new Set();
  let events = 0;
  let forks = 0;
  let t0 = null;
  let t1 = null;

  const once = (list, o) => {
    const key = JSON.stringify(o);
    if(!seen.has(key)) {
      seen.add(key);
      list.push(o);
    }
  };

  /* closes the newest open command of pid for which `match` is true */
  const close = (pid, t, status, match) => {
    const stack = open.get(pid) ?? [];

    for(let i = stack.length - 1; i >= 0; i--)
      if(match(stack[i])) {
        const [c] = stack.splice(i, 1);
        c.ms = t !== null && c.t !== null ? round((t - c.t) * 1000) : null;
        c.status = status;
        cmds.push(c);
        return;
      }
  };

  for(const raw of String(text ?? '').split('\n')) {
    const e = parseLine(raw);
    if(!e) continue;

    events++;
    if(e.t !== null) {
      t0 ??= e.t;
      t1 = e.t;
      last.set(e.pid, e.t);
    }

    const at = e.t === null || t0 === null ? null : round(e.t - t0, 6);

    if(e.ev === 'eval.simple_command') loc.set(e.pid, field(e.body, 'loc'));
    else if(e.ev === 'exec.lookup') {
      const name = field(e.body, 'name');
      if(KIND[field(e.body, 'kind')] === 'program' && field(e.body, 'path') === 'NULL' && num(field(e.body, 'errno')) > 0) once(missing, { name, loc: loc.get(e.pid) ?? null, how: 'lookup', errno: num(field(e.body, 'errno')) });
    } else if(e.ev === 'exec.program.execve_failed') once(missing, { name: field(e.body, 'path'), loc: loc.get(e.pid) ?? null, how: 'execve', errno: num(field(e.body, 'errno')) });
    else if(e.ev === 'exec.program.fork_failed') once(failed, { what: 'fork', path: field(e.body, 'path'), errno: num(field(e.body, 'errno')) });
    else if(e.ev === 'expand.arith.unsupported') once(unsupported, { event: e.ev, detail: field(e.body, 'kind'), loc: loc.get(e.pid) ?? null });
    else if(e.ev === 'parse.expect_failed') once(unsupported, { event: e.ev, detail: field(e.body, 'discarded'), loc: loc.get(e.pid) ?? null });
    else if(e.ev === 'sh.forked') forks++;
    else if(e.ev === 'exec.command') {
      const kind = KIND[field(e.body, 'kind')] ?? 'program';
      const stack = open.get(e.pid) ?? [];
      stack.push({ kind, name: field(e.body, 'name'), path: field(e.body, 'path'), argv: field(e.body, 'argv'), loc: loc.get(e.pid) ?? null, t: e.t, at, pid: e.pid });
      open.set(e.pid, stack);
    } else if(e.ev === 'builtin.status') close(e.pid, e.t, num(field(e.body, 'status')), c => c.kind === 'builtin' && c.name === field(e.body, 'name'));
    else if(e.ev === 'exec.function.return') close(e.pid, e.t, num(field(e.body, 'status')), c => c.kind === 'function' && c.name === field(e.body, 'name'));
    else if(e.ev === 'exec.program.status') close(e.pid, e.t, num(field(e.body, 'exit')), c => c.kind === 'program' && c.path === field(e.body, 'path'));
  }

  /* what is still open ended with its process (exec without a fork, a killed run): up to the pid's last event */
  for(const [pid, stack] of open)
    for(const c of stack) {
      const end = last.get(pid) ?? null;
      c.ms = end !== null && c.t !== null ? round((end - c.t) * 1000) : null;
      c.status = null;
      cmds.push(c);
    }

  const out = cmds
    .map(({ t, path, ...c }) => c)
    .sort((x, y) => (x.at ?? 0) - (y.at ?? 0));
  const slow = [...out].filter(c => c.ms !== null).sort((x, y) => y.ms - x.ms).slice(0, top);
  const wall = t0 === null ? null : round(t1 - t0, 6);

  return {
    events,
    wall,
    missing,
    unsupported,
    failed,
    cmds: out,
    slow,
    timeline: [...slow].slice(0, timeline).sort((x, y) => (x.at ?? 0) - (y.at ?? 0)),
    forks,
    procs: new Set([...last.keys()]).size,
  };
}

/** the part of an analysis that goes into a shell.jsonl row (no full command list) */
export function traceSummary(a) {
  return { events: a.events, wall: a.wall, forks: a.forks, procs: a.procs, ncmds: a.cmds.length, missing: a.missing, unsupported: a.unsupported, failed: a.failed, slow: a.slow };
}

/**
 * a bar per command, scaled to the run: `+0.139s  ####............ 201.9 ms  sleep 0.2`
 *
 *   returns  the lines, [] when there is no timing
 */
export function timingDiagram(a, width = 24) {
  const cs = a.timeline.filter(c => c.ms !== null && c.at !== null);
  if(!cs.length || !a.wall) return [];

  return cs.map(c => {
    const from = Math.min(width - 1, Math.floor((c.at / a.wall) * width));
    const len = Math.max(1, Math.round(((c.ms / 1000) / a.wall) * width));
    const bar = '.'.repeat(from) + '#'.repeat(Math.min(len, width - from));
    const label = c.argv ? c.argv.replace(/^\[|\]$/g, '').replace(/", "/g, ' ').replace(/"/g, '') : c.name;

    return `+${c.at.toFixed(3)}s  ${bar.padEnd(width, '.')} ${String(c.ms).padStart(8)} ms  ${label}`;
  });
}
