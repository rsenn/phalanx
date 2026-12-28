#!/usr/bin/env qjsm
/**
 * perf-stalls: samples the running sessions with perf in slices and keeps only the slices in which one of them
 * stalled (a row of kind `stall` in lag.jsonl). It reads the processes, it changes nothing in them.
 *
 *   qjsm tools/perf-stalls.js [--slice SEC] [--hours N] [--keep N] [--min-lag MS] [--dir DIR]
 *
 * --slice SEC   length of one perf recording (300); new and restarted sessions join at the next one
 * --hours N     stop after this long (24)
 * --keep N      stop after this many kept slices (20)
 * --min-lag MS  the shortest stall that keeps a slice (400)
 * --dir DIR     output (~/.cache/phalanx/perf-stalls)
 *
 * A kept slice is DIR/<time>.data and <time>.txt: each stall with the functions sampled during it.
 * In the background: `setsid nohup qjsm tools/perf-stalls.js > log 2>&1 &`, stop with `kill -- -PID`.
 */
import { getenv, loadFile, open, popen, exit } from 'std';
import { exec, mkdir, now, readdir, remove, sleep } from 'os';
import { isSession, perfWindow, stallsIn } from '../lib/perf-stalls.js';

const args = scriptArgs.slice(1);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? dflt : args[i + 1];
};

const cache = `${getenv('HOME')}/.cache/phalanx`;
const dir = opt('dir', `${cache}/perf-stalls`);
const slice = +opt('slice', 300);
const hours = +opt('hours', 24);
const keep = +opt('keep', 20);
const minLag = +opt('min-lag', 400);

if(![slice, hours, keep].every(n => n > 0) || !(minLag >= 0)) {
  console.log('perf-stalls: --slice, --hours and --keep take a number above 0, --min-lag one of 0 or more');
  exit(1);
}

mkdir(dir, 0o700);

const sessions = () => readdir('/proc')[0].filter(n => /^\d+$/.test(n) && isSession(loadFile(`/proc/${n}/cmdline`))).map(Number);

/* the functions sampled in one stall */
function report(data, row, offset) {
  const p = popen(`perf report -i '${data}' --time ${perfWindow(row, offset)} --pid ${row.pid} --no-children -F overhead,dso,sym -g none 2>/dev/null | head -40`, 'r');
  const text = p.readAsString();

  p.close();
  return text;
}

const until = Date.now() + hours * 3600e3;
let kept = 0;

while(Date.now() < until && kept < keep) {
  const pids = sessions();

  if(!pids.length) {
    sleep(slice * 1000);
    continue;
  }

  const from = Date.now();
  const offset = from - now();
  const name = new Date(from).toISOString().slice(0, 19).replace(/:/g, '-');
  const data = `${dir}/${name}.data`;
  const status = exec(['perf', 'record', '-q', '-g', '-F', '199', '-k', 'CLOCK_MONOTONIC', '-p', pids.join(','), '-o', data, '--', 'sleep', `${slice}`]);
  const rows = stallsIn(loadFile(`${cache}/lag.jsonl`), { pids, from, to: Date.now(), minLag });

  if(rows.length) {
    const out = open(`${dir}/${name}.txt`, 'w');

    for(const r of rows) out.puts(`stall ${r.lagMs} ms (cpu ${r.cpuMs} ms), pid ${r.pid} ${r.session}, phase ${r.phase}, perf --time ${perfWindow(r, offset)}\n${report(data, r, offset)}\n`);

    out.close();
    kept++;
    console.log(`${name}: kept, ${rows.length} stall(s), longest ${Math.max(...rows.map(r => r.lagMs))} ms`);
  } else remove(data);

  /* a perf that fails at once (rights, a process gone) must not spin */
  if(status !== 0) {
    console.log(`${name}: perf record ended with ${status}`);
    sleep(10000);
  }
}

console.log(`perf-stalls: done, ${kept} slice(s) kept in ${dir}`);
