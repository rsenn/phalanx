/* test-report-busy.js: a report command run while a turn streams (/queue list) reaches the control socket and the web as a
   panel; what it prints after its first await, and the stream's own output, are not captured */
import { out as stdout } from 'std';
import { reportBusy } from '../lib/tui/session-ui.js';
import { runtime } from '../lib/session/runtime.js';
import { formatQueue } from '../lib/tui/prompt-queue.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-report-busy: ${what}`);
};

const written = [];
const outputs = [];
const panels = [];
const streamed = [];

runtime.tui = { active: true, width: 80, rows: 30, write: s => written.push(s), openPanel: t => written.push(t), onPanelRender() {} };
runtime.control = { output: t => outputs.push(t), activity: (k, ev) => k === 'panel' && panels.push(ev), event() {}, update() {} };

/* the command prints at once, then after an await while a stream token arrives in between */
const queue = [];
const run = async () => {
  console.log(formatQueue(queue));
  await new Promise(r => setTimeout(r, 5));
  stdout.puts('late\n');
};

const puts = stdout.puts;
const stream = setTimeout(() => streamed.push(stdout.puts === puts), 1); // the stream writes after the sync part

await reportBusy('/queue list', run);
check('stdout.puts is back', stdout.puts === puts);
check('capturing is off', runtime.capturing === false);
check('control output', outputs.join('') === '(no prompts queued)\n' || outputs.join('').includes('(no prompts queued)'));
check('web panel', panels.length === 1 && String(panels[0].text).includes('(no prompts queued)'));
check('shown in the TUI', written.join('').includes('no prompts queued'));
check('output after the await is not in the panel', !outputs.join('').includes('late'));
check('a write during the await goes to the real stdout', streamed[0] === true);

queue.push('fix x', 'run tests');
outputs.length = 0;
await reportBusy('/queue list', run);
check('queued prompts listed', outputs.join('').includes('queued prompts (2):') && outputs.join('').includes('2. run tests'));

/* a line that is not a report command goes through untouched */
const before = panels.length;
await reportBusy('/nosuchcommand', async () => {});
check('no panel for other lines', panels.length === before);

console.log('test-report-busy: ok');
