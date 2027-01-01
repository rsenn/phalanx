import { exit } from 'std';
import { agentContextLines, agentLoad, plannerLines } from '../lib/planner/pane.js';
import { cmdContextArg } from '../lib/commands/view.js';
import { runtime } from '../lib/session/runtime.js';
import { agentChip } from '../lib/session/state.js';

let failed = 0;
const check = (name, ok) => {
  if(ok) return;
  failed++;
  console.log('FAIL', name);
};
const plain = lines => lines.join('\n').replace(/\x1b\[[\d;]*m/g, '');

check('no planner, no block', plannerLines(new Map()).length === 0 && plannerLines(undefined).length === 0);

const agents = new Map([
  ['agent-2', { id: 'agent-2', model: 'bridge:deepseek', status: { phase: 'worker', since: 1000, task: 't1: add usb_midi.c' } }],
  ['agent-3', { id: 'agent-3', model: 'bridge:gemini', status: null }],
]);
const lines = plannerLines(agents, { width: 40, now: 6000 });

check('name on its pastel chip', lines[1].startsWith(agentChip('agent-2')) && lines[1].includes('\x1b[48;'));
check('what it does and for how long', /worker runs 5/.test(plain(lines)) && plain(lines).includes('t1: add usb_midi.c'));
check('a waiting planner is idle', plain(lines).includes('agent-3  bridge:gemini\n  idle'));
check('a narrow pane cuts nothing', plain(plannerLines(agents, { width: 20, now: 6000 })).includes('t1: add usb_midi.c') && !plain(plannerLines(agents, { width: 20, now: 6000 })).includes('…'));

const named = new Map([['agent-1', { id: 'agent-1', model: 'bridge:deepseek', chatName: 'cb-81924a', status: null }]]);

check('the chat name after the model', plain(plannerLines(named, { width: 40 })).includes('agent-1  bridge:deepseek  cb-81924a\n'));
check('a narrow pane keeps the chat name whole', plain(plannerLines(named, { width: 20 })).split('\n').includes('  cb-81924a'));
check('the model stays whole', [20, 28, 34].every(width => plain(plannerLines(named, { width })).includes('bridge:deepseek')));

const loaded = { id: 'agent-1', session: { messages: [{ role: 'user', content: 'x'.repeat(1500) }, { role: 'assistant', content: 'ok' }] } };

check('turns and size of an agent', agentLoad(loaded).turns === 1 && agentLoad(loaded).size === '2k chars');
check('the context pane names it', plain(agentContextLines(new Map([['agent-1', loaded]]))).includes('agent-1  1 turns 2k chars · /context agent-1') || plain(agentContextLines(new Map([['agent-1', loaded]]))).includes('1 turns 2k chars · /context agent-1'));
check('no agent, no lines', agentContextLines(undefined).length === 0);

/* the command reads the agent's messages, not ours */
runtime.planners = new Map([['agent-1', { ...loaded, model: 'bridge:x' }]]);
runtime.agent = { messages: [{ role: 'user', content: 'mine' }] };
const out = [];
const log = console.log;
console.log = (...a) => out.push(a.join(' '));
await cmdContextArg('/context agent-1');
await cmdContextArg('/context agent-1 show 2');
console.log = log;
check('/context agent-1: its load', plain(out).includes('agent-1 bridge:x: 1 turns, 2 messages'));
check('/context agent-1 show 2: its message', plain(out).includes('ok') && !plain(out).includes('mine'));

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
