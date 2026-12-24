/* test-tandem-loop.js: planner -> worker -> reviewer until DONE, with fake models */
import './own-cache.js';
import { runTandem, planPrompt } from '../lib/agent/tandem-loop.js';
import { makeWatch } from '../lib/agent/watch.js';

const check = (what, ok, got) => {
  if(!ok) throw new Error(`FAIL test-tandem-loop: ${what} ${JSON.stringify(got) ?? ''}`);
};
const answers = list => {
  const asked = [];
  return { asked, ask: async p => (asked.push(p), list.shift() ?? 'NONE') };
};
const task = (id, more = {}) => JSON.stringify({ id, goal: `change ${id}`, files: ['a.js'], tools: ['edit_file', 'run_command'], gate: 'make test', tokenCap: 5000, ...more });
const worker = results => {
  const specs = [];
  return {
    specs,
    run: async (spec, watch) => {
      specs.push(spec);
      const passed = results.shift();
      return { report: `did ${spec.id}`, messages: [{ role: 'assistant', toolCalls: [{ id: 'w', name: 'edit_file', args: { path: 'a.js' } }, { id: 'g', name: 'run_command', args: { command: 'make test' } }] }, { role: 'tool', toolCallId: 'g', content: passed ? '(exit 0)' : '(exit 1)' }] };
    },
  };
};

check('a worker is held to the tools of its task', /not allowed/.test(makeWatch({ spec: { tools: ['read_file'] } }).guard({ name: 'write_file', args: {} })));
check('the reviewer and finishing are always there', makeWatch({ spec: { tools: ['read_file'] } }).guard({ name: 'done', args: {} }) === null);

/* a bad plan is asked again, a failed task is told to the planner */
let planner = answers(['no json here', task('t1'), task('t2'), 'DONE']);
let w = worker([false, true]);
let r = await runTandem({ goal: 'fix a', planner, runWorker: w.run });
check('done when the planner says so', r.done && r.tasks.length === 2 && !r.why, r.why);
check('the refusal is explained', planner.asked[1].includes('no JSON object'));
check('the failed gate reaches the planner', !r.tasks[0].ok && planner.asked[2].includes('TASK t1 FAILED') && planner.asked[2].includes('gate failed') && planner.asked[2].includes('did t1'));
check('what was written is told', r.tasks[1].ok && r.tasks[1].written.join() === 'a.js' && planner.asked[3].includes('TASK t2 DONE'));

/* a reviewer stop fails the task and the reason goes back to the planner */
planner = answers([task('t1'), 'DONE']);
r = await runTandem({ goal: 'g', planner, reviewer: answers(['OK', 'INTERRUPT: wrong file', 'NONE']), runWorker: async (spec, watch) => (await watch.round({ calls: [], text: '' }), { report: '', messages: [] }) });
check('stopped by the reviewer', !r.tasks[0].ok && r.tasks[0].stop === 'wrong file' && planner.asked[1].includes('stopped by the reviewer: wrong file'));

/* the reviewer rewrites a prompt before the worker gets it, and its lesson reaches the planner */
const seen = [];
const lessons = { list: () => seen, add: l => l && seen.push(l) };
planner = answers([task('t1'), task('t2'), 'DONE']);
const reviewer = answers([task('t1', { goal: 'sharper' }), 'name the export', '{"id":"bad"}', 'NONE']);
w = worker([true, true]);
r = await runTandem({ goal: 'g', planner, reviewer, lessons, runWorker: w.run });
check('the amended prompt is the one run', w.specs[0].goal === 'sharper' && reviewer.asked[0].includes('before the worker gets it'));
check('an invalid amendment is dropped', w.specs[1].id === 't2');
check('the lesson is kept and planned with', seen.join() === 'name the export' && planner.asked[1].includes('LESSONS about this worker, follow them: name the export') && reviewer.asked[2].includes('LESSONS'));

{
  const { lessonStore } = await import('../lib/agent/lessons.js');
  const store = lessonStore('m');
  for(let i = 0; i < 12; i++) store.add(`l${i}`);
  store.add('l5');
  store.add('  ');
  check('the newest ten per model, on disk', store.list().length === 10 && store.list().at(-1) === 'l5' && !lessonStore('other').list().length, store.list());
}

/* the bounds */
planner = answers(Array.from({ length: 9 }, (_, i) => task(`t${i}`)));
r = await runTandem({ goal: 'g', planner, runWorker: worker([]).run });
check('three failures in a row hand back', !r.done && r.tasks.length === 3 && /3 tasks in a row/.test(r.why), r.why);
planner = answers(Array.from({ length: 9 }, (_, i) => task(`t${i}`)));
r = await runTandem({ goal: 'g', planner, runWorker: worker([true, true, true]).run, maxTasks: 2 });
check('the task limit', !r.done && r.tasks.length === 2 && /limit of 2/.test(r.why));
r = await runTandem({ goal: 'g', planner: answers([]), runWorker: worker([]).run });
check('a planner without a usable task', !r.done && !r.tasks.length && /no usable task/.test(r.why));
let stop = false;
w = worker([true]);
r = await runTandem({ goal: 'g', planner: answers([task('t1'), task('t2')]), stopped: () => stop, runWorker: async (s, x) => ((stop = true), w.run(s, x)) });
check('a user stop ends everything', !r.done && r.tasks.length === 1 && r.why === 'stopped by the user');
r = await runTandem({ goal: 'g', planner: { lastError: 'no answer in 300 s', ask: async () => '' }, runWorker: worker([]).run });
check('a silent planner says why', /no answer: no answer in 300 s/.test(r.why), r.why);
check('the goal is in every plan prompt', planPrompt('rename f', []).includes('GOAL: rename f'));

/* a gate that cannot fail, or is no shell command, goes back to the planner */
planner = answers([task('t1', { gate: "grep -q x a.js && echo ok || echo no" }), task('t1', { gate: "run_command('make test')" }), task('t1'), 'DONE']);
w = worker([true]);
r = await runTandem({ goal: 'g', planner, runWorker: w.run });
check('useless gates are refused', r.done && w.specs.length === 1 && planner.asked[1].includes('must fail when') && planner.asked[2].includes('not a tool call'), planner.asked[1]);

console.log('test-tandem-loop: ok');
