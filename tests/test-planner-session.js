import { parseVerdict } from '../lib/planner/review-reply.js';
/* test-planner-session.js: the planner loop with a scripted planner and worker. */
import { bridgeHolder } from '../lib/planner/command.js';
import { goalFiles, goalPaths } from '../lib/planner/goal-files.js';
import { makeOutbound, neverSendLines } from '../lib/planner/outbound.js';
import { briefingText, parseReply, toSpec } from '../lib/planner/protocol.js';
import { createRecon } from '../lib/planner/recon.js';
import { isInstant } from '../lib/tui/instant-commands.js';
import { createMonitor } from '../lib/planner/monitor.js';
import { stopReason, withAbort } from '../lib/planner/run.js';
import { reviewMessage, CALLS, CALLS_AGAIN } from '../lib/planner/review-report.js';
import { primingText } from '../lib/planner/protocol.js';
import { createPlanSession, forbidden, waitOrStop } from '../lib/planner/session.js';
import { exit } from 'std';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};
const has = (name, text, part) => eq(`${name}: has ${JSON.stringify(part)}`, String(text).includes(part) || String(text).slice(0, 600), true);
const lacks = (name, text, part) => eq(`${name}: lacks ${JSON.stringify(part)}`, String(text).includes(part), false);

const json = v => '```json\n' + JSON.stringify(v) + '\n```';

/* outbound */
const out = makeOutbound({ root: '/home/u/proj', home: '/home/u', neverSend: neverSendLines('# x\nprivate/\n*.csv\n=Acme GmbH\n') });
eq('hidden', ['private/a', 'a/b.csv', 'src/a.js', '.phalanx-never-send'].map(out.hidden), [true, true, false, true]);
eq('paths and names', out.clean('/home/u/proj/a.js /home/u/x Acme GmbH me@host.org'), './a.js ~/x [redacted] [email]');
has('key', out.clean('k = "sk-abcdefghijklmnopqrstuvwxyz"'), '[redacted]');
has('assigned', out.clean(`password: 'hunter2hunter2'`), '[redacted]');
has('url login', out.clean('postgres://bob:pw@db/x'), 'postgres://[redacted]@db/x');
has('quoted line of a hidden file', out.clean('private/a.txt:3: secret sauce'), 'not sent');
eq('code stays', out.clean('const token = next();'), 'const token = next();');

/* protocol */
eq('last block wins', parseReply('```js\nx\n```\n' + json({ accept: true })).kind, 'accept');
eq('line-number gutter', parseReply('```\njson\n1\n2\n3\n' + JSON.stringify({ accept: true }, null, 2).replace(/ /g, '\u00a0') + '\n```').kind, 'accept');
eq('bare object', parseReply('sure {"done": "x"}').kind, 'done');
eq('two kinds', parseReply(json({ done: 'x', accept: true })).kind, null);
eq('tasks not a list', parseReply(json({ tasks: {} })).kind, null);
eq('spec', toSpec({ goal: 'g', files: 'a.js', check: 'true', anchors: ['a.js:1 | x'] }, 't1').anchors, [{ path: 'a.js', line: 1, text: 'x' }]);
eq('forbidden', [forbidden('git push', {}), forbidden('git -C x commit -m y', {}), forbidden('cmake --install b', {}), forbidden('make test', {})], ['push is not permitted', 'commit is not permitted', 'install is not permitted', '']);

/* a session over an in-memory project */
function setup(replies, { worker, checks = [], files, ...more } = {}) {
  const fs = { 'greet.js': "export const greet = () => 'hello';\n", 'private/key.txt': 'PRIVATE-WORDS\n', ...files };
  const outbound = makeOutbound({ neverSend: ['private/'] });
  const recon = createRecon({ root: '/p', hidden: outbound.hidden, files: Object.keys(fs).filter(f => !outbound.hidden(f)), read: p => fs[p] ?? null, realpath: p => p });
  const sent = [],
    runs = [],
    commands = [];
  const session = createPlanSession({
    transport: async messages => {
      sent.push(messages.at(-1).content);
      const r = replies.shift();
      if(r instanceof Error) throw r;
      return r ?? 'nothing more';
    },
    recon,
    outbound,
    worker: async (spec, watch) => {
      runs.push({ spec, watch });
      return (await worker?.(spec, watch, fs)) ?? 'did it';
    },
    check: async command => {
      commands.push(command);
      return checks.shift() ?? { ok: true, output: 'ok' };
    },
    diff: async paths => paths.map(p => `--- ${p}\n${fs[p]}`).join(''),
    read: p => fs[p] ?? null,
    write: (p, text) => (fs[p] = text),
    ...more,
  });

  return { session, sent, runs, commands, fs };
}

const edit = (spec, watch, fs) => {
  const call = { name: 'edit_file', args: { path: 'greet.js' } };
  if(watch.guard(call)) return watch.guard(call);
  fs['greet.js'] = "export const greet = name => 'hello ' + name;\n";
  return watch.round({ calls: [{ ...call, result: 'ok' }], tokens: 10, round: 1 }).then(() => 'edited greet.js');
};
const task = { goal: 'greet takes a name', files: ['greet.js'], check: 'node test.js', anchors: ["greet.js:1 | export const greet = () => 'hello';"] };

