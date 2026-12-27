/* test-planner-block.js: planner input and output stand on the agent's colour, also after a width change */
import { open, loadFile, exit } from 'std';
import { stringWidth } from 'terminal';
import { agentColor, colorAgents } from '../lib/agent-colors.js';
import { bgSgr } from '../lib/ansi.js';
import { plannerBlock } from '../lib/planner/block.js';
import { Tui } from '../lib/tui/tui.js';

let failed = 0;
const check = (name, ok) => {
  if(ok) return;
  failed++;
  console.log('FAIL', name);
};
const strip = s => s.replace(/\x1b\[[\d;]*m/g, '');
const on = bgSgr(agentColor(2));

const lines = plannerBlock('agent-2', 'agent-2 ← planner', `\x1b[34mblue\x1b[0m and\ta tab\n\n${'x'.repeat(50)}`, 30).split('\n');

check('every row on the agent colour', lines.every(l => l.startsWith(on) && l.endsWith('\x1b[0m')));
check('every row the full width less one', lines.every(l => stringWidth(strip(l)) === 29));
check('own colours and tabs are gone', strip(lines[1]).trim() === 'blue and  a tab' && !lines[1].includes('[34m'));
check('a long line is wrapped', lines.filter(l => l.includes('xxx')).length === 2);
check('width 0: not padded', strip(plannerBlock('agent-2', 'h', 'b', 0)) === ' h \n b ');
check('the own name is not painted over the background', colorAgents(lines[0], '') === lines[0]);
check('outside it still is', colorAgents('agent-2', '') !== 'agent-2');

const path = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-planner-block-${Date.now()}.out`;
const out = open(path, 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();

const render = w => plannerBlock('agent-2', 'agent-2 → planner', 'the goal', w);
tui.onPanelWidth(tui.openPanel(render(tui.width)), render);
const row = () => tui.transcript.find(l => l.includes('the goal'));

check('it is in the transcript, on the colour', row()?.includes(on));
const wide = stringWidth(strip(row()));
tui.setPane(() => ['pane']);
check('its name row keeps one colour', !tui.transcript.find(l => l.includes('→ planner')).includes('\x1b[38;2;' + on.slice(7)));
check('drawn again at the narrower width', stringWidth(strip(row())) === tui.width - 1 && tui.width - 1 < wide);
tui.close();

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
