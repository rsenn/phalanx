/* test-tui-panels.js: a live panel is replaced in the transcript where it was written */
import { open } from 'std';
import { Tui } from '../lib/tui/tui.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-tui-panels: ${what}`);
};
const plain = s => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

const out = open('/tmp/phalanx-test-tui.out', 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();

tui.write('before\n');
const id = tui.openPanel('╭ one\n│ a\n╰', 0);
tui.write('after\n');
const lines = () => tui.transcript.map(plain);

check('panel is in the transcript between the lines', lines().join('|').startsWith('before|╭ one|│ a|╰|after'));

check('update in place', tui.updatePanel(id, '╭ one\n│ a\n│ b\n│ c\n╰') && lines().join('|').startsWith('before|╭ one|│ a|│ b|│ c|╰|after'));
check('fewer lines', tui.updatePanel(id, '╭ x\n╰') && lines().join('|').startsWith('before|╭ x|╰|after'));
check('lines written later stay after it', tui.updatePanel(id, '╭ y\n│ 1\n│ 2\n╰') && lines().join('|').includes('╰|after'));

const k = tui.openPanel('╭ verbose\n╰', 1);
check('verbose panel hidden in the compact view', !lines().some(l => l.includes('verbose')));
tui.updatePanel(k, '╭ verbose2\n│ x\n╰');
check('and its update is hidden, too', !lines().some(l => l.includes('verbose')));
tui.setVerbose(true);
check('verbose view shows the updated panel', lines().some(l => l.includes('verbose2')) && lines().includes('│ x'));
tui.setVerbose(false);
check('compact again', !lines().some(l => l.includes('verbose')));

check('unknown panel', tui.updatePanel(9999, 'x') === false && !tui.hasPanel(9999) && tui.hasPanel(id));

for(let i = 0; i < 10100; i++) tui.write(`line ${i}\n`);
check('a panel cut off the history is gone, not an error', tui.updatePanel(id, 'z') === false && !tui.hasPanel(id));

/* a panel with a width callback is drawn again when the transcript width changes (side pane on) */
const t2 = new Tui({ status: () => 'status', out, mouse: false });
t2.start();
const wid = t2.openPanel('w=' + t2.width);
t2.onPanelWidth(wid, w => `w=${w}`);
const w0 = t2.width;
t2.setPane((w, h) => ['pane']);
check('pane narrows the transcript', t2.width < w0 || t2.cols < 80);
check('panel redrawn at the new width', t2.transcript.map(plain).some(l => l === `w=${t2.width}`));
t2.close();

/* a panel that grows and a backfill must not leave the history arrays slow: the trim of a full transcript then
   costs about 20 times as much per row (doc/21_TUI-PERF.md) */
const timeRows = t => {
  const start = Date.now();
  for(let i = 0; i < 1000; i++) t.write(`row ${i}\n`);
  return Date.now() - start;
};
const full = () => {
  const t = new Tui({ status: () => 'status', out, mouse: false });
  t.start();
  for(let i = 0; i < 10100; i++) t.write(`line ${i}\n`);
  return t;
};

const t3 = full();
const fast = timeRows(t3);
const p3 = t3.openPanel('one');
for(let i = 0; i < 100; i++) t3.write('after\n');
t3.updatePanel(p3, 'x\n'.repeat(20));
const grown = timeRows(t3);
check(`trim stays fast after a panel grew (${fast} ms, then ${grown} ms)`, grown < 3 * fast + 100);
t3.close();

const t4 = new Tui({ status: () => 'status', out, mouse: false });
t4.start();
for(let i = 0; i < 5000; i++) t4.write(`line ${i}\n`);
t4.prependHistory([{ kind: 0, text: 'older\n'.repeat(20) }]);
check('backfill goes above the rest', plain(t4.transcript[0]) === 'older' && plain(t4.transcript[21]) === 'line 0');
for(let i = 0; i < 5100; i++) t4.write(`line ${i}\n`);
const back = timeRows(t4);
check(`trim stays fast after a backfill (${fast} ms, then ${back} ms)`, back < 3 * fast + 100);
t4.close();

const long = Array.from({ length: 500 }, (_, i) => `row ${i}`).join('\n');
const big = tui.openPanel('╭ big\n╰', 0);
check('a long panel keeps every line', tui.updatePanel(big, long) && lines().includes('row 499'));

tui.close();
console.log('test-tui-panels: ok');
