/* test-planner-live: lib/planner/live.js, and what a reviewer is told.
 *
 *   qjsm tests/test-planner-live.js
 */
import { exit } from 'std';
import { createLive } from '../lib/planner/live.js';
import { briefedIn, primedIn } from '../lib/planner/primed.js';
import { reviewerBriefing, callsOnce, CALLS, CALLS_AGAIN } from '../lib/planner/review-report.js';
import { parseAgent } from '../lib/planner/agent-options.js';

let failed = 0,
  checks = 0;
function eq(name, got, want) {
  checks++;
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
}

/* one look of the watch per step(): idle and the cursor due are given */
function watch() {
  const queued = [];
  let wake = null;
  const state = { idle: true, cursor: null },
    live = createLive({ idle: () => state.idle, due: async () => state.cursor, queue: () => queued.push(state.cursor), sleep: () => new Promise(resolve => (wake = resolve)) });
  const step = async (set = {}) => {
    Object.assign(state, set);
    const go = wake;
    wake = null;
    go?.();
    for(let i = 0; i < 10; i++) await null;
  };

  return { live, queued, step };
}

const w = watch();
w.live.set(true);
await w.step();
eq('nothing asked, nothing queued', w.queued, []);
await w.step({ cursor: 'c_2', idle: false });
eq('busy: not queued', w.queued, []);
await w.step({ idle: true });
await w.step();
eq('a cursor is queued once', w.queued, ['c_2']);
await w.step({ cursor: 'c_4' });
eq('the next reply is queued', w.queued, ['c_2', 'c_4']);
w.live.set(false);
await w.step({ cursor: 'c_6' });
eq('off: nothing more', [w.queued.length, w.live.on], [2, false]);

const messages = [
    { role: 'user', content: 'fix a.js', request: 'fix a.js' },
    { role: 'assistant', content: 'fixed a.js' },
  ],
  told = reviewerBriefing({ messages });
const chat = [{ role: 'user', content: 'You are the planner for a coding harness. …' }];

eq('the briefing carries the turns and the calls', [told.startsWith('» You are now the reviewer of this session\n'), told.includes('fix a.js'), told.includes(CALLS)], [true, true, true]);
eq('it replaces the planner rules', [primedIn(chat), primedIn([...chat, { role: 'user', content: told }])], [true, false]);
eq('a chat told so is not told again', [briefedIn(chat), briefedIn([...chat, { role: 'user', content: told }, { role: 'assistant', content: 'ok' }])], [false, true]);
eq('a later /review lists no calls again', callsOnce(`» Review\n${CALLS}`, [{ role: 'user', content: told }]), `» Review\n${CALLS_AGAIN}`);

eq('set live=on', parseAgent('set agent-1 live=on').values, { live: 'on' });
eq('set live=maybe', parseAgent('set live=maybe').ok, false);
eq('live= when opening', parseAgent('bridge:qwen live=on').values, { live: 'on' });
eq('replay new', [parseAgent('replay agent-1 new').text, parseAgent('replay new').id, parseAgent('replay new').text], ['new', null, 'new']);

console.log(failed ? `${failed} of ${checks} checks failed` : `test-planner-live: ok (${checks} checks)`);
exit(failed ? 1 : 0);