{
  const s = setup([json({ calls: [{ read: 'file', path: 'greet.js' }, { tool: 'file', path: 'private/key.txt' }] }), json({ tasks: [task] }), json({ accept: true }), json({ done: 'greet takes a name now' })], { worker: edit });
  const end = await s.session.run('make greet take a name', { index: 'greet.js' });

  eq('happy: end', [end.ok, end.summary, end.turns], [true, 'greet takes a name now', 4]);
  has('priming', s.sent[0], 'make greet take a name');
  has('recon', s.sent[1], '1: export const greet');
  lacks('recon hides', s.sent[1], 'PRIVATE-WORDS');
  has('worker told where', s.runs[0].spec.notes, 'greet.js:1:');
  has('report', s.sent[2], 'check: `node test.js` -> passed');
  has('report diff', s.sent[2], "'hello ' + name");
  eq('check ran', s.commands, ['node test.js']);
  eq('done list', end.done.map(d => d.id), ['t1']);
}
{
  /* red check, then a redo that passes; the second task is dropped */
  const s = setup([json({ tasks: [task, { ...task, goal: 'second' }] }), json({ redo: { ...task, anchors: [] } }), json({ accept: true }), json({ done: 'x' })], {
    worker: edit,
    checks: [{ ok: false, output: 'AssertionError: no name' }],
  });
  const end = await s.session.run('g');

  has('red: report', s.sent[1], 'FAILED');
  has('red: output', s.sent[1], 'AssertionError');
  has('red: rest dropped', s.sent[1], '1 tasks after it were dropped');
  eq('red: then ok', [end.ok, s.runs.length, s.runs[1].spec.id], [true, 2, 't1']);
}
{
  /* a red task left red ends not ok; redos are capped */
  const red = { ok: false, output: 'no' };
  const a = setup([json({ tasks: [task] }), json({ done: 'gave up' })], { checks: [red] });
  eq('left red', (await a.session.run('g')).ok, false);
  const redo = json({ redo: { ...task, anchors: [] } });
  const b = setup([json({ tasks: [task] }), redo, redo, redo], { checks: [red, red, red] });
  has('redo cap', (await b.session.run('g')).summary, 'still fails after 2');
  eq('redo cap: runs', b.runs.length, 3);
}
{
  /* stale anchor, hidden file, forbidden check: nothing runs */
  const s = setup([json({ tasks: [{ ...task, files: ['private/key.txt'], check: 'git push', anchors: ['greet.js:1 | gone'] }] }), json({ done: 'x' })]);
  await s.session.run('g');
  eq('refused: no run', [s.runs.length, s.commands.length], [0, 0]);
  has('refused: anchor', s.sent[1], 'anchor greet.js');
  has('refused: file', s.sent[1], 'private/key.txt may not be touched');
  has('refused: push', s.sent[1], 'push is not permitted');
}
{
  /* a results message that got no reply is sent again; the queued task survives */
  const s = setup([json({ tasks: [task, { ...task, goal: 'second', anchors: [] }] }), new Error('stalled'), json({ accept: true }), json({ accept: true }), json({ done: 'both' })], { worker: edit });
  const lost = await s.session.run('g');
  eq('resend: first run fails', [lost.ok, s.runs.length], [false, 1]);

  const content = s.sent[1];
  const end = await s.session.resend(content);
  eq('resend: goes on', [end.ok, end.summary, s.runs.length], [true, 'both', 2]);
  eq('resend: same text', s.sent[2], content);
  eq('resend: the unanswered one left', s.session.messages.map(m => m.role).join(), 'user,assistant,user,assistant,user,assistant,user,assistant');
}
{
  /* a monitor message is one exchange, a later goal still gets the rules */
  const s = setup(['looks fine', json({ done: 'x' })]);
  eq('observe: the answer', await s.session.observe('the main model did x'), 'looks fine');
  await s.session.run('g');
  has('observe: not primed by it', s.sent[1], 'REPLY FORMAT');
  has('the rules name the ~~~~ fence', s.sent[1], 'with ~~~~ instead');
}
{
  /* garbage, then busy, then a transport that stays broken */
  const busy = new Error('HTTP 429 too_fast');
  const waits = [];
  const s = setup(['no json here', busy, json({ done: 'x' })], { sleep: async n => waits.push(n) });
  eq('garbage and 429', [(await s.session.run('g')).ok, waits.length], [true, 1]);
  has('garbage retried', s.sent[1], 'not usable');
  const t = setup(['a', 'b', 'c', 'd', 'e']);
  eq('garbage cap', (await t.session.run('g')).turns, 4);
  const u = setup([new Error('login_required')]);
  eq('broken', (await u.session.run('g')).summary, 'planner: login_required');
}

/* chat-bridge's error codes: what is waited for, what is not */
{
  const refused = (status, error) => Object.assign(new Error(`OpenAI HTTP ${status}: ${error.message}`), { status, body: JSON.stringify({ error }) });
  const run = async (first, goal = 'g') => {
    const waits = [];
    const s = setup([first, json({ done: 'x' })], { sleep: async n => waits.push(n) });
    return { end: await s.session.run(goal), waits, s };
  };

  const fast = await run(refused(429, { code: 'too_fast', message: 'next prompt in 7 s', retry_after: 7 }));
  eq('too_fast: waits what it says', [fast.end.ok, fast.waits], [true, [7]]);

  const day = Math.floor(Date.now() / 1000) + 40000;
  const quota = await run(refused(429, { code: 'rate_limit_exceeded', message: 'You have reached the limit', retry_after: 40000, reset_at: day }));
  eq('used up quota: no retry', [quota.end.ok, quota.waits, quota.s.sent.length], [false, [], 1]);
  has('used up quota: says when', quota.end.summary, 'resets');

  const soon = await run(refused(429, { code: 'rate_limit_exceeded', message: 'limit', reset_at: Math.floor(Date.now() / 1000) + 20 }));
  eq('quota back soon: waited for', [soon.end.ok, soon.waits.length, soon.waits[0] <= 20 && soon.waits[0] > 15], [true, 1, true]);

  const verify = await run(refused(403, { code: 'verification_required', message: 'qwen asks for a verification' }));
  eq('verification: no retry', [verify.end.ok, verify.s.sent.length], [false, 1]);
  has('verification: says what to do', verify.end.summary, 'solve it in the bridge browser tab');

  const long = await run(refused(400, { code: 'context_length_exceeded', message: 'too long', max_chars: 900 }));
  eq('too long: cut and sent again', [long.end.ok, long.waits, long.s.sent.length, long.s.sent[1].length <= 900], [true, [], 2, true]);
}

{
  const read = p => ({ 'task.txt': 'do the thing\n', 'key.txt': 'PRIVATE-WORDS' })[p] ?? null,
    named = goalFiles('run @task.txt, not @key.txt or a@b.c', read, p => p === 'key.txt');
  eq('named goal', named.goal, 'run task.txt, not @key.txt or a@b.c');
  eq('named files', named.files, '## task.txt\n```\ndo the thing\n```');

  const s = setup(['```json\n{"done": "ok"}\n```']);
  await s.session.run(named.goal, { files: named.files });
  has('named file is sent up front', s.sent[0], 'do the thing');
}

