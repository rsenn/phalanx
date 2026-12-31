/* test-events-trim: trimLogs keeps a repeated event once an hour */
import './own-cache.js';
import { loadFile, exit, open } from 'std';
import { appendEvent, eventsPath, readEvents, trimLogs } from '../lib/session/persist.js';

const now = Date.now();
const add = (ago, text) => appendEvent({ at: now - ago, kind: 'failover', level: 'warn', text });

add(3 * 3600e3, 'a');
add(3 * 3600e3 - 1000, 'a');
add(3 * 3600e3 - 2000, 'b');
add(60e3, 'a');
add(40 * 86400e3, 'old');
trimLogs(now);

const got = readEvents().map(e => e.text).join();
if(got !== 'a,b,a') {
  console.log(`test-events-trim: FAIL ${got}`);
  exit(1);
}
console.log('test-events-trim: ok');
