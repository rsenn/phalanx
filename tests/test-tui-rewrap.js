/* test-tui-rewrap.js: opening or closing the split pane wraps the transcript again at the new width */
import { open } from 'std';
import { Tui } from '../lib/tui/tui.js';
import { renderReply } from '../lib/tui/markdown.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-tui-rewrap: ${what}`);
};
const plain = s => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

const out = open('/tmp/phalanx-test-tui-rewrap.out', 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();

if(tui.cols < 80) {
  console.log('test-tui-rewrap: skipped (window under 80 columns)');
} else {
  const long = 'word '.repeat(14).trim(); // 69 cells: one row at 80 columns
  const rows = () => tui.transcript.map(plain).filter(l => l.length);

  tui.write(`${long}\n`);
  check('one row at full width', rows().length === 1 && rows()[0] === long);

  tui.setPane(() => ['pane']);
  check('two rows with the pane open', rows().length >= 2 && rows().every(l => l.length <= tui.width) && rows().join('').replaceAll(' ', '') === long.replaceAll(' ', ''));

  tui.write(`${long}\n`);
  tui.setPane(null);
  check('one row again after the pane closes', rows().length === 2 && rows().every(l => l === long));

  /* a reply's table is laid out again, not cut like text */
  const source = '| name | what it does |\n|---|---|\n| one | ' + 'word '.repeat(20) + '|\n';
  const boxed = () => rows().filter(l => /^[┌│├└]/.test(l));
  const whole = () => boxed().length && boxed().every(l => l.length <= tui.width && /[┐│┤┘]$/.test(l));

  tui.write(renderReply(source, tui.width, { reflow: true }));
  tui.setPane(() => ['pane']);
  check('the table fits beside the pane', whole());
  tui.setPane(null);
  check('and is wide again without it', whole() && boxed()[0].length === Math.min(tui.width, 113));

  tui.setPane(() => ['pane']);
  tui.prependHistory([{ kind: 0, text: renderReply(source, tui.cols, { reflow: true }) }]);
  check('an older table is laid out on arrival', whole());
  tui.setPane(null);
  check('and follows the width', whole());

  tui.write('partial');
  tui.setPane(() => ['pane']);
  tui.setPane(null);
  tui.write(' end\n');
  check('the line being written survives both changes', rows().at(-1) === 'partial end');
}

tui.close();
console.log('test-tui-rewrap: ok');
