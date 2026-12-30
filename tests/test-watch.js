/* test-watch.js: the reviewer's control over a running worker (lib/agent/watch.js and its hooks in the tool loop) */
import './own-cache.js';
import { setTimeout } from 'quickjs:os';
import { ownCache } from './own-cache.js';
import { freshTokens, makeWatch } from '../lib/agent/watch.js';
import { setSink } from '../lib/events.js';
import { makeSupervisor } from '../lib/agent/supervisor-client.js';
import { parseDecision, watchPrompt } from '../lib/agent/supervisor.js';
import { runtime } from '../lib/session/runtime.js';
import { UsageStats } from '../lib/session/usage-stats.js';
import { runToolLoop } from '../lib/agent/tool-loop.js';
import { fileMode } from '../lib/match.js';
import { mkdir } from 'quickjs:os';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-watch: ${what} ${JSON.stringify(got) ?? ''}`);
};
const answers = list => {
  const asked = [];
  return { asked, ask: async p => (asked.push(p), list.shift() ?? 'NONE') };
};
const call = (name, args, result = 'ok') => ({ name, args, result });
const view = (calls, more = {}) => ({ round: 0, maxRounds: 9, calls, tokens: 10, text: '', ...more });

/* the checks that need no model */
check('AMEND is a decision', parseDecision('AMEND: also fix b.js').action === 'amend');
let w = makeWatch({ spec: { goal: 'g', files: ['a.js'], create: ['b.js'], tokenCap: 100 }, minCap: 0 });
check('a cap too small for one request is raised', JSON.stringify(await makeWatch({ spec: { tokenCap: 1000 } }).round(view([], { tokens: 50000 }))) === '{}');
check('a write in scope runs', w.guard({ name: 'write_file', args: { path: './a.js' } }) === null && w.guard({ name: 'write_file', args: { path: 'b.js' } }) === null);
check('a write outside is refused', /outside this task/.test(w.guard({ name: 'edit_file', args: { path: 'c.js' } })));
check('a read outside is not', w.guard({ name: 'read_file', args: { path: 'c.js' } }) === null);
check('a cached prompt does not count', freshTokens({ total: 13000, cached: 12000 }) === 1000 && freshTokens({ total: 105 }) === 105 && freshTokens() === 0);
check('the token cap stops', /token cap/.test((await w.round(view([], { tokens: 101 }))).stop));
w = makeWatch();
for(let i = 0; i < 2; i++) await w.round(view([call('grep', { pattern: 'x' })]));
check('the third identical call stops', /grep call 3 times/.test((await w.round(view([call('grep', { pattern: 'x' })]))).stop));

/* the model: every round, well past four, told what happened */
let reviewer = answers(['NONE', 'NONE', 'NONE', 'NONE', 'NUDGE: read b.js', 'AMEND: keep the API', 'INTERRUPT: guessing']);
w = makeWatch({ spec: { goal: 'rename f', files: ['a.js'] }, reviewer });
const got = [];
for(let i = 0; i < 7; i++) got.push(await w.round(view([call('read_file', { path: `f${i}` }, `body${i}`)])));
check('asked every round', reviewer.asked.length === 7 && reviewer.asked[6].includes('body6') && reviewer.asked[6].includes('rename f'));
check('nudge after round four', got[4].steer === '[reviewer] read b.js');
check('amend is recorded and repeated to the reviewer', /amended: keep the API/.test(got[5].steer) && w.amendments.length === 1 && reviewer.asked[6].includes('AMENDED: keep the API'));
check('interrupt stops the run', got[6].stop === 'guessing' && w.stop === 'guessing');
w = makeWatch({ reviewer: answers(['NUDGE: same', 'NUDGE: same']) });
check('the same steer is not repeated', !!(await w.round(view([]))).steer && !(await w.round(view([]))).steer);
check('the last steer is shown', watchPrompt({ lastSteer: 'read b.js' }).includes('YOUR LAST STEER: read b.js'));

/* a hung reviewer does not hold the worker */
const hung = makeSupervisor({ model: 'x', opts: { provider: 'openai' }, client: { chat: () => new Promise(r => setTimeout(() => r({ content: 'INTERRUPT: late' }), 2000)) } });
const t0 = Date.now();
w = makeWatch({ reviewer: hung, timeoutMs: 50 });
check('a hung reviewer is NONE', JSON.stringify(await w.round(view([]))) === '{}' && Date.now() - t0 < 1000);

/* in the tool loop */
runtime.statsRef = new UsageStats();
runtime.usageSession = 'watch-test';
runtime.usageProvider = 'fake';
runtime.stopRequested = false;
const proj = `${ownCache}/proj`;
mkdir(proj, 0o700);

let replies = [];
const requests = [];
const client = {
  model: 'fake-model',
  baseUrl: 'http://fake:1/v1',
  abort() {},
  async chat(messages) {
    requests.push(messages.map(m => `${m.role}: ${m.content}`));
    const r = replies.shift();
    if(!r) throw new Error('unexpected model request');
    const meta = { model: 'fake-model', requested: 'fake-model', routedVia: 'fakeplatform/fake-model', ms: 10, usage: { prompt: 100, completion: 5, total: 105 } };
    runtime.statsRef.add(meta);
    return { ...r, meta };
  },
};
const log = new Proxy({}, { get: () => () => {} });
const run = watch => {
  requests.length = 0;
  return runToolLoop(client, [{ role: 'system', content: 's' }, { role: 'user', content: 'do it', request: 'do it' }], { provider: 'openai', model: 'fake-model', stream: false, quiet: true, maxRounds: 9, mode: 'auto', root: proj, tools: true, watch }, log, async () => true, async () => '', { current: null }, null);
};
const tool = (name, args, id = 'c') => ({ content: '', toolCalls: [{ id, name, args }] });
const done = { content: 'finished', toolCalls: [] };

replies = [tool('write_file', { path: 'other.js', content: 'x' }), tool('run_command', { command: 'echo hi' }), done, done];
reviewer = answers(['NUDGE: stay in a.js', 'NONE', 'NUDGE: you did not run the test']);
let out = await run(makeWatch({ spec: { goal: 'g', files: ['a.js'] }, reviewer }));
check('the refused write never happened', fileMode(`${proj}/other.js`) === 0 && requests[1].some(m => /outside this task/.test(m)));
check('the steer is in the next request', requests[1].at(-1) === 'user: [reviewer] stay in a.js', requests[1]);
check('a done claim sends the worker back', requests[3]?.at(-1) === 'user: [reviewer] you did not run the test' && out === 'finished', requests.length);

replies = [tool('run_command', { command: 'echo 1' })];
out = await run(makeWatch({ reviewer: answers(['INTERRUPT: wrong approach']) }));
check('a reviewer stop ends the run', out === 'stopped by the reviewer: wrong approach' && requests.length === 1, out);
check('but not as a user stop', runtime.stopRequested === false);

{
  const sent = [];
  const w4 = makeWatch({ every: 2, reviewer: { ask: async p => (sent.push(p), 'NONE') } });

  await w4.round({ calls: [call('grep', { pattern: 'first' })], text: 'looking', reasoning: 'where is it' });
  await w4.round({ calls: [call('grep', { pattern: 'second' })] });
  check('the reviewer gets every round since it was last asked', ['WORKER THINKS: where is it', 'WORKER SAYS: looking', 'first', 'second'].every(t => sent[0].includes(t)), sent);
  await w4.round({ calls: [] });
  await w4.round({ calls: [] });
  check('and each only once', !sent[1].includes('first'), sent[1]);
  const long = watchPrompt({ rounds: Array.from({ length: 12 }, (_, i) => ({ text: `n${i} ${'x'.repeat(1400)}` })) });
  check('the oldest go first when it gets long', !long.includes('n0 ') && long.includes('n11 '));
}

/* a refusal is read as unread, emits a warning once, and keeps the rounds */
{
  const prompts = [];
  const reviewer = {
    ask: async p => {
      prompts.push(p);
      return "I'm having a hard time fulfilling your request";
    }
  };
  const w = makeWatch({ reviewer });
  const events = [];
  setSink(ev => events.push(ev));

  check('first refusal: judging returns {}', JSON.stringify(await w.round(view([call('read_file', { path: 'a.js' })]))) === '{}');
  check('one event emitted', events.length === 1 && events[0].kind === 'failover' && events[0].level === 'warn' && events[0].text.includes('hard time'));
  check('second refusal: still {}', JSON.stringify(await w.round(view([call('read_file', { path: 'b.js' })]))) === '{}');
  check('no second event', events.length === 1);
  check('second prompt holds both rounds', prompts[1].includes('a.js') && prompts[1].includes('b.js'));

  setSink(null);
}

console.log('test-watch: ok');