{
  const tree = { handoff: ['a.md', 'sub', 'key.txt', '.git'], 'handoff/a.md': false, 'handoff/sub': ['b.md'], 'handoff/sub/b.md': false, 'handoff/key.txt': false, 'notes.log': false, 'x.md': false },
    entries = p => tree[p] ?? null,
    hidden = p => p.endsWith('key.txt');

  eq('a named directory gives its files', goalPaths('do ./handoff/, not x.md or ../up/ or / or ./', entries, hidden), ['handoff/a.md', 'handoff/sub/b.md']);
  eq('@ names a file without a slash', goalPaths('read @notes.log.', entries, hidden), ['notes.log']);
  eq('the files of one path are capped', goalPaths('handoff/', entries, hidden, 1), ['handoff/a.md']);

  const recon = createRecon({ root: '/p', files: [], read: () => 'TEXT', realpath: p => p });
  for(const p of goalPaths('see handoff/a.md', entries, hidden)) recon.add(p);
  has('recon reads a named ignored file', (await recon.call('file', { path: 'handoff/a.md' })).variants[0].text, 'TEXT');
}

{
  let stop = false;
  const s = setup([new Error('OpenAI HTTP 401: x wants a login (y)')], { sleep: async () => (stop = true), stopped: () => stop });
  await s.session.run('goal');
  eq('stop during a wait sends nothing more', s.sent.length, 1);
}

{
  const lost = new Error("OpenAI HTTP 503: nothing answers on the browser's debugging port (the connection is closed)"),
    login = new Error('OpenAI HTTP 401: chat.mistral.ai wants a login (https://auth/login)'),
    done = '```json\n{"done": "ok"}\n```';
  const s = setup([lost, login, login, login, done]);
  await s.session.run('goal');
  eq('lost tab and login page are waited for', s.sent.length, 5);

  const typed = Object.assign(new Error(lost.message), { body: '{"error":{"prompt_sent":true}}' }),
    t = setup([typed, done]);
  await t.session.run('goal');
  eq('a typed prompt is not sent again', t.sent.length, 1);

  const refused = new Error('OpenAI connection failed: conn fail: ECONNREFUSED'),
    u = setup([refused, done]);
  await u.session.run('goal');
  eq('a refused connection is sent again', u.sent.length, 2);

  /* chat-bridge restarted: the same message again, until it is back */
  const closed = new Error('OpenAI connection failed: server closed before responding'),
    v = setup([closed, refused, refused, refused, refused, done], { sleep: async () => {} }),
    end = await v.session.run('goal');
  eq('a restarted bridge is waited for', [end.ok, v.sent.length, new Set(v.sent).size], [true, 6, 1]);
}
{
  /* stopped while a read call runs: nothing more goes to the planner */
  let stop = false;
  const s = setup([json({ calls: [{ tool: 'grep', pattern: 'x' }] }), json({ done: 'no' })], { recon: { call: async () => ((stop = true), { title: 't', variants: [{ text: 'partial' }], start: 0 }) }, stopped: () => stop });
  await s.session.run('goal');
  eq('a stopped call sends nothing more', s.sent.length, 1);
}
{
  let stop = false;
  const s = setup([new Error('cut')], { sleep: async () => {}, stopped: () => stop, stopText: () => stopReason('/restart force'), confirm: async () => ((stop = true), true) });
  const end = await s.session.run('goal');
  eq('the end names what stopped it', end.summary, 'stopped by /restart force');
  eq('a key or nothing stays the user', [stopReason('Esc'), stopReason(null)], ['stopped by the user (Esc)', 'stopped by the user']);
}
{
  /* a correction: the planner stops the worker mid-run */
  const s = setup([json({ tasks: [task] }), 'INTERRUPT: STOP IT NOW, wrong function', json({ done: 'x' })], {
    watchEvery: 1,
    worker: async (spec, watch) => (await watch.round({ calls: [], tokens: 1, round: 1 })).stop ?? 'ran on',
  });
  await s.session.run('g');
  has('stop: asked', s.sent[1], 'INTERRUPT');
  has('stop: report', s.sent[2], 'the worker was stopped: STOP IT NOW');
  eq('stop: check not run', s.commands.length, 0);
}
{
  /* a declined check leaves the worker running */
  const s = setup([json({ tasks: [task] }), json({ done: 'x' })], {
    watching: () => 1,
    confirm: async what => what !== 'observation',
    worker: async (spec, watch) => (await watch.round({ calls: [], tokens: 1, round: 1 })).stop ?? 'ran on',
  });
  const end = await s.session.run('g');
  eq('declined check: not sent', s.sent.filter(m => m.includes('Checking on the worker')).length, 0);
  has('declined check: worker ran on', s.sent[1], 'ran on');
  eq('declined check: session goes on', [s.sent.length, end.done.length], [2, 1]);
}
{
  /* a web chat's code-block chrome around the one-line verdict */
  for(const [reply, want] of [['json\nCopy\nDownload\n```\nINTERRUPT: wrong file\n```', 'wrong file'], ['**STOP** IT NOW, wrong function', 'IT NOW, wrong function']]) {
    const s = setup([json({ tasks: [task] }), reply, json({ done: 'x' })], { watchEvery: 1, worker: async (spec, watch) => (await watch.round({ calls: [], tokens: 1, round: 1 })).stop ?? 'ran on' });
    await s.session.run('g');
    has('verdict chrome', s.sent[2], `the worker was stopped: ${want}`);
  }
}
{
  /* a new file is a task file; a red task stays in the summary past a later green one */
  const s = setup([json({ tasks: [{ goal: 'add', create: ['bye.js'], check: 'false' }] }), json({ tasks: [task] }), json({ done: 'all good' })], { checks: [{ ok: false, output: 'no' }] });
  const end = await s.session.run('g');
  eq('create is a file', s.runs[0]?.spec.files, ['bye.js']);
  eq('red stays', end.ok, false);
  has('red named', end.summary, 'did not pass its check: t1');
}
{
  /* patch, probe, explore, ask_planner */
  const briefs = [];
  let asked = 0;
  const s = setup(
    [
      json({ patch: [{ path: 'greet.js', old: "'hello'", new: "'hi'" }], check: 'true' }),
      json({ patch: [{ path: 'greet.js', old: 'nowhere', new: '' }] }),
      json({ probe: { goal: 'run it' } }),
      json({ explore: { question: 'who calls greet?' } }),
      'call it greet2',
      json({ done: 'x' }),
    ],
    {
      saveBrief: (id, text) => briefs.push([id, text]),
      worker: (spec, watch) => {
        if(spec.id.startsWith('p')) return [watch.guard({ name: 'edit_file', args: { path: 'greet.js' } }), watch.guard({ name: 'run_command', args: { command: 'rm -r x' } }), watch.guard({ name: 'run_command', args: { command: 'node a.js' } })].map(v => (v ? 'no' : 'yes')).join(' ');
        return asked++ ? 'greet is called by nobody' : 'ASK_PLANNER: which name?';
      },
    },
  );
  await s.session.run('g');
  eq('patched', s.fs['greet.js'], "export const greet = () => 'hi';\n");
  has('patch report', s.sent[1], 'REPORT p1');
  has('patch refused', s.sent[2], 'is not in the file');
  has('probe is read only', s.sent[3], 'no no yes');
  has('question', s.sent[4], 'which name?');
  has('brief sent', s.sent[5], 'BRIEF e');
  eq('brief kept', briefs.length, 1);
}
{
  /* a patch and a new file written as blocks, as the chat page shows them */
  const F = '```';
  const patch = `Here it is.\n\nPATCH_FILE: greet.js\n\ndiff\nCopy\nDownload\n${F}diff\n@@\n-export const greet = () => 'hello';\n+export const greet = () => 'hi';\n${F}\n\nEND_FILE\nWRITE_FILE: \`bye.js\`\n${F}js\nconst x = '{"done":"no"}';\n${F}\nEND_FILE\nCHECK: true`;
  const s = setup([patch, `WRITE_FILE: cut.js\n${F}\nx\n${F}`, `WRITE_FILE: greet.js\n${F}\nx\n${F}\nEND_FILE`, json({ done: 'x' })]);
  await s.session.run('g');
  eq('block patch', s.fs['greet.js'], "export const greet = () => 'hi';\n");
  eq('block new file', s.fs['bye.js'], 'const x = \'{"done":"no"}\';\n');
  has('block report', s.sent[1], 'REPORT p1');
  eq('a cut block writes nothing', s.fs['cut.js'], undefined);
  has('and is told', s.sent[2], 'no END_FILE');
  has('an existing file is not written over', s.sent[3], 'patch it');
}
{
  /* the check of a block patch may be a JSON block after it */
  const F = '```';
  const s = setup([`WRITE_FILE: n.js\n${F}\n1\n${F}\nEND_FILE\n${json({ check: 'node n.js' })}`, json({ done: 'x' })]);
  await s.session.run('g');
  eq('JSON check of a block patch', s.commands, ['node n.js']);
}
{
  /* manual mode: a refused send ends it, nothing leaves */
  const s = setup([], { confirm: async () => false });
  eq('refused send', [(await s.session.run('g')).summary, s.sent.length], ['not sent, by your choice', 0]);
}

