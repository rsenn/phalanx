/* test-planner-block.js: planner input and output stand in a box of the agent's colour, also after a width change */
import { open, loadFile, exit } from 'std';
import { stringWidth } from 'terminal';
import { agentColor, colorAgents } from '../lib/agent-colors.js';
import { bgSgr } from '../lib/ansi.js';
import { plannerBlock, reflow } from '../lib/planner/block.js';
import { printed, ended } from '../lib/planner/run.js';
import { cmdView } from '../lib/commands/view.js';
import { panels } from '../lib/session/state.js';
import { ADD_BACK, DEL_BACK } from '../lib/planner/block-ink.js';
import { runtime } from '../lib/session/runtime.js';
import { Tui } from '../lib/tui/tui.js';

let failed = 0;
const check = (name, ok) => {
  if(ok) return;
  failed++;
  console.log('FAIL', name);
};
const strip = s => s.replace(/\x1b\[[\d;]*m/g, '');
const on = bgSgr('#000000');
const edge = `\x1b[38;2;${bgSgr(agentColor(2)).slice(7)}`;

const lines = plannerBlock('agent-2', 'agent-2 ← planner', `\x1b[34mblue\x1b[0m and\ta tab\n\n${'x'.repeat(50)}`, 30).split('\n');

check('every row on black', lines.every(l => l.startsWith(on) && l.endsWith('\x1b[0m')));
check('a border in the agent colour', lines[0].includes(`${edge}╭─`) && lines[1].includes(`${edge}│`) && lines.at(-1).includes(`${edge}╰`));
check('the title on the agent colour', lines[0].includes(`${bgSgr(agentColor(2))}`) && strip(lines[0]).startsWith('╭─ agent-2 ← planner ─'));
check('the body is not', !lines[1].includes(bgSgr(agentColor(2))));
check('every row the full width less one', lines.every(l => stringWidth(strip(l)) === 29));
check('own colours and tabs are gone', /^│ blue and  a tab +│$/.test(strip(lines[1])) && !lines[1].includes('[34m'));
check('a long line is wrapped', lines.filter(l => l.includes('xxx')).length === 2);
check('width 0: not padded', strip(plannerBlock('agent-2', 'h', 'b', 0)) === '  h  \n b ');

/* markdown, then JSON after REPLY FORMAT, then diff after PATCH_FILE */
const body = '» Goal: x\nrun `git diff`\n{"early": 1}\nREPLY FORMAT: one block\n{"calls": 10}\nPATCH_FILE: `a.js`\n@@\n-old\n+new\nEND_FILE\n-not a diff';
const hl = plannerBlock('agent-2', 'h', body, 60).split('\n');
const at = t => hl.find(l => strip(l).includes(t));
const code = hex => bgSgr(hex).slice(2);

check('the text is unchanged', hl.slice(1, -1).map(l => strip(l).slice(2, -2).trimEnd()).join('\n') === body);
check('markdown: inline code coloured', at('run ').includes('\x1b[38;2;255;207;138m`git diff`'));
check('JSON only after REPLY FORMAT', !at('early').includes('38;2;158;203;255') && at('calls').includes('\x1b[38;2;158;203;255m"calls"'));
check('diff lines have their own background', at('-old').includes(code(DEL_BACK)) && at('+new').includes(code(ADD_BACK)));
check('after END_FILE no diff', !at('-not a diff').includes(code(DEL_BACK)));
check('no reset inside a row', hl.every(l => l.indexOf('\x1b[0m') === l.length - 4));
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
check('drawn again at the narrower width', stringWidth(strip(row())) === tui.width - 1 && tui.width - 1 < wide);

/* the call path of a planner run */
runtime.tui = tui;
for(const [kind, label] of [['harness', '━━▶ planner'], ['planner', '◀━━ planner'], ['preview', 'to go out']]) {
  printed(kind, `text of ${kind}`, 'agent-2');
  const at = tui.transcript.findLastIndex(l => l.includes(`agent-2 ${label}`));

  check(`${kind} is printed as a block`, tui.transcript[at]?.startsWith(on) && tui.transcript[at + 1]?.startsWith(on) && tui.transcript[at + 1].includes(`text of ${kind}`));
  check(`${kind}: the prompt mark only on what went out`, strip(tui.transcript[at + 1]).includes(`❯ text of ${kind}`) === (kind === 'harness'));
}
printed('note', 'busy', 'agent-2');

/* a git diff in a report needs no fence, and ends at the first other line */
const report = ['## changes', 'diff --git a/a.js b/a.js', 'index 1..2 100644', '--- a/a.js', '+++ b/a.js', '@@ -1,2 +1,2 @@', ' same', '-was', '+now', '', '- a bullet'];
const shown = plannerBlock('agent-2', 'h', report.join('\n'), 60).split('\n').slice(1, -1);

check('git diff: the changed lines', shown[7].includes(code(DEL_BACK)) && shown[8].includes(code(ADD_BACK)));
check('git diff: not its file names, nor what follows', [3, 4, 6, 10].every(i => !shown[i].includes(code(DEL_BACK)) && !shown[i].includes(code(ADD_BACK))));

/* gemini names its block javascript */
const fenced = plannerBlock('agent-2', 'h', '```javascript\n{"calls": 1}\n```', 60).split('\n');
check('JSON in a javascript fence', fenced[2].includes('\x1b[38;2;158;203;255m"calls"'));

/* a one-line summary is broken up, and ends in a numbered panel of its own */
check('a numbered list', reflow('Two steps: (1) scan, see 3) below. (2) check.') === 'Two steps:\n\n(1) scan, see 3) below.\n(2) check.');
check('no list from one number', reflow('Python 3. is old.') === 'Python 3. is old.');
const words = `Word ${'word '.repeat(30)}end, e.g. Ab.`;
check('long text in paragraphs, not cut at e.g.', reflow(`${words} ${words} ${words}`) === `${words}\n\n${words}\n\n${words}`);
check('own line breaks stay', reflow('a\n1. b 2. c') === 'a\n1. b 2. c');

ended('agent-4', 'done after 3 replies', 'Plan: (1) a. (2) b.');
const end = tui.transcript.findLastIndex(l => strip(l).includes(`agent-4 done after 3 replies · #${panels.length}`));
check('the summary stands in a numbered block', end >= 0 && strip(tui.transcript[end + 3]).includes('(1) a.'));
check('and is kept for /view', panels.at(-1).title === 'agent-4 done after 3 replies' && panels.at(-1).text === 'Plan:\n\n(1) a.\n(2) b.');

/* a long block is kept whole */
const long = Array.from({ length: 60 }, (_, i) => `row ${i + 1}`).join('\n');
printed('harness', long, 'agent-3');
check('the footer names the panel', tui.transcript.some(l => strip(l).includes(`36 more lines · wheel scrolls · /view ${panels.length}`)));

let paged = null;
runtime.repl = { openPager: (title, text) => (paged = [title, text]) };
await cmdView(`/view ${panels.length}`);
check('/view N shows every line', paged[0].includes('agent-3 ━━▶ planner') && paged[1] === long);
paged = null;
await cmdView(`/view #${panels.length}`);
check('/view #N, as the title says it', paged?.[1] === long);
paged = null;
await cmdView(`/view #${panels.length - 1}`);
check('/view #N is not the last panel', paged?.[0].startsWith(`#${panels.length - 1} `));
paged = null;
await cmdView('/view nonsense');
check('an unreadable argument opens nothing', paged === null);
await cmdView('/view agent-2');
check('/view ID shows that planner only', paged[0] === 'agent-2' && paged[1].includes('text of harness') && paged[1].includes('text of planner') && !paged[1].includes('row 1'));
check('a status note is no block', !tui.transcript.some(l => l.includes('busy') && l.includes(on)));
tui.close();

console.log(failed ? `${failed} failed` : 'ok');
exit(failed ? 1 : 0);
