/* test-turn-record.js: the row of one tool loop, read from the messages and usage records */
import { gatewayFault } from '../lib/failover/gateway-errors.js';
import { createTurnFacts, markGuards, stopOf, turnRow } from '../lib/agent/turn-record.js';
import { guardStats, guardStatsText } from '../lib/session/turn-stats.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-turn-record: ${what}`); process.exit(1); }
};

const call = (name, args = {}) => ({ id: `c-${name}`, name, args });
const assistant = (toolCalls, content = '') => ({ role: 'assistant', content, ...(toolCalls ? { toolCalls } : {}) });
const tool = (name, content) => ({ role: 'tool', name, content });

const messages = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'fix the bug in a.js', request: 'fix the bug in a.js' },
  assistant([call('read_file')]), tool('read_file', 'line 1\nline 2'),
  assistant([call('edit_file')]), tool('edit_file', 'error: old_string not found'),
  assistant([call('edit_file')]), tool('edit_file', 'edited a.js'),
  assistant([call('run_command')]), tool('run_command', '(exit 0)\nok'),
  assistant(null, 'Fixed.\n```js\nx\n```'),
];
const records = [
  { routedVia: 'nvidia/a', model: 'a', usage: { prompt: 1000, completion: 50, reasoning: 5, cached: 100 }, ms: 900, ttfbMs: 200, fallbacks: 0 },
  { routedVia: 'nvidia/a', model: 'a', usage: { prompt: 1500, completion: 20 }, ms: 700, attempt: 1 },
  { routedVia: 'kilo/b', model: 'b', error: 'boom', ms: 100 },
];
const facts = createTurnFacts();
facts.roundKinds = ['newInfo', 'repeat', 'newInfo', 'newInfo'];
facts.editRounds = 1;
facts.nudges = 1;
facts.maxRounds = 40;

const row = turnRow({ facts, messages, from: 2, records, opts: { model: 'auto', mode: 'auto' }, result: 'Fixed.', startAt: 1000, endAt: 5000, writes: 1, request: 'fix the bug in a.js', build: 'abc', change: true, sinceLastMs: 60000 });

check('timing', row.ms === 4000 && row.startAt === 1000 && row.at === 5000 && row.sinceLastMs === 60000);
check('rounds and calls', row.rounds === 4 && row.calls === 4 && row.failed === 1);
check('tool counts and sequence', row.tools.edit_file === 2 && row.tools.read_file === 1 && row.seq.join('|') === 'read_file|edit_file|edit_file|run_command');
check('edits', row.edits === 1 && row.editCalls === 2 && row.editFailed === 1 && row.firstEditRound === 3);
check('verified: a good run after the last edit', row.verified === true && row.runs === 1 && row.lastExit === 0 && row.firstRunRound === 4);
check('models in order, once', row.models.join() === 'nvidia/a,kilo/b');
check('requests, retries, failures', row.requests === 3 && row.retries === 1 && row.failedRequests === 1);
check('tokens', row.tokens.prompt === 2500 && row.tokens.completion === 70 && row.tokens.reasoning === 5 && row.tokens.cached === 100 && row.peakPrompt === 1500);
check('loop facts', row.nudges === 1 && row.editRounds === 1 && row.maxRounds === 40 && row.roundKinds.length === 4);
check('ending', row.stop === 'ok' && row.endedInProse === true && row.codeBlocks === 1 && row.replyChars === 'Fixed.\n```js\nx\n```'.length);
check('task', row.task === 'fix the bug in a.js' && row.change === true && row.build === 'abc');

/* an edit after the run: not verified */
const m2 = [...messages.slice(0, 9), assistant([call('edit_file')]), tool('edit_file', 'edited b.js')];
check('not verified when an edit follows the run', turnRow({ facts, messages: m2, from: 2, opts: {}, startAt: 0, endAt: 1 }).verified === false);