/* a taken over chat that says done from memory is told to look first */
{
  const { session, sent } = setup([json({ done: 'from memory' }), json({ done: 'seen' })], { takenOver: true });
  const r = await session.run('g', { index: '' });

  has('taken over: opening says so', sent[0], 'older than this session');
  has('taken over: done is doubted once', sent[1], 'have not seen the project');
  eq('taken over: then accepted', [r.ok, r.summary], [true, 'seen']);
}

/* a chat that has the rules gets the goal alone */
{
  const { session, sent } = setup([json({ done: 'ok' })], { takenOver: true, rulesSent: true });
  await session.run('send it again', { index: '' });
  eq('rules sent: the goal alone', sent[0], 'NEXT GOAL\nsend it again');
}

/* a goal that only asks for a reply is done at once; a question is not such a goal */
for(const [goal, replies] of [
  ['hello agent! answer with BLAH', 1],
  ['say which files', 2],
  ['answer with BLAH and fix the bug', 2],
]) {
  const { session, sent } = setup([json({ done: 'a' }), json({ done: 'b' })], { takenOver: true });
  await session.run(goal, { index: '' });
  eq(`taken over: replies for "${goal}"`, sent.length, replies);
}

/* a red check cannot be accepted away */
{
  const red = () => setup([json({ tasks: [task] }), json({ accept: true }), json({ redo: { ...task, anchors: [] } }), json({ accept: true }), json({ done: 'x' })], { worker: edit, checks: [{ ok: false, output: 'no' }] });
  const { session, sent } = red();
  const r = await session.run('g');

  has('failed: report offers no accept', sent[1], 'It cannot be accepted');
  has('failed: accept is refused', sent[2], 'Task t1 FAILED, it is not accepted');
  has('failed: the redo is accepted', sent[4], 'Accepted.');
  eq('failed: then done', r.ok, true);

  const s = setup([json({ tasks: [task] }), ...Array(9).fill(json({ accept: true }))], { worker: edit, checks: [{ ok: false, output: 'no' }] });
  const end = await s.session.run('g');

  eq('failed: accepting on and on ends it', [end.ok, /only accepted/.test(end.summary), s.sent.length < 9], [false, true, true]);
}

/* redoing a task whose check passed is new work, not a correction: no cap */
{
  const redo = json({ redo: { ...task, anchors: [] } });
  const s = setup([json({ tasks: [task] }), redo, redo, redo, json({ accept: true }), json({ done: 'x' })], { worker: edit, checks: Array(4).fill({ ok: true, output: '' }) });
  const r = await s.session.run('g');

  eq('passed redo: not capped', [r.ok, s.runs.length], [true, 4]);
}

/* condense: a worker reads the file and the planner gets its short form */
{
  const s = setup([json({ calls: [{ tool: 'condense', path: 'greet.js', size: 200, about: 'exports' }, { tool: 'condense', path: 'private/key.txt' }] }), json({ done: 'x' })], {
    worker: async () => 'greet.js:1 exports greet()',
  });
  await s.session.run('g');

  has('condense: answer', s.sent[1], 'greet.js:1 exports greet()');
  has('condense: goal', s.runs.length ? s.runs[0].spec.goal : '', 'at most 200 characters, about: exports');
  has('condense: hidden file', s.sent[1], 'not a file that can be read');
  eq('condense: one run', s.runs.length, 1);
}

/* a refused condense ends the run before the next one */
{
  let asked = 0;
  const two = { calls: [{ tool: 'condense', path: 'greet.js' }, { tool: 'condense', path: 'greet.js' }] };
  const s = setup([json(two)], { confirm: async kind => kind !== 'task' || (asked++, false) });
  const r = await s.session.run('g');

  eq('condense refused: asked once, no run', [asked, s.runs.length, r.ok], [1, 0, false]);
}

