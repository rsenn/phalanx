/* test-review.js: /review's report, the reviewer's answers and the commit. */
import { exit, loadFile, open } from 'std';
import { exec, mkdir } from 'quickjs:os';
import { makeOutbound } from '../lib/planner/outbound.js';
import { planChanged, planCommit, planDiff } from '../lib/planner/repo-changes.js';
import { parseReview } from '../lib/planner/review-options.js';
import { reviewMessage, touchedFiles, turnReport } from '../lib/planner/review-report.js';
import { afterReview, gapTasks } from '../lib/planner/review-tasks.js';
import { createPlanSession } from '../lib/planner/session.js';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};
const has = (name, text, part) => eq(`${name}: has ${JSON.stringify(part)}`, String(text).includes(part) || String(text).slice(0, 900), true);
const json = v => '```json\n' + JSON.stringify(v) + '\n```';

const messages = [
  { role: 'user', content: 'x', request: 'make greet() take a name' },
  { role: 'assistant', content: '', toolCalls: [{ id: '1', name: 'edit_file', args: { path: '/p/a.js' } }, { id: '2', name: 'run_command', args: { command: 'qjsm tests/test-a.js' } }] },
  { role: 'tool', toolCallId: '1', content: 'edited' },
  { role: 'tool', toolCallId: '2', content: '(exit 1)\nFAIL greet' },
  { role: 'user', content: '(you changed code that no test has checked)' },
  { role: 'assistant', content: 'done, greet takes a name' },
];

eq('touched', touchedFiles(messages, '/p', ['./b.js', '?', '../c']), ['a.js', 'b.js']);

const text = reviewMessage({ messages, files: ['a.js'], patch: '+greet(name)' });

for(const part of ['USER: make greet() take a name', 'edit_file /p/a.js -> ok', '$ qjsm tests/test-a.js -> exit 1', 'FAIL greet', 'REPLY:\ndone', '+greet(name)', 'VERDICT: approved']) has('report', text, part);
eq('a harness note opens no turn', text.includes('USER: (you'), false);

/* what goes in */
const picked = parseReview(['agent-1', 'history=1', 'include=calls,checks', 'note=watch it', 'may=push', 'a.js b.js']);

eq('words', [picked.who, picked.paths, picked.open, picked.how.history, picked.how.include, picked.errors], ['agent-1', ['a.js', 'b.js'], ['may=push'], 1, ['calls', 'checks'], []]);
eq('a bad value', parseReview(['x', 'files=some']).errors.length, 1);

const slim = reviewMessage({ ...picked.how, messages, files: ['a.js'], patch: '+p' });

eq('left out', ['USER:', 'REPLY:', 'FAIL greet'].filter(p => slim.includes(p)), []);
for(const part of ['edit_file /p/a.js -> ok', '-> exit 1', 'watch it', '+p']) has('slim report', slim, part);

const bare = reviewMessage({ messages, files: ['a.js'], patch: '+p', history: 0, include: ['none'] });

eq('the diff alone', [bare.includes('## turns'), bare.includes('## checks'), bare.includes('+p')], [false, false, true]);

/* reasoning is opt-in; the newest reply goes whole */
const long = `first line\n${'x'.repeat(900)} end`;
const talk = [{ role: 'user', content: 'q', request: 'why?' }, { role: 'assistant', content: long, reasoning: 'because of y' }];

eq('no reasoning by default', reviewMessage({ messages: talk, files: ['a.js'], patch: '+p' }).includes('because of y'), false);
const why = reviewMessage({ ...parseReview(['agent-1', 'include=replies,reasoning']).how, messages: talk, files: ['a.js'], patch: '+p' });
for(const part of ['REASONING:\nbecause of y', `REPLY:\n${long}`]) has('asked for', why, part);

/* the reviewer's answers */
async function review(replies, more = {}) {
  const sent = [];
  const session = createPlanSession({
    transport: async m => (sent.push(m.at(-1).content), replies.shift()),
    recon: { call: async name => ({ title: name, variants: [{ text: 'line one' }] }) },
    outbound: makeOutbound(),
    ...more,
  });

  return { end: await session.review('REVIEW'), sent, session };
}

let r = await review([json({ calls: [{ tool: 'read_file', path: 'a.js' }] }), json({ calls: [{ tool: 'commit', message: 'a: b' }] })]);
eq('read then approve', r.end, { approved: true, message: 'a: b' });
has('the file was sent', r.sent[1], 'line one');
r = await review([json({ done: 'no test' })]);
eq('rejected', r.end, { approved: false, summary: 'no test', gaps: [{ title: 'fix what the review found', prompt: 'no test', check: '' }] });
r = await review(['ok!', 'fine', 'yes', 'sure']);
eq('no usable reply', [r.end.approved, r.sent.length], [false, 4]);
r = await review([], { maxChars: 2 });
eq('a diff that would be cut is not sent', [r.end.approved, r.sent.length], [false, 0]);

r = await review([json({ calls: [{ read: 'gaps', summary: 'two holes', tasks: [{ title: 'sort', prompt: 'sort names', check: 'true' }, { prompt: 'add docs' }] }] })]);
eq('gaps as tasks', r.end.gaps, [{ title: 'sort', prompt: 'sort names', check: 'true' }, { title: 'add docs', prompt: 'add docs', check: '' }]);
eq('no gaps, no summary', gapTasks([], ''), []);

