/* test-clear-watermark.js: /clear resets the live counters, not the records */
import { Agent } from '../lib/agent/agent.js';
import { changes } from '../lib/agent/state.js';
import { cmdClear, cmdReset } from '../lib/commands/session.js';
import { runtime } from '../lib/session/runtime.js';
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

/* /clear empties the list behind the changes pane (Alt-1) */
runtime.agent = Object.assign(new Agent(), { messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], baseMessageCount: 1 });
runtime.saveSession = () => {};
changes.push({ title: 'write_file a.js', diff: '+x', at: Date.now() });
await cmdClear('/clear');
check('changes cleared', changes.length === 0);

/* and so does /reset */
changes.push({ title: 'write_file b.js', diff: '+y', at: Date.now() });
await cmdReset('/reset');
check('changes reset', changes.length === 0);

console.log('test-clear-watermark: ok');