/* style=readable: headlines for the person who reads the web chat; terse sends none */
{
  const replies = () => ['I look first.\n' + json({ calls: [{ tool: 'file', path: 'greet.js' }] }), json({ done: 'ok' })];
  const r = setup(replies(), { readable: true });
  await r.session.run('greet by name');
  has('readable: goal on top', r.sent[0].split('\n')[0], '» Goal: greet by name');
  has('readable: plain sentences asked', r.sent[0], 'A person follows this chat');
  has('readable: what was asked', r.sent[1].split('\n')[0], '» Here is what you asked to see: file greet.js');

  const t = setup(replies(), {});
  await t.session.run('greet by name');
  lacks('terse: no headline', t.sent.join(), '»');
  lacks('terse: no plain sentences', t.sent[0], 'A person follows');
}

/* cap= reaches the worker's spec */
{
  const s = setup([json({ tasks: [task] }), json({ accept: true }), json({ done: 'x' })], { worker: edit, tokenCap: 400000 });
  await s.session.run('g');
  eq('cap: worker spec', s.runs[0].spec.tokenCap, 400000);
}

/* a /say during the wait replaces the message, the old reply is dropped */
{
  let s;
  const replies = [json({ done: 'stale' }), json({ done: 'fresh' })];
  s = setup([], {
    transport: async messages => {
      s.sent.push(messages.at(-1).content);
      if(s.sent.length === 1) eq('say: waiting', s.session.interject('hello again'), true);
      return replies.shift();
    },
  });
  const r = await s.session.run('g');

  eq('say: sent at once, its reply counts', [s.sent[1], r.summary, s.session.takeInterjection()], ['hello again', 'fresh', null]);
}

/* one made while no reply is awaited goes on top of the next message */
{
  const s = setup([json({ done: 'ok' })]);
  eq('say: idle', s.session.interject('and this'), false);
  await s.session.run('g');
  has('say: on top', s.sent[0].split('\n')[0], 'and this');
}

/* a prose answer to the user's words is no broken reply */
{
  const s = setup([json({ done: 'g' }), 'I would log the retries.', json({ done: 'ok' })]);
  await s.session.run('g');
  const r = await s.session.run('what would you log');

  eq('prose: accepted', [r.ok, r.summary], [true, 'ok']);
  has('prose: asked to go on', s.sent[2], 'Go on:');
  lacks('prose: no complaint', s.sent[2], 'not usable');
}

/* a broken block still is one, also after words of the user */
{
  const s = setup(['{"done": "x",}', json({ done: 'ok' })]);
  await s.session.run('g');
  has('broken block: complaint', s.sent[1], 'not usable');
}

/* a report without a next step is the result once DONE: follows */
{
  const s = setup(['The plan:\n1. read\n2. wire', json({ done: 'reported' })]);
  eq('report: kept', (await s.session.run('g')).summary, 'The plan:\n1. read\n2. wire\n\nreported');
  has('report: said so', s.sent[1], 'the report is kept');
  const t = setup(['I will look now.', json({ calls: [{ read: 'file', path: 'greet.js' }] }), json({ done: 'ok' })]);
  eq('report: dropped by a next step', (await t.session.run('g')).summary, 'ok');
  const u = setup(['{"done": "x",}', json({ done: 'ok' })]);
  eq('report: a broken block is none', (await u.session.run('g')).summary, 'ok');
}

/* monitor: background reports and what becomes of the answer */
{
  const seen = [],
    sent = [],
    waiting = [];
  let act = 'show',
    every = 0,
    text = 't1',
    typed = true,
    running = false;
  const m = createMonitor({
    id: 'agent-1',
    collect: () => ({ text, typed }),
    confirm: async t => t !== 'secret',
    send: t => (sent.push(t), new Promise(resolve => waiting.push(resolve))),
    act: () => act,
    every: () => every,
    ui: { ok: n => seen.push(`ok ${n}`), advice: a => seen.push(`advice ${a}`), propose: l => seen.push(`propose ${l}`), submit: l => seen.push(`submit ${l}`), turnRuns: () => running, capped: () => seen.push('capped'), failed: e => seen.push(e.message) },
  });
  const answer = async a => {
    waiting.shift()(a);
    for(let i = 0; i < 5; i++) await null;
  };

  await m.report();
  eq('monitor: in the background', [m.busy, sent], [true, ['t1']]);
  text = 't2';
  await m.report();
  text = 't3';
  await m.report();
  eq('monitor: one in flight', sent.length, 1);
  await answer('OK.');
  eq('monitor: ok is quiet, the rest goes together', [seen.splice(0), sent[1]], [['ok 1'], 't2\n\nt3']);
  await answer('run the tests');
  eq('monitor: show only', [seen.splice(0), m.busy], [['advice run the tests'], false]);

  act = 'ask';
  await m.report();
  await answer('/clear\nnow');
  eq('monitor: ask proposes, never a command', seen.splice(0)[1], 'propose [monitor agent-1] /clear now');

  act = 'auto';
  typed = false;
  for(let i = 0; i < 4; i++) {
    await m.report();
    await answer('fix it');
  }
  const out = seen.splice(0).filter(s => !s.startsWith('advice'));
  eq('monitor: auto, three in a row', out.map(s => s.split(' ')[0]), ['submit', 'submit', 'submit', 'capped', 'propose']);

  typed = true;
  running = true;
  every = 2;
  eq('monitor: first round waits', [await m.round(), m.busy], ['', false]);
  await m.round();
  eq('monitor: the second reports', m.busy, true);
  await answer('look at b.js');
  typed = false;
  eq('monitor: auto steers the running turn', await m.round(), '[monitor agent-1] look at b.js');

  text = 'secret';
  await m.report();
  eq('monitor: a refused report stays', m.busy, false);
}

/* /say does not wait in the queue */
const openAgents = [{ id: 'agent-1', model: 'bridge:qwen' }, { id: 'agent-2', model: 'ollama:x' }];
eq('one agent per bridge model', ['bridge:qwen', 'bridge:gemini', 'ollama:x'].map(m => bridgeHolder(m, openAgents) ?? null), ['agent-1', null, null]);
eq('say: instant', ['/say agent-2 17', '/agent say agent-1 fix x'].map(isInstant), [true, true]);
eq('agent subcommands: instant', ['/agent list', '/agent show', '/agent monitor agent-1 off', '/agent close agent-1'].map(isInstant), [true, true, true, true]);
eq('another agent never waits', ['/agent bridge:gemini tools=emulated', '/agent ollama:x', '/planner bridge:qwen fix x'].map(isInstant), [true, true, true]);
eq('the /agent form waits', ['/agent', '/planner', '/planner bridge:qwen'].map(isInstant), [false, false, false]);

