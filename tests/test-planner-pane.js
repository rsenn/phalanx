import { exit } from 'std';
import { plannerLines } from '../lib/planner/pane.js';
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

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
