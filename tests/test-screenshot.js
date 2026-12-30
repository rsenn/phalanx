/* test-screenshot.js: Tui.screenText() is the screen as plain text, and /screenshot FILE writes it */
import { loadFile, open } from 'std';
import { Tui } from '../lib/tui/tui.js';
import { runtime } from '../lib/session/runtime.js';
import { runSlashCommand } from '../lib/commands/index.js';
import { completeArgs } from '../lib/tui/complete-args.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-screenshot: ${what}`);
};

const base = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-screenshot-${Date.now()}`;
const out = open(`${base}.out`, 'w');
const tui = new Tui({ status: () => '\x1b[7mstatus ≋\x1b[0m', out, mouse: false });
tui.start();
tui.write('\x1b[31mfirst ✓\x1b[0m\nsecond line\n');
tui.drawRule();
tui.drawEditor('> ', '  ', 'typed', 5);

let text = tui.screenText(),
  rows = text.split('\n');

check('no escapes', !text.includes('\x1b'));
check('transcript', rows[0] === 'first ✓' && rows[1] === 'second line');
check('input and status at the bottom', rows.at(-3) === '> typed' && rows.at(-2) === 'status ≋');
check('one row per screen row', rows.length === tui.rows + 1);

tui.cols = 100;
tui.setPane(() => ['pane one', 'pane two'], 'test');
rows = tui.screenText().split('\n');
check('pane beside the transcript', rows[0].startsWith('first ✓') && rows[0].endsWith('│ pane one') && rows[0].indexOf('│') === tui.width);

runtime.tui = tui;
await runSlashCommand(`/screenshot ${base}.txt`);
check('file written', loadFile(`${base}.txt`)?.includes('second line'));

/* a progress bar has escapes in it: the rule must still span the full width */
tui.cols = 60;
tui.setProgress('download', 50);
const rule = tui.screenText().split('\n').find(l => l.includes('50%'));
check('the rule with a progress bar spans cols', rule.length === tui.cols && rule.endsWith('─'));
tui.clearProgress();
tui.cols = 100;
tui.write('third line\n');
await runSlashCommand(`/screenshot ${base}.txt`);
check('an existing file is left alone', !loadFile(`${base}.txt`).includes('third line'));
await runSlashCommand(`/screenshot "${base} quoted.txt"`);
check('quoted name', loadFile(`${base} quoted.txt`)?.includes('third line'));
check('Tab: file names', completeArgs('/screenshot', [], '') === null);

tui.close();
console.log('test-screenshot: ok');