/* Esc reaches the planner and what ran before it */
{
  const hit = [],
    ref = { current: () => hit.push('main') > 0 };
  const outer = ref.current;
  await withAbort(ref, () => (hit.push('planner'), true), async () => ref.current());

  eq('abort chain', [hit, ref.current === outer], [['planner', 'main'], true]);
}

/* N14: a patch or anchor holds masked text the planner saw; the real address is written back, or it is refused */
{
  /* matchMasked, pure */
  const one = '## 2026-01-01  Alice  <alice@home.com>\n',
    two = '## 2026-01-01  Alice  <alice@home.com>\n## 2026-01-02  Bob  <bob@work.org>\n',
    m = makeOutbound({ root: '/p', home: '/h', neverSend: [] });
  eq('masked old matched', m.matchMasked(one, '## 2026-01-01  Alice  <[email]>', '## 2026-01-01  Alice  <new@home.com>').text, '## 2026-01-01  Alice  <new@home.com>\n');
  eq('added [email] is the one address', m.matchMasked(one, '## 2026-01-01  Alice  <alice@home.com>', '## 2026-01-01  Alice  <alice@home.com>\n## 2026-01-02  Eve  <[email]>').text, '## 2026-01-01  Alice  <alice@home.com>\n## 2026-01-02  Eve  <alice@home.com>\n');
  has('two addresses: refused', m.matchMasked(two, '## 2026-01-02  Bob  <[email]>', '## 2026-01-02  Bob  <[email]> new').error ?? '', 'which one');
  eq('added [redacted]: refused', m.matchMasked(one, '## 2026-01-01  Alice  <alice@home.com>', 'secret [redacted]').error, 'the added text holds a masked secret');
  eq('new file with a placeholder: refused', m.matchMasked('', '', 'x [email]\n', { newFile: true }).error, 'a new file holds a masked placeholder');
  has('multi-line masked old: fails', m.matchMasked('one\nsecret\n', 'secret\nmore', 'x').error ?? '', 'not in the file');
}
{
  /* a patch with a masked old applied to a file that holds the real address */
  const changelog = '## 2026-01-01  Alice  <alice@home.com>\n';
  const s = setup([json({ patch: [{ path: 'ChangeLog', old: '## 2026-01-01  Alice  <[email]>', new: '## 2026-01-01  Alice  <new@home.com>' }] }), json({ done: 'x' })], { files: { 'ChangeLog': changelog } });
  await s.session.run('g');
  eq('patch masked old applied', s.fs['ChangeLog'], '## 2026-01-01  Alice  <new@home.com>\n');
}
{
  /* an anchor on an e-mail line matches its masked text, and the worker gets the real line */
  const s = setup([json({ tasks: [{ goal: 'change it', files: ['greet.js'], check: 'true', anchors: ['greet.js:1 | export const greet = () => \'hello\';'] }] }), json({ done: 'x' })], { worker: edit, files: { 'greet.js': "export const greet = () => 'hello'; // <a@b.c>\n" } });
  await s.session.run('g');
  eq('anchor on a line: runs', s.runs.length, 1);
}
{
  /* N14.6: the priming says a check must not hold a commit or push unless permitted */
  const s = setup([json({ done: 'x' })], { permissions: {} });
  await s.session.run('g');
  has('priming gates a check that commits', s.sent[0], 'a check must not hold git commit');
  has('priming gates push', s.sent[0], 'git push');
}
{
  /* an earlier conversation goes on: no priming again, ids go on, an unanswered message is left out */
  const restored = { taskNo: 4, messages: [{ role: 'user', content: 'old' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'lost' }] };
  const s = setup([json({ done: 'x' })], { restored });
  await s.session.run('next');
  eq('restored history', s.session.messages.map(m => m.content.split('\n')[0]).slice(0, 3), ['old', 'reply', 'NEXT GOAL']);
  eq('the task counter goes on', s.session.taskNo, 4);
}
/* a cut reply runs nothing, whole blocks included */
{
  let n = 0;
  const s = setup(['WRITE_FILE: new.js\n```js\n1;\n```\nEND_FILE\n', json({ done: 'whole' })], { wasCut: () => ++n === 1 });
  const r = await s.session.run('g');
  has('cut: the planner is told', s.sent[1], 'cut off');
  eq('cut: nothing ran', [s.runs.length, s.commands.length, r.summary], [0, 0, 'whole']);
}
{
  const s = setup(Array(4).fill(json({ done: 'x' })), { wasCut: () => true });
  eq('cut: four in a row end the run', (await s.session.run('g')).ok, false);
}
{
  let n = 0;
  const s = setup([json({ calls: [{ read: 'commit', message: 'half' }] }), json({ calls: [{ read: 'commit', message: 'all of it' }] })], { wasCut: () => ++n === 1 });
  eq('cut: a review is asked again', await s.session.review('diff'), { approved: true, message: 'all of it' });
}
/* the structured review reply */
{
  const F = '````';
  const no = `${F}review\nVERDICT: not approved\n\nIncomplete.\n\n## GAP 1: docs missing\nseverity: must\nfiles: doc/a.md, ChangeLog\ncheck: \`grep -q Zip doc/a.md\`\n\n- add the entry\n\n## GAP 2: spacing\nseverity: minor\n\nCosmetic.\n${F}\nThat is all.`;
  eq('review text: gaps', await setup([no]).session.review('diff'), {
    approved: false,
    summary: 'Incomplete.',
    gaps: [{ title: 'docs missing', prompt: 'Files: doc/a.md, ChangeLog\n\n- add the entry', check: 'grep -q Zip doc/a.md' }],
    minor: ['spacing'],
  });
  eq('review text: approved', await setup([`${F}review\nVERDICT: approved\nCOMMIT:\nzip: sort\n\nthe why\n${F}\nDone.`]).session.review('diff'), { approved: true, message: 'zip: sort\n\nthe why', minor: [] });
  eq('review text: a must gap outweighs approved', (await setup(['VERDICT: approved\nGAP 1: broken\nfix it\nCOMMIT: x']).session.review('diff')).approved, false);
  const s = setup(['VERDICT: approved', 'VERDICT: approved\nCOMMIT: now']);
  eq('review text: approved without a message is asked again', (await s.session.review('diff')).message, 'now');
}
/* a verdict may suggest what follows; nothing goes back to the chat */
{
  const call = { read: 'ask', question: 'Close it how?', options: [{ label: 'fix it', do: 'plan', goal: 'G' }, 'none'] };
  const s = setup(['````review\nVERDICT: not approved\n\n## GAP 1: x\nfix x\n````\n' + json({ calls: [call] })]);
  const r = await s.session.review('diff');
  eq('follow-up: one turn', s.sent.length, 1);
  eq('follow-up: read from the reply', r.followup, { question: 'Close it how?', options: [{ label: 'fix it', do: 'plan', goal: 'G' }, { label: 'none', do: 'none', goal: '' }] });
  eq('follow-up: the gaps stay', r.gaps.length, 1);
}
/* recon=no: a look is not run */
{
  const s = setup([json({ calls: [{ read: 'file', path: 'greet.js' }] }), 'VERDICT: not approved\nno']);
  await s.session.review('diff', 12000, { recon: false });
  eq('recon=no: nothing read', s.sent[1].includes('hello'), false);
}
/* the reviewer sets itself up: asked of the user, beside its verdict */
{
  const proposed = [];
  const s = setup([json({ calls: [{ read: 'agent', options: 'monitor=on' }] }), 'VERDICT: not approved\nno\n' + json({ calls: [{ read: 'agent', options: 'act=ask' }] })], {
    propose: async o => (proposed.push(o), '(declined by user - not run)'),
  });
  await s.session.review('diff');
  eq('agent: both calls proposed', proposed, ['monitor=on', 'act=ask']);
  has('agent: the answer goes back', s.sent[1], 'declined');

  const yes = setup([json({ calls: [{ read: 'agent', options: 'monitor=on' }] })], { propose: async () => 'queued' });
  const r = await yes.session.review('diff');
  eq('agent: agreed, the review ends', [r.gone, yes.sent.length], [true, 1]);
}
/* the chosen follow-up: the reviewer looks further, then hands over */
{
  const s = setup([json({ calls: [{ read: 'file', path: 'greet.js' }] }), json({ calls: [{ read: 'planner', goal: 'G', context: 'C' }] })]);
  eq('prepare: plan', await s.session.prepare({ label: 'fix it', do: 'plan', goal: 'x' }), { goal: 'G\n\nC' });
  has('prepare: the choice goes back', s.sent[0], 'fix it: x');
  has('prepare: it may look first', s.sent[1], 'hello');

  const h = setup([json({ calls: [{ read: 'handoff', name: '../../x y', tasks: [{ title: 'a', prompt: 'b' }] }] })]);
  eq('prepare: handoff, the name stays inside', await h.session.prepare({ label: 'tasks', do: 'handoff' }), { name: 'x-y', tasks: [{ title: 'a', prompt: 'b' }] });
}
/* the site read only the start of a message: it goes again, shorter */
{
  let n = 0;
  const s = setup([json({ done: 'of a cut prompt' }), json({ done: 'of the whole' })], { promptRead: () => (++n === 1 ? 1000 : 0) });
  const r = await s.session.run('g');
  eq('prompt cut: the second reply counts', r.summary, 'of the whole');
  eq('prompt cut: sent shorter', s.sent[1].length <= 1000 && s.sent[1].length < s.sent[0].length, true);
}
/* replies read back from the chat: handled in order, one message with what
   they gave, prose among them passed over */
{
  const s = setup([json({ done: 'finished' })]);
  const r = await s.session.replay(['WRITE_FILE: a.js\n```js\n1;\n```\nEND_FILE\n', 'just talk', 'WRITE_FILE: b.js\n```js\n2;\n```\nEND_FILE\n']);
  eq('replay: both written', [s.fs['a.js'], s.fs['b.js'], r.summary], ['1;\n', '2;\n', 'finished']);
  eq('replay: one message', s.sent.length, 1);
  has('replay: no rules', [s.sent[0].includes('REPLY FORMAT')].join(), 'false');
}
{
  const s = setup([]);
  eq('replay: prose alone sends nothing', [(await s.session.replay(['hello'])).ok, s.sent.length], [true, 0]);
}
/* a brief is background: the goal that follows it still opens the run */
{
  const s = setup(['noted', json({ done: 'x' })]);
  has('brief: the files are not in its sandbox', briefingText('x'), 'sandbox');
  await s.session.observe(briefingText('the project greets people'));
  has('brief: said to be no goal', s.sent[0], 'not a goal');
  has('brief: whole', s.sent[0], 'the project greets people');
  lacks('brief: no rules, no goal line', s.sent[0], 'REPLY FORMAT');
  eq('brief: nothing runs', s.runs.length, 0);
  await s.session.run('greet in French');
  has('brief: the first goal brings the rules', s.sent[1], 'REPLY FORMAT');
  lacks('brief: not repeated as the goal', s.sent[1], 'greets people');
}
/* a block whose content holds END_FILE with the same fence is cut short: refused, not written */
{
  const nested = 'WRITE_FILE: `task.txt`\n~~~~\nWRITE_FILE: `b.js`\n~~~~\nx\n~~~~\nEND_FILE\n~~~~\nEND_FILE';
  has('nested blocks', parseReply(nested).error, 'longer fence');
  eq('a longer fence holds them', parseReply(nested.replace(/^(.*\n)~~~~/, '$1~~~~~').replace(/~~~~\nEND_FILE$/, '~~~~~\nEND_FILE')).value[0].content, 'WRITE_FILE: `b.js`\n~~~~\nx\n~~~~\nEND_FILE\n');
}
/* done after a refused write is questioned once */
{
  const file = 'WRITE_FILE: `n.txt`\n~~~~\nhi\n~~~~\nEND_FILE';
  const { session, sent } = setup([`${json({ tasks: [{ goal: 'g', files: 'n.txt' }] })}\n${file}`, json({ done: 'Created n.txt' }), json({ done: 'none needed' })]);
  const end = await session.run('make n.txt', { index: 'greet.js' });
  has('the planner is told nothing was written', sent[2], 'Nothing was written');
  eq('a second done stands', [end.ok, end.summary], [true, 'none needed']);
}
/* /stop ends a retry pause */
{
  const naps = [];
  await waitOrStop(300, () => naps.length === 3, async ms => naps.push(ms));
  eq('a stopped wait ends', naps, [500, 500, 500]);
  naps.length = 0;
  await waitOrStop(1.2, () => false, async ms => naps.push(ms));
  eq('an undisturbed wait is as long as asked', naps, [500, 500, 200]);
}

