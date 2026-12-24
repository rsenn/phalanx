/* test-critique.js: the critique row of a bounded prompt's run (lib/agent/critique.js) and the prompt id on the turn row. */
import { exit } from 'std';
import { writtenPaths, gateResult, classify, critiqueRow, critiquePrompt, parseChange } from '../lib/agent/critique.js';
import { turnRow, createTurnFacts } from '../lib/agent/turn-record.js';
import { makeSupervisor } from '../lib/agent/supervisor-client.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-critique: ${what}`);
};

const spec = { id: 'p1', goal: 'add X to lib/a.js', files: ['lib/a.js'], tools: ['read_file', 'edit_file', 'run_command'], gate: 'qjsm tests/test-a.js', tokenCap: 50000 };
const msgs = (calls, results) => [
  { role: 'user', content: 'go' },
  { role: 'assistant', content: '', toolCalls: calls },
  ...results,
];
const edit = (path, id = 'c1') => ({ id, name: 'edit_file', args: { path, old_string: 'a', new_string: 'b' } });
const run = (command, id = 'c2') => ({ id, name: 'run_command', args: { command } });
const res = (id, name, content) => ({ role: 'tool', name, toolCallId: id, content });

/* written paths and the gate */
const good = msgs([edit('lib/a.js'), run('qjsm tests/test-a.js')], [res('c1', 'edit_file', 'ok'), res('c2', 'run_command', '(exit 0)\nok')]);
check('written paths', writtenPaths(good, 1).join() === 'lib/a.js');
check('gate passed', gateResult(good, 1, spec.gate) === true);
check('gate failed', gateResult(msgs([run('qjsm tests/test-a.js')], [res('c2', 'run_command', '(exit 1)\nbad')]), 1, spec.gate) === false);
check('gate never ran', gateResult(msgs([edit('lib/a.js')], [res('c1', 'edit_file', 'ok')]), 1, spec.gate) === null);

/* classes */
const turn = (o = {}) => ({ stop: 'ok', rounds: 3, nudges: 0, edits: 1, editFailed: 0, tokens: { prompt: 1000, completion: 200 }, models: ['m'], ...o });
check('a clean run is none', classify({ turn: turn(), spec, written: ['lib/a.js'], gate: true }) === 'none');
check('repeat is rumination', classify({ turn: turn({ stop: 'repeat' }), spec, written: [], gate: null }) === 'rumination');
check('over the cap is budget', classify({ turn: turn({ tokens: { prompt: 60000, completion: 0 } }), spec, written: [], gate: null }) === 'budget');
check('a write outside is scope-creep', classify({ turn: turn(), spec, written: ['lib/b.js'], gate: true }) === 'scope-creep');
check('failed edits with none landed is wrong-anchor', classify({ turn: turn({ edits: 0, editFailed: 2 }), spec, written: [], gate: null }) === 'wrong-anchor');
check('a failed gate is blocked', classify({ turn: turn(), spec, written: ['lib/a.js'], gate: false }) === 'blocked');

/* rows */
let row = critiqueRow({ spec, turn: turn(), messages: good, from: 1, at: 5 });
check('done row', row.outcome === 'done' && row.failure === 'none' && row.gate === true && row.tokens === 1200 && row.promptId === 'p1' && row.outside.length === 0);
row = critiqueRow({ spec, turn: turn(), messages: msgs([edit('lib/b.js')], [res('c1', 'edit_file', 'ok')]), from: 1 });
check('scope-creep row names the file', row.failure === 'scope-creep' && row.outside.join() === 'lib/b.js' && row.outcome === 'failed');
check('a run with a gate that never ran is unverified', critiqueRow({ spec, turn: turn(), messages: msgs([edit('lib/a.js')], [res('c1', 'edit_file', 'ok')]), from: 1 }).outcome === 'unverified');

/* the model's line */
check('prompt carries the facts', /scope-creep/.test(critiquePrompt(row)) && /lib\/b\.js/.test(critiquePrompt(row)));
check('NONE is empty', parseChange('NONE') === '' && parseChange('none needed') === '');
check('one clipped line', parseChange('Name lib/a.js:fn.\nmore').startsWith('Name lib/a.js:fn.') && parseChange('x'.repeat(500)).length === 200);

/* the prompt id on the turn row */
const tr = turnRow({ facts: createTurnFacts(), messages: good, from: 1, records: [], opts: {}, result: 'ok', startAt: 1, promptId: 'p1' });
check('turn row has promptId', tr.promptId === 'p1' && turnRow({ facts: createTurnFacts(), messages: [], records: [], opts: {}, startAt: 1 }).promptId === undefined);

/* supervisor.critique: one call, never throws */
(async () => {
  const fake = { chat: async () => ({ content: 'Tighten files to lib/a.js only.' }) };
  const sup = makeSupervisor({ model: 'm', opts: {}, client: fake });
  const c = await sup.critique(row);
  const bad = await makeSupervisor({ model: 'm', opts: {}, client: { chat: async () => { throw new Error('x'); } } }).critique(row);
  check('critique from the model', c === 'Tighten files to lib/a.js only.' && sup.calls === 0);
  check('critique failure is empty', bad === '');
  console.log('test-critique: ok');
})().catch(e => {
  console.log(String(e.message ?? e));
  exit(1);
});

{
  const { gateResult } = await import('../lib/agent/critique.js');
  const ran = out => gateResult([{ role: 'assistant', toolCalls: [{ id: 'g', name: 'run_command', args: { command: 'make t' } }] }, { role: 'tool', toolCallId: 'g', content: out }], 0, 'make t');
  if(ran('(declined by the user - nothing was run)') !== false || ran('(exit 0)') !== true || ran('(exit 2)') !== false) throw new Error('test-critique: a declined gate is not a pass');
}
