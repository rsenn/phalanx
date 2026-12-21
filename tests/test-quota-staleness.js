/* test-quota-staleness.js: a preloaded quota snapshot older than the window is marked stale in the status bar */
import { quotaStale } from '../lib/gateway/quota-trend.js';
import { quotaMark } from '../lib/look.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-quota-staleness: ${what}`); process.exit(1); }
};
const now = 100 * 86400e3;

/* a fresh snapshot is not stale; 1 h + 1 ms is */
check('fresh', !quotaStale(now - 3600e3 + 1, now));
check('over an hour', quotaStale(now - 3600e3 - 1, now));
check('never taken', quotaStale(null, now));
check('custom window', !quotaStale(now - 3600e3, now, 2 * 3600e3));

/* the status bar marks a stale quota: a '~' after the window in the full form, brief leaves it out */
const q = { pct: 45, what: 'rpd', stale: true };
check('full form appends ~', quotaMark(q).includes('(45% rpd~)'));
check('brief form has no ~', quotaMark(q, true) === '\x1b[34m(45%)\x1b[0m');
check('not stale: no ~', !quotaMark({ pct: 45, what: 'rpd' }).includes('~'));

console.log('ok test-quota-staleness');
