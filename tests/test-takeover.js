/* test-takeover.js: when a discovered model is better, and how its first step is read */
import { betterReason, stepText, considerTakeover } from '../lib/failover/takeover.js';
import { runtime } from '../lib/session/runtime.js';
import * as std from 'std';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-takeover: ${what}`);
};

check('stronger tier wins', /stronger/.test(betterReason({ strength: { cand: 2, cur: 5 }, probeMs: 5000, currentMs: 1000 })));
check('weaker tier never', betterReason({ strength: { cand: 6, cur: 5 }, probeMs: 100, currentMs: 9000 }) === null);
check('same tier, twice as fast', /faster/.test(betterReason({ strength: { cand: 5, cur: 5 }, probeMs: 2000, currentMs: 6000 })));
check('same tier, not fast enough', betterReason({ strength: { cand: 5, cur: 5 }, probeMs: 2000, currentMs: 3500 }) === null);
check('same tier, current already quick', betterReason({ strength: { cand: 5, cur: 5 }, probeMs: 100, currentMs: 3000 }) === null);
check('unknown both, speed counts', /faster/.test(betterReason({ strength: { cand: 9, cur: 9 }, probeMs: 1000, currentMs: 8000 })));
check('tool call is a step', stepText({ toolCalls: [{ name: 'read_file', args: { path: 'a.js' } }] }) === 'read_file({"path":"a.js"})');
check('text is a step', stepText({ content: 'I will read lib/tui/tui.js and then change the kind tags.' }).startsWith('I will read'));
check('short text is no step', stepText({ content: 'ok' }) === null);
check('nothing is no step', stepText({}) === null);
/* --no-failover: an idle probe that finds a better model says nothing (no top-level await under qjsm) */
(async () => {
  const lines = [];
  const log = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  Object.assign(runtime, { agent: { stats: { last: () => ({ model: 'cur', ms: 9000 }) } }, availability: null, repl: { busy: false }, takeover: { busy: false, declined: new Map() } });
  const r = { ok: true, toolOk: true, latencyMs: 100 };
  try {
    runtime.opts = { model: 'cur', noFailover: true };
    await considerTakeover('cand', r);
    const quiet = lines.length;
    runtime.opts = { model: 'cur' };
    await considerTakeover('cand', r);
    console.log = log;
    check('no-failover: no suggestion', quiet === 0);
    check('without it the suggestion shows', lines.length > 0);
    console.log('test-takeover: ok');
  } catch(e) {
    console.log = log;
    console.log(String(e.message ?? e));
    std.exit(1);
  }
})();
