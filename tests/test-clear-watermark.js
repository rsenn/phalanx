/* test-clear-watermark.js: /clear resets the live counters, not the records */
import { UsageStats } from '../lib/session/usage-stats.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-clear-watermark: ${what}`);
};

const s = new UsageStats();
s.add({ usage: { total: 10 } });
s.add({ usage: { total: 5 } });
check('live before clear', s.totals(s.live()).requests === 2);
s.markCleared();
check('live after clear', s.totals(s.live()).requests === 0 && s.totals(s.live()).total === 0);
s.add({ usage: { total: 7 } });
check('live counts since clear', s.totals(s.live()).requests === 1 && s.totals(s.live()).total === 7);
check('full records intact', s.totals().requests === 3 && s.totals().total === 22);