/* what follows a rejected review */
{
  const out = `/mnt/data/tmp/test-review-tasks-${Date.now()}`,
    said = [],
    goals = [],
    offered = [];
  const end = { ok: false, summary: 'two holes', gaps: gapTasks([{ title: 'sort', prompt: 'sort names' }]), root: out };
  const does = k => ({ choose: async (q, c) => (offered.push(c), k), run: async g => goals.push(g), say: t => said.push(t) });

  mkdir(out);
  await afterReview(end, { plan: 'ask' }, does(0));
  has('the round has the gaps', goals[0], '1. sort');
  await afterReview(end, { plan: 'ask' }, does(1));
  has('written on request', said[0], '@handoff/review-');
  await afterReview(end, { plan: 'no', tasks: 'fix' }, does(0));
  await afterReview(end, { plan: 'no', tasks: 'fix' }, does(0));
  eq('a second handoff takes a new name', said.slice(1).map(s => s.split('@')[1]), ['handoff/fix/prompt.txt', 'handoff/fix-2/prompt.txt']);
  eq('status', loadFile(`${out}/handoff/fix/status.md`), '- [ ] T1 task-T1.txt\n');
  has('task', loadFile(`${out}/handoff/fix/task-T1.txt`), 'sort names');
  eq('plan=no starts nothing', goals.length, 1);
  await afterReview(end, {}, { ...does(0), choose: undefined });
  await afterReview({ ...end, ok: true }, { plan: 'yes' }, does(0));
  eq('nobody to ask, or approved: nothing', [goals.length, offered.length], [1, 2]);
  await afterReview(end, { plan: 'yes' }, does(0));
  eq('plan=yes runs unasked', [goals.length, offered.length], [2, 2]);
}
{
  const ran = [];
  const followup = { question: 'q', options: [{ label: 'fix', do: 'plan', goal: 'G' }, { label: 'leave', do: 'none', goal: '' }] };
  const end = { ok: true, summary: 's', gaps: [], root: '/nonexistent', followup };
  const pick = k => ({ choose: async (q, o) => (ran.push([q, o]), k), run: async goal => ran.push(goal), say: () => {} });

  await afterReview(end, {}, pick(0));
  await afterReview(end, {}, pick(1));
  eq('the chosen follow-up is done', ran, [['q', ['fix', 'leave']], 'G', ['q', ['fix', 'leave']]]);

  ran.length = 0;
  await afterReview(end, {}, { ...pick(0), prepare: async o => ({ goal: `${o.goal}, prepared` }) });
  eq('the reviewer\'s goal starts the round', ran[1], 'G, prepared');
}
{
  const no = parseReview(['a', 'recon=no']).how;
  const text = reviewMessage({ ...no, messages: [], files: ['a.js'], patch: '+p' });
  eq('recon=no: no calls offered', [no.recon, text.includes('"calls"'), parseReview(['a']).how.recon], [false, false, true]);
}
eq('options', [parseReview(['a', 'tasks=fix', 'plan=yes']).how.tasks, parseReview(['a']).how.plan, parseReview(['a', 'tasks=../x']).errors.length], ['fix', 'ask', 1]);

/* the planner's rules still go out with the first goal after a review */
const sent = [];
const session = createPlanSession({ transport: async m => (sent.push(m.at(-1).content), json({ done: 'ok' })), recon: {}, outbound: makeOutbound() });

await session.review('REVIEW');
await session.run('the goal');
has('primed after a review', sent[1], 'RULES');

/* the commit, in a scratch repository */
const dir = `/mnt/data/tmp/test-review-${Date.now()}`;
const sh = c => exec(['sh', '-c', c]);
const put = (name, body) => {
  const f = open(`${dir}/${name}`, 'w');
  f.puts(body);
  f.close();
};

mkdir(dir);
sh(`cd ${dir} && git init -q && git config user.email t@t && git config user.name t && echo one > a && echo '*.log' > .gitignore && git add . && git commit -qm init`);
put('a', 'two\n');
put('new', 'n\n');
put('x.log', 'l\n');

const files = await planChanged(dir, ['a', 'new', 'x.log']);

eq('changed, not ignored', files, ['a', 'new']);
eq('all changes', await planChanged(dir, ['.']), ['a', 'new']);
has('diff', await planDiff(dir, files), '+two');
eq('commit', (await planCommit(dir, files, "greet: a name\n\nit's why", { prefix: '' })).ok, true);
sh(`cd ${dir} && git log -1 --format=%s > x.log`);
eq('subject as given', loadFile(`${dir}/x.log`), 'greet: a name\n');
sh(`rm -rf ${dir}`);

/* monitor=on: the latest turn, with the parts asked for */
{
  const turn = [
    { role: 'user', content: 'fix it' },
    { role: 'assistant', content: 'looking', toolCalls: [{ id: '1', name: 'run_command', args: { command: 'make' } }] },
    { role: 'tool', toolCallId: '1', content: '(exit 2)\nboom' },
    { role: 'assistant', content: 'fixed' },
  ];
  const all = turnReport(turn),
    bare = turnReport(turn, { replies: false, tools: false });
  const holds = (t, ...parts) => parts.every(p => t.includes(p));

  if(!holds(all, 'USER: fix it', 'REPLY: looking', 'CALL run_command make\n(exit 2)\nboom', 'REPLY: fixed')) throw new Error(`turn report: ${all}`);
  if(!holds(bare, 'USER: fix it') || bare.includes('REPLY:') || bare.includes('CALL ')) throw new Error(`bare turn report: ${bare}`);
  if(turnReport([]) !== '') throw new Error('an empty turn is not reported');
}

console.log(failed ? `${failed} failed` : 'test-review: ok');
exit(failed ? 1 : 0);