/* an unanswered reply the transport hands over goes first, with the message */
{
  const held = Object.assign(new Error('held'), { code: 'chat_unanswered', reply: json({ calls: [{ read: 'file', path: 'greet.js' }] }) });
  const { session, sent } = setup([held, json({ done: 'ok' })]);
  const end = await session.run('greet by name');

  eq('resume: one send, then the results with the message', [end.ok, sent.length], [true, 2]);
  has('the message goes along', sent[1], 'greet by name');
  has('with what was asked for', sent[1], "export const greet");
}

/* a review asked in the chat replaces the rules: the next goal brings them again */
{
  const { session, sent } = setup([json({ done: 'a' }), '````review\nVERDICT: approved\nCOMMIT:\nx\n````', json({ done: 'b' })]);

  await session.run('one');
  await session.review('» Review the changes of this session\n\nthe diff');
  await session.run('two');
  has('rules again after a review', sent[2], 'REPLY FORMAT');
  has('with the new goal', sent[2], 'two');
}

/* the calls are listed once per chat; explore only when allowed */
{
  const ok = '````review\nVERDICT: approved\nCOMMIT:\nx\n````',
    request = reviewMessage({ messages: [], files: ['a.js'], patch: '+x' });
  const { session, sent } = setup([ok, ok, json({ done: 'a' }), ok]);

  await session.review(request);
  await session.review(request);
  has('the first review lists the calls', sent[0], CALLS);
  lacks('the second does not', sent[1], CALLS);
  has('and says they hold', sent[1], CALLS_AGAIN);
  await session.run('one');
  await session.review(request);
  has('again after planner rules', sent[3], CALLS);
  has('explore offered', primingText({ goal: 'g', index: '', maxChars: 1000 }), '\nEXPLORE: ');
  lacks('explore not allowed', primingText({ goal: 'g', index: '', maxChars: 1000, explore: false }), '\nEXPLORE: ');
}

