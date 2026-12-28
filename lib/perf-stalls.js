/**
 * perf-stalls: which stall rows of lag.jsonl fall into a perf slice (tools/perf-stalls.js).
 *
 * ```js
 * stallsIn(text, { pids: [12], from, to, minLag: 400 });   // the rows of kind `stall`
 * perfWindow({ at: 5000, lagMs: 400 }, offset);            // '4.500000,5.100000' for perf --time
 * isSession('qjsm\0/usr/local/bin/phalanx\0--listen');     // true
 * sessionPids();                                          // [12, 40]
 * ```
 */
import { open } from 'std';
import { readdir } from 'os';

/* stall rows of the sampled processes that ran between `from` and `to` (wall clock, ms)
 *
 *   string  text    lag.jsonl
 *   object  filter  { pids, from, to, minLag }
 *
 *   returns  the rows, oldest first; a broken line is skipped
 */
export function stallsIn(text, { pids, from, to, minLag = 0 }) {
  const rows = [];

  for(const line of String(text ?? '').split('\n')) {
    let r;

    try {
      r = JSON.parse(line);
    } catch(e) {
      continue;
    }

    if(r?.kind === 'stall' && pids.includes(r.pid) && r.lagMs >= minLag && r.at - r.lagMs >= from && r.at <= to) rows.push(r);
  }

  return rows;
}

/* the stall of a row on perf's monotonic clock, 100 ms wider on both sides
 *
 *   object  row     { at, lagMs }, `at` is when the stall ended (wall clock, ms)
 *   number  offset  wall clock minus monotonic clock, ms
 *
 *   returns  'start,end' in seconds
 */
export const perfWindow = ({ at, lagMs }, offset) => [at - lagMs - 100, at + 100].map(t => ((t - offset) / 1000).toFixed(6)).join(',');

/** true for the command line (NUL separated) of a running session */
export const isSession = cmdline => /^(\S*\/)?qjsm\0(\S*\/)?(phalanx|repl\.js)\0/.test(String(cmdline ?? ''));

/* std.loadFile() reads nothing from /proc: the size of its files is 0 */
function cmdlineOf(pid) {
  const h = open(`/proc/${pid}/cmdline`, 'r');
  const text = h?.readAsString() ?? '';

  h?.close();
  return text;
}

/** the pids of the running processes whose command line `match` accepts */
export const sessionPids = (match = isSession) => readdir('/proc')[0].filter(n => /^\d+$/.test(n) && match(cmdlineOf(n))).map(Number);
