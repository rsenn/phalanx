/* test-record.js: /record writes what the TUI draws as asciicast v2 */
import { loadFile, open } from 'std';
import { Tui } from '../lib/tui/tui.js';
import { runtime } from '../lib/session/runtime.js';
import { runSlashCommand } from '../lib/commands/index.js';
import { recordingPath, recordingBadge } from '../lib/tui/recorder.js';
import { isInstant } from '../lib/tui/instant-commands.js';
import { completeArgs } from '../lib/tui/complete-args.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-record: ${what}`);
};

const base = `${process.env.TMPDIR ?? '/tmp'}/phalanx-test-record-${Date.now()}`;
const out = open(`${base}.out`, 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();
tui.write('before the start\n');
runtime.tui = tui;

await runSlashCommand(`/record ${base}.cast`);
check('recording', recordingPath() === `${base}.cast`);
check('the status bar says so', recordingBadge().includes('rec'));
tui.write('after the start\n');
check('on disk while still recording', loadFile(`${base}.cast`).includes('after the start'));
await runSlashCommand('/record off');
check('stopped', recordingPath() === null && recordingBadge() === '');

const [header, ...events] = loadFile(`${base}.cast`).trim().split('\n').map(l => JSON.parse(l));
const shown = events.map(e => e[2]).join('');

check('asciicast v2', header.version === 2 && header.width > 0 && header.height > 0);
check('output events', events.every(([t, code]) => t >= 0 && (code === 'o' || code === 'r')));
check('the screen as it was at the start', shown.includes('before the start'));
check('what came later', shown.includes('after the start'));
check('runs beside a request', isInstant('/record') && isInstant('/screenshot x.txt'));

const before = loadFile(`${base}.cast`);
await runSlashCommand(`/record ${base}.cast`);
check('an existing file is left alone', recordingPath() === null && loadFile(`${base}.cast`) === before);
check('Tab: off or a file', completeArgs('/record', [], '').join() === 'off' && completeArgs('/record', [], 'x') === null);

tui.close();
console.log('test-record: ok');