/* the stop reasons */
const f = (o = {}) => ({ ...createTurnFacts(), ...o });
check('gate', stopOf({ facts: f(), result: 'STOP GATE TRIGGERED: ...' }) === 'gate');
check('yield', stopOf({ facts: f({ yielded: true }), result: 'summary' }) === 'yield');
check('budget and reserve', stopOf({ facts: f(), result: 'token budget reached: 5' }) === 'budget' && stopOf({ facts: f(), result: 'request reserve reached: x' }) === 'reserve');
check('no change', stopOf({ facts: f(), result: 'stopped: no change after 2 nudges, the model answered in prose' }) === 'no-change');
check('loop stops', stopOf({ facts: f({ stopText: 'stopped: the same calls repeated for 2 rounds - ...' }), result: 'x' }) === 'repeat' && stopOf({ facts: f({ stopText: 'stopped: no new information for 4 rounds' }), result: 'x' }) === 'stale' && stopOf({ facts: f({ stopText: 'stopped: loop waste: 3 rounds' }), result: 'x' }) === 'waste' && stopOf({ facts: f({ stopText: 'stopped: round limit (40) reached' }), result: 'x' }) === 'round-limit');
check('interrupted and error', stopOf({ facts: f(), error: Object.assign(new Error('interrupted'), { stopped: true }) }) === 'interrupted' && stopOf({ facts: f(), error: new Error('boom\nmore') }) === 'error');
check('error text is one line', turnRow({ facts: f(), messages: [], opts: {}, error: new Error('boom\nmore'), startAt: 0, endAt: 1 }).error === 'boom');

/* the three tags: ok, model-error, gateway faults */
const rowOf = (error, records) => turnRow({ facts: f(), messages: [], opts: {}, error: error && new Error(error), records, startAt: 0, endAt: 1 });
check('tag ok', rowOf(null, [{ usage: { prompt: 1 } }]).infra === undefined);
check('tag model-error', rowOf('tool call schema invalid', [{ error: 'tool call schema invalid', ttfbMs: 300 }]).infra === undefined && rowOf('boom', []).stop === 'error');
check('tag gateway-hold', rowOf('stream interrupted', [{ error: 'stream interrupted', ttfbMs: 15031 }]).infra === 'hold');
check('tag quota and upstream', rowOf('429 keys are paused by provider free limits', [{ ttfbMs: 40 }]).infra === 'quota' && rowOf('All 1 routed attempt(s) failed with upstream provider errors', [{ ttfbMs: 40 }]).infra === 'upstream');
check('hold needs no usage', gatewayFault({ error: 'stream interrupted', ttfbMs: 15031, usage: { prompt: 5 } }) === 'upstream' && gatewayFault({}) === null);
check('fast empty stream is upstream, not hold', gatewayFault({ error: 'empty completion from X', ttfbMs: 900 }) === 'upstream');

/* the row is JSON and has no undefined holes that break a reader */
check('serializes', JSON.parse(JSON.stringify(row)).tools.edit_file === 2);
/* C3: the source of a cancel is kept, also when it surfaced as a plain error */
const cut = (abort, error) => turnRow({ facts: { ...createTurnFacts(), abort }, messages: [], opts: {}, startAt: 0, endAt: 1, error }).abort;
check('abort: the key', cut('Esc', new Error('interrupted')) === 'Esc');
check('abort: reported as dropped', cut('Esc', new Error('connection failed: dropped')) === 'Esc');
check('abort: nobody said', cut(null, new Error('interrupted')) === 'harness');
check('abort: a plain error has none', cut(null, new Error('boom')) === undefined);

/* D4: did an edit follow a guard within 6 calls */
const guarded = createTurnFacts();
guarded.guards = { check: 1, empty: 1, broken: 1 };
markGuards({ guards: { check: 1 }, guardAt: guarded.guardAt }, messages.slice(0, 4));
guarded.guardAt.broken = { role: 'tool' };
const g = turnRow({ facts: guarded, messages, from: 2, records, opts: {}, result: 'x', startAt: 1, request: 'x', build: 'b' });
check(`guardEdit: ${JSON.stringify(g.guardEdit)}`, g.guardEdit.check === 1 && g.guardEdit.empty === 0 && !('broken' in g.guardEdit));
const board = guardStats([g, { ...g, guardEdit: undefined }]);
check('scoreboard', board.find(e => e.guard === 'check').fired === 2 && board.find(e => e.guard === 'check').measured === 1 && /1\/1/.test(guardStatsText(board)));

console.log('ok test-turn-record');
