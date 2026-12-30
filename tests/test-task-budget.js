/* test-task-budget.js: a task's requests and tokens are counted over its turns, the loop asks at the budget, and a
 * turn that keeps changing files goes past the round cap */
import * as std from 'std';
import { exit, setenv } from 'std';
import { exec } from 'os';

const dir = `/mnt/data/tmp/phalanx-taskbudget-${Date.now()}`;
exec(['mkdir', '-p', `${dir}/cache`, `${dir}/proj`]);
setenv('XDG_CACHE_HOME', `${dir}/cache`);

const { runtime } = await import('../lib/session/runtime.js');
const { UsageStats } = await import('../lib/session/usage-stats.js');
const { runToolLoop } = await import('../lib/agent/tool-loop.js');
const { spend, overBudget, allow } = await import('../lib/agent/task-budget.js');

let failed = 0;
const check = (what, ok) => {
  if(ok) return;
  failed++;
  print(`FAIL test-task-budget: ${what}`);
};

/* the counting */
const task = { startedAt: Date.now() },
  lim = name => ({ taskRequests: 10, taskTokens: 1000 })[name];

spend(task, { requests: 5, total: 500 });
check('the first call only notes the totals', task.used.requests === 0 && task.used.tokens === 0);
spend(task, { requests: 9, total: 900 });
check('the growth is added', task.used.requests === 4 && task.used.tokens === 400);
spend(task, { requests: 1, total: 100 });
check('a new process adds nothing', task.used.requests === 4 && task.used.tokens === 400);
spend(task, { requests: 2, total: 700 });
check('and counts from there', task.used.requests === 5 && task.used.tokens === 1000);
check('over: tokens', /task budget reached: 5 of 10 requests, 1\.?0?k of 1\.?0?k tokens/.test(overBudget(task, lim)));
allow(task);
check('allowed: inside again', overBudget(task, lim) === '');
check('0 switches it off', overBudget({ startedAt: 0, used: { requests: 1e6, tokens: 1e9, allowances: 1 } }, () => 0) === '');

/* the loop */
runtime.statsRef = new UsageStats();
runtime.usageSession = 'taskbudget-test';
runtime.usageProvider = 'fake';
runtime.stopRequested = false;

let requests = 0,
  last = 0,
  kind = 'edit',
  asked = [],
  answer = 1,
  turn = 0;
const client = {
  model: 'fake-model',
  baseUrl: 'http://fake:1/v1',
  abort() {},
  async chat() {
    requests++;
    const meta = { model: 'fake-model', requested: 'fake-model', routedVia: 'fakeplatform/fake-model', ms: 10, usage: { prompt: 100, completion: 5, total: 105 } };
    runtime.statsRef.add(meta);
    if(requests > last) return { content: 'done: see the files.', toolCalls: [], meta };
    const call = kind === 'edit' ? { name: 'write_file', args: { path: `f${turn}-${requests}.txt`, content: `line ${requests}\n` } } : { name: 'run_command', args: { command: `echo line ${requests}` } };
    return { content: '', toolCalls: [{ id: `c${requests}`, ...call }], meta };
  },
};
const opts = { provider: 'openai', model: 'fake-model', stream: false, maxRounds: 40, mode: 'auto', root: `${dir}/proj`, tools: true };
const abortRef = { current: null };
const log = new Proxy({}, { get: () => () => {} });

runtime.chooseRef = async q => (asked.push(q), answer);

const run = async (o, { calls, own = true, what = 'edit' }) => {
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'list and write things', request: 'list and write things' }],
    print = console.log;

  requests = 0;
  turn++;
  last = calls;
  kind = what;
  asked = [];
  runtime.agent = { messages: own ? messages : [] };
  runtime.task = { id: 't', startedAt: Date.now(), prompt: 'x' };
  console.log = (...a) => std.getenv("DBG") && print(...a);
  try {
    return String(await runToolLoop(client, messages, o, log, async () => true, async () => 'answer', abortRef, null));
  } finally {
    console.log = print;
  }
};

const three = { ...opts, limits: { taskRequests: 3 } };

answer = 1;
let out = await run(three, { calls: 8 });
check(`stop here ends the turn (${requests})`, requests === 3 && asked.length === 1);
check('the stop says why', /task budget reached: 3 of 3 requests/.test(out));

answer = 0;
out = await run(three, { calls: 8 });
check(`go on grants the same again (${requests}, ${asked.length})`, requests === 9 && asked.length === 2);

await run(three, { calls: 8, own: false });
check(`another conversation is not counted (${requests})`, requests === 9 && asked.length === 0);

/* past the cap of 48 */
await run(opts, { calls: 70 });
check(`edits go past the round cap (${requests})`, requests === 71);
await run(opts, { calls: 70, what: 'read' });
check(`reads stay capped (${requests})`, requests < 60);
await run(opts, { calls: 70, own: false });
check(`no task, capped (${requests})`, requests < 60);
await run({ ...opts, limits: { hardMaxRounds: 48 } }, { calls: 70 });
check(`a set cap holds (${requests})`, requests < 60);

exec(['rm', '-rf', dir]);
if(!failed) print('test-task-budget: ok');
exit(failed ? 1 : 0);
