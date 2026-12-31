/* test-tui-activity.js: the activity line (spinner) is redrawn at most ~15 times a second; a burst of frames draws the
   first, a clear is always drawn, and the last text is drawn by the next frame after the pause */
import { loadFile, open } from 'std';
import { Tui, PROMPT_SLOT } from '../lib/tui/tui.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-tui-activity: ${what}`);
};

const path = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-activity-${Date.now()}.out`;
const out = open(path, 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();

const count = word => {
  out.flush();
  return (loadFile(path).match(new RegExp(word, 'g')) ?? []).length;
};
const wait = ms => {
  const end = Date.now() + ms;
  while(Date.now() < end);
};

for(let i = 0; i < 20; i++) tui.setActivity(`frame-${i}-x`);
check('a burst of 20 frames draws only the first', count('frame-0-x') === 1 && count('frame-1\\d?-x') === 0 && count('frame-[1-9]-x') === 0);

wait(80);
tui.setActivity('later-x');
check('a frame after the pause is drawn', count('later-x') === 1);

tui.setActivity('');
tui.setActivity('again-x');
wait(80);
tui.setActivity('');
check('a clear is drawn at once, never dropped', count('again-x') === 0);

/* escapes do not count as width: the rule with a coloured spinner is filled to the last column */
const rule = () => (out.flush(), loadFile(path).match(/col-x[^\n]*?(─+)/g)?.at(-1) ?? '');
wait(80);
tui.setActivity('\x1b[22m\x1b[38;2;1;2;3m\u{1FB00}\x1b[39m\x1b[2m col-x');
check('colour is kept', loadFile(path).includes('38;2;1;2;3m\u{1FB00}') || (out.flush(), loadFile(path).includes('38;2;1;2;3m\u{1FB00}')));
check('coloured rule fills the row', rule().split(' ')[1].length === tui.cols - '─ X col-x '.length);

tui.close();

/* the spinner's second row goes into the prompt's slot */
{
  const out2 = open(`${path}.2`, 'w');
  const t = new Tui({ status: () => 'status', out: out2, mouse: false });
  const text = () => (out2.flush(), loadFile(`${path}.2`));
  t.start();
  check('no row is reserved above the rule', t.inputTop === t.top + 1 && t.top === t.rows - t.inputRows - t.statusRows);
  t.drawEditor(`> ${PROMPT_SLOT} $ `, '', 'typed', 5);
  wait(80);
  t.setActivity('MID waiting', 'BOTTOM');
  check('rule and prompt are drawn', ['MID waiting', 'BOTTOM'].every(w => text().includes(w)));
  wait(80);
  t.setActivity('');
  check('cleared: the slot is blank again', t.screenText().split('\n').some(l => l.startsWith('>       $ typed')));
  t.close();
}

/* idle, the slot names the model; the input is laid out with what it holds */
{
  const out3 = open(`${path}.3`, 'w');
  const t = new Tui({ status: () => 'status', out: out3, mouse: false, idleSlot: () => '\x1b[1mprov/model\x1b[0m' });
  const row = () => t.screenText().split('\n').find(l => l.includes('typed'));
  t.start();
  t.drawEditor(`> ${PROMPT_SLOT} $ `, '', 'typed', 5);
  check('the model is in the slot', row().startsWith('> prov/model $ typed'));
  wait(80);
  t.setActivity('MID', 'X');
  check('a one-column spinner takes one column', row().startsWith('> X $ typed'));
  wait(80);
  t.setActivity('MID', 'XXXXX');
  check('and moves on as it grows', row().startsWith('> XXXXX $ typed'));
  t.setActivity('');
  check('the model is back', row().startsWith('> prov/model $ typed'));
  t.close();
}
console.log('test-tui-activity: ok');
