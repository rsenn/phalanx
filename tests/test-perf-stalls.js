/* test-perf-stalls: which stall rows keep a perf slice, their window on perf's clock, which processes are sampled */
import { getpid } from 'os';
import { isSession, perfWindow, sessionPids, stallsIn } from '../lib/perf-stalls.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-perf-stalls: ${what}`);
};

const row = (over = {}) => JSON.stringify({ at: 10000, kind: 'stall', lagMs: 500, pid: 7, ...over });
const text = [row(), row({ pid: 8 }), row({ lagMs: 200 }), row({ kind: 'slow' }), row({ at: 30000 }), row({ at: 5200 }), 'not json', ''].join('\n');
const got = stallsIn(text, { pids: [7], from: 5000, to: 20000, minLag: 400 });

check('only a long enough stall of a sampled process inside the slice', got.length === 1 && got[0].at === 10000);
check('the window is on the monotonic clock', perfWindow({ at: 10000, lagMs: 500 }, 4000) === '5.400000,6.100000');
check('a session', isSession('qjsm\0/usr/local/bin/phalanx\0--listen\0') && isSession('/usr/local/bin/qjsm\0repl.js\0'));
check('not ctl or the web server', !isSession('qjsm\0ctl.js\0-s\0x\0watch\0') && !isSession('/usr/local/bin/qjsm\0/usr/local/share/phalanx/web/server.js\0'));

check('a running process is found by its command line', sessionPids(c => c.includes('test-perf-stalls')).includes(getpid()));

console.log('test-perf-stalls: ok');