/* a new reviewer: looks are answered, its ask comes back as the follow-up */
{
  const s = setup([
    json({ calls: [{ read: 'file', path: 'greet.js' }] }),
    `Nearly done.\n${json({ calls: [{ read: 'ask', question: 'What next?', options: [{ label: 'Fix it', do: 'plan', goal: 'fix a.js' }, { label: 'Leave it', do: 'none' }] }] })}`,
  ]);
  const end = await s.session.introduce('» You are now the reviewer of this session');

  has('the look is answered', s.sent[1], 'export const greet');
  eq('its suggestion is the follow-up', [s.sent.length, end.followup?.options[0].goal], [2, 'fix a.js']);
}

/* tools=recon: shell blocks instead of look calls, and said again */
{
  const rules = primingText({ goal: 'g', index: '', maxChars: 1000, shellLook: true });

  has('the rules ask for a sh block', rules, 'not with READ: lines');
  lacks('and show no look call', rules, '"read": "grep"');

  const s = setup([json({ calls: [{ read: 'file', path: 'greet.js' }] }), json({ done: 'ok' })], { shellLook: true });

  await s.session.run('one');
  has('a look call is answered', s.sent[1], 'export const greet');
  has('with the reminder', s.sent[1], 'Next time, look at the project');
}

/* replies as keyword lines */
{
  const text = body => 'Looking.\n\n```text\n' + body + '\n```',
    of = body => parseReply(text(body));

  eq('text looks', of('READ: grep a b in lib/\nREAD: file a.js 10-60\nREAD: list lib/\nREAD: condense N.md 2000 the format').value, [
    { read: 'grep', pattern: 'a b', in: 'lib/' },
    { read: 'file', path: 'a.js', from: 10, to: 60 },
    { read: 'list', in: 'lib/' },
    { read: 'condense', path: 'N.md', size: 2000, about: 'the format' },
  ]);

  const two = of('TASK: one\nfiles: a.js, b.js\ncheck: `true`\nnotes: do it\nfiles: stays a note\n\nTASK: two\nanchor: a.js:1 | x');

  eq('text tasks', two.value, [
    { goal: 'one', files: ['a.js', 'b.js'], check: 'true', notes: 'do it\nfiles: stays a note' },
    { goal: 'two', anchors: ['a.js:1 | x'] },
  ]);
  eq('a ~~~~ block keeps the fence in its notes', parseReply('~~~~text\nTASK: one\nnotes: use\n```js\nf();\n```\n~~~~').value[0].notes, 'use\n```js\nf();\n```');
  eq('text accept and done', [of('ACCEPT').kind, of('DONE: all\ngreen').value], ['accept', 'all\ngreen']);
  eq('text redo', [of('REDO: again').kind, of('REDO: again').value.goal], ['redo', 'again']);
  eq('two kinds of line', of('ACCEPT\nDONE: x').kind, null);
  eq('prose is no block', parseReply('I am DONE: with it, ACCEPT it').kind, null);
  eq('a bare keyword reply', parseReply('DONE: x').kind, 'done');
  eq('a verdict with a follow-up', [parseReply('```\nVERDICT: approved\nCOMMIT:\nzip: x\n```\n```text\nASK: q?\nplan: a\nnone: b\n```').value[0].read, parseVerdict('VERDICT: approved\nCOMMIT:\nzip: x\nASK: q?').message], ['ask', 'zip: x']);
  eq('a lap verdict is left alone', parseReply('```text\nLAP 3: stop\nsame grep\n```').kind, null);
  eq('ask and agent', of('ASK: What next?\nplan: Fix it | the docs\nnone: Leave it\nAGENT: role=reviewer').value, [
    { read: 'ask', question: 'What next?', options: [{ do: 'plan', label: 'Fix it', goal: 'the docs' }, { do: 'none', label: 'Leave it' }] },
    { read: 'agent', options: 'role=reviewer' },
  ]);
  eq('hand over', of('HANDOFF: zip\nTASK: sort\ncheck: true\nnotes: by name').value, [{ read: 'handoff', name: 'zip', tasks: [{ title: 'sort', prompt: 'by name', check: 'true' }] }]);
}

console.log(failed ? `planner session: ${failed} failed` : 'planner session: all ok');
exit(failed ? 1 : 0);
