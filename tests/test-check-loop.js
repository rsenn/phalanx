/* test-check-loop: the tool loop sends unchecked code back once, keeps the check state across a continue,
 * writes it to the turn row and prints the card; a fake model */
import './own-cache.js';
import { exec } from 'os';
import { stripAnsi } from 'terminal';
import { ownCache } from './own-cache.js';

const { runtime } = await import('../lib/session/runtime.js');
const { UsageStats } = await import('../lib/session/usage-stats.js');
const { runToolLoop } = await import('../lib/agent/tool-loop.js');
const { readTurns } = await import('../lib/session/persist.js');
const { beginTask } = await import('../lib/session/task.js');
const { CHECK_NUDGE } = await import('../lib/agent/check-state.js');
const { DONE_NUDGE } = await import('../lib/agent/loop-control.js');
const { ledgerTasks } = await import('../lib/session/ledger.js');
const { TOOLS } = await import('../lib/agent/tool-requests.js');

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL test-check-loop: ${what}`); process.exit(1); }
};

const root = `${ownCache}/proj`;
exec(['mkdir', '-p', root]);
runtime.statsRef = new UsageStats();
runtime.usageSession = 'checkloop';
runtime.usageProvider = 'fake';
runtime.stopRequested = false;

const call = (name, args) => ({ content: '', toolCalls: [{ id: `c${Math.random()}`, name, args }] });
const say = content => ({ content, toolCalls: [] });
const replies = [];
const client = {
  model: 'fake-model',
  baseUrl: 'http://fake:1/v1',
  abort() {},
  async chat() {
    const meta = { model: 'fake-model', requested: 'fake-model', ms: 1, usage: { prompt: 10, completion: 1, total: 11 } };
    runtime.statsRef.add(meta);
    return { ...(replies.shift() ?? say('?')), meta };
  },
};
const opts = { provider: 'openai', model: 'fake-model', stream: false, maxRounds: 10, mode: 'auto', root, tools: true };
const log = new Proxy({}, { get: () => () => {} });
const messages = [{ role: 'system', content: 'sys' }];
const printed = [];
const real = console.log;

const turn = async prompt => {
  beginTask(prompt);
  messages.push({ role: 'user', content: prompt, request: prompt });
  console.log = (...a) => printed.push(a.join(' '));
  try {
    await runToolLoop(client, messages, opts, log, null, async () => '', { current: null }, null);
  } finally {
    console.log = real;
  }
  return readTurns({}).at(-1);
};
/* on a terminal the lines are coloured word by word */
const shown = (...words) => printed.map(stripAnsi).some(l => words.every(w => l.includes(w)));
const nudged = () => messages.filter(m => m.content === CHECK_NUDGE).length;

check('run_command is offered', TOOLS.some(t => t.name === 'run_command'));

/* edit, claim success, get sent back, answer that there is no test */
replies.push(call('write_file', { path: 'a.js', content: 'export const a = 1;\n' }), say('Done, it works.'), say('There is no test here.'));
let row = await turn('add the file a.js');
check(`sent back once (${nudged()})`, nudged() === 1 && row.guards.check === 1);
check(`row: unchecked (${JSON.stringify(row.check)})`, row.check.state === 'unchecked' && row.files.join() === 'a.js' && !!row.taskId);
check('card says so', shown('not checked', 'a.js'));

/* the check of a later `continue` counts for the same task */
const id = row.taskId;
printed.length = 0;
replies.push(call('run_command', { command: 'printf ok > /dev/null; test -f a.js && echo fine' }), say('ok'));
row = await turn('continue');
check('same task', row.taskId === id);
check('ls or test -f is no check', row.check.state === 'unchecked' && nudged() === 1);

exec(['mkdir', '-p', `${root}/tests`]);
replies.push(call('run_command', { command: 'echo "exit 0" > tests/run.sh && sh tests/run.sh' }), say('Checked.'));
row = await turn('continue');
check(`row: passed (${JSON.stringify(row.check)})`, row.check.state === 'passed' && row.check.exit === 0 && row.taskId === id);
check('card says so', shown('✔ checked'));

/* a new prompt is a new task, a question after it is not nagged */
replies.push(say('Because.'));
row = await turn('why is the sky blue?');
check('new task, nothing to check', row.taskId !== id && row.check.state === 'none' && nudged() === 1);

/* limits.checkNudge 0 switches it off */
replies.push(call('write_file', { path: 'b.js', content: '1;\n' }), say('Done.'));
opts.limits = { checkNudge: 0 };
row = await turn('add the file b.js');
check('off', nudged() === 1 && !row.guards?.check);

/* a for_each item: no nudge of its own, its row is marked and not counted twice */
opts.limits = {};
const before = nudged();
const item = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'add the file c.js' }];
replies.push(call('write_file', { path: 'c.js', content: '1;\n' }), say('Done.'));
printed.length = 0;
console.log = (...a) => printed.push(a.join(' '));
await runToolLoop(client, item, { ...opts, item: 'c.js' }, log, null, async () => '', { current: null }, null);
console.log = real;
row = readTurns({}).at(-1);
check('an item is not nudged', !item.some(m => m.content === CHECK_NUDGE) && nudged() === before);
check('an item row is marked', row.item === true && !row.taskId && !shown('not checked'));

/* /task run: a retry prompt with long check output stays the same gated task, and is not told to rename */
const { beginGatedTask } = await import('../lib/session/task.js');
exec(['sh', '-c', `echo do it > ${root}/task-9.txt`]);
const job = beginGatedTask('task-9.txt', 'sh gate.sh');
replies.push(say('Done.'));
row = await turn('execute the task in @task-9.txt. Do not rename it.');
const gated = row.taskId;
runtime.task = job;
job.pending = true;
messages.length = 1;
replies.push(say('ok'));
row = await turn(`continue: the check failed. Its output ends:\n${'x'.repeat(600)}`);
check('same task after a long retry', row.taskId === gated && runtime.task.gate === 'sh gate.sh');
check('no rename nudge', !messages.some(m => /^\(the task file /.test(m.content)));
check('the ledger leaves the item out', ledgerTasks(readTurns({})).every(t => !/c\.js/.test(t.prompt)));

/* a claim of done work after only reading is marked, one without a claim is not */
const claimed = () => shown('says', 'only', 'read');
printed.length = 0;
const sentBack = () => messages.filter(m => m.content === DONE_NUDGE).length;
replies.push(call('read_file', { path: 'a.js' }), say('I have completed all instructions.'), say('All tasks are done.'));
row = await turn('read instructions from notes.md');
check('a done claim after only reading is sent back once, then marked', sentBack() === 1 && claimed() && row.guards.doneClaim === 1);
printed.length = 0;
replies.push(call('read_file', { path: 'a.js' }), say('I have added the flag.'), say('I made no changes.'));
await turn('read instructions from notes.md');
check('an admission after the nudge is not marked', sentBack() === 2 && !claimed());
printed.length = 0;
replies.push(call('read_file', { path: 'a.js' }), say('The file exports one constant.'));
await turn('read instructions from notes.md');
check('no claim, no nudge and no warning', sentBack() === 2 && !claimed());

/* a range inside an earlier read: read_file answers that the text is here already, the loop counts it */
exec(['sh', '-c', `seq 1 40 > ${root}/n.txt`]);
printed.length = 0;
replies.push(call('read_file', { path: 'n.txt', start: 1, end: 30 }), call('read_file', { path: 'n.txt', start: 5, end: 10 }), say('ok'));
await turn('what is in n.txt?');
check('a covered read is not sent again', messages.filter(m => m.role === 'tool').at(-1).content.includes('already in this conversation'));
check('and counts as a repeat', shown('overlaps', 'counted'));

/* each request is preceded by a save that ends with its calls answered; a call
   that can only fail is not put up for approval */
const saves = [];
let asked = 0;
runtime.agent = { messages };
runtime.saveSession = () => saves.push(messages.at(-1).role);
runtime.approveWrite = async () => (asked++, true);
opts.mode = 'manual';
replies.push(call('edit_file', { path: 'a.js', old_string: 'x' }), say('ok'));
await turn('what does a.js export?');
check(`saved before each request (${saves})`, saves.join() === 'user,tool');
check('no approval asked', asked === 0 && messages.filter(m => m.role === 'tool').at(-1).content.startsWith('error: new_string is required'));

exec(['rm', '-rf', ownCache]);
console.log('ok test-check-loop');
