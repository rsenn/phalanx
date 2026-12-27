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
check('fits the pane', plain(plannerLines(agents, { width: 20, now: 6000 })).split('\n').every(l => l.length <= 20));

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
