import { commandNote, proposeAgent, proposeCommand, withReply } from '../lib/agent/harness-command.js';
import { withOpenAgents } from '../lib/agent/open-agents.js';
import { TOOLS } from '../lib/agent/tool-schemas.js';
import { parseReview } from '../lib/planner/review-options.js';
import { runtime } from '../lib/session/runtime.js';
import * as std from 'std';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};
const queued = [];
let answer = 0;

runtime.repl = { choose: async () => answer, restoreQueue: l => queued.push(...l) };
runtime.planners = new Map([['agent-1', { model: 'bridge:qwen' }]]);

const line = '/review bridge:deepseek chat=https://chat.deepseek.com/a/chat/s/be7c';

eq('queued', (await proposeCommand(line)).slice(0, 6), 'queued');
eq('as typed', queued, [line]);
eq('the url reaches the agent', parseReview(line.split(' ').slice(1)).open, [line.split(' ')[2]]);
answer = 1;
eq('declined', (await proposeCommand(line)).startsWith('(declined'), true);
for(const no of ['/yolo on', '/agents', '/agent delete agent-1', '/say a b\n/yolo', '/planner bridge:qwen fix it']) eq(`refused: ${no}`, (await proposeCommand(no)).startsWith('error'), true);
eq('nothing else queued', queued.length, 1);
eq('the tool names the open agents', withOpenAgents(TOOLS, runtime.planners).find(t => t.name === 'harness_command').description.includes('agent-1 (bridge:qwen)'), true);

/* a line that does not parse is refused before the user is asked */
answer = 0;
queued.length = 1;
const bad = await proposeCommand('/agent bridge:grok new');
eq('the fault and the usage', [bad.includes('"new" is not name=value'), bad.includes('chat=resume|new')], [true, true]);
for(const no of ['/agent', '/agent bridge:nosite', '/agent say agent-1', '/agent set agent-1 turns=5', '/monitor agent-1 later']) eq(`does not parse: ${no}`, (await proposeCommand(no)).startsWith('error'), true);
eq('none of them queued', queued.length, 1);
eq('set answers at once', await proposeCommand('/agent set agent-1 style=terse', async () => commandNote('agent-1: style=terse')), '[/agent set agent-1 style=terse] ok\nagent-1: style=terse');
eq('grok opens', (await proposeCommand('/agent bridge:grok chat=new')).slice(0, 6), 'queued');
eq('the tool lists the options', TOOLS.find(t => t.name === 'harness_command').description.includes('tools=emulated|recon|native|none'), true);

queued.length = 0;
answer = 0;

/* a quick command: its answer is the result, nothing queued */
const listed = async () => commandNote('agent-1  bridge:qwen');
eq('list answers at once', await proposeCommand('/agent list', listed), '[/agent list] ok\nagent-1  bridge:qwen');
eq('a warning fails it', await proposeCommand('/agent show x', async () => commandNote('no agent x', 'warn')), '[/agent show x] failed\nno agent x');
eq('a throw too', await proposeCommand('/monitor', async () => { throw new Error('boom'); }), '[/monitor] failed\nboom');
eq('nothing queued for those', queued, []);

/* a queued one answers after it ran */
const goal = '/say agent-1 fix it';
await proposeCommand(goal);
queued.length = 0;
await withReply(goal, async () => commandNote('agent-1: done after 2 replies: fixed', 'architect'));
eq('the outcome is the next prompt', queued, [`[${goal}] ok\nagent-1: done after 2 replies: fixed`]);
queued.length = 0;
await withReply(goal, async () => commandNote('typed'));
eq('a typed line is not answered', queued, []);
await proposeCommand(goal);
queued.length = 0;
runtime.stopRequested = true;
await withReply(goal, async () => {});
runtime.stopRequested = false;
eq('none after a stop', queued, []);
await proposeCommand(goal);
queued.length = 0;
await withReply(goal, async () => commandNote('x'.repeat(7000)));
eq('a long outcome is cut', [queued[0].length < 6100, queued[0].includes('\n...\n')], [true, true]);
queued.length = 0;
await proposeAgent('bridge:deepseek', 'monitor=on');
await proposeAgent('bridge:deepseek', 'role=monitor');
eq('a reviewer sets itself up', queued, ['/agent bridge:deepseek role=reviewer monitor=on', '/agent bridge:deepseek role=monitor']);
for(const no of ['bridge:qwen', 'nonsense=1', 'chat=new', 'name=x', 'monitor=on\n/yolo']) eq(`not as options: ${no}`, (await proposeAgent('bridge:deepseek', no)).startsWith('error'), true);
eq('still two', queued.length, 2);

console.log(failed ? `${failed} failed` : 'test-harness-command: ok');
std.exit(failed ? 1 : 0);
