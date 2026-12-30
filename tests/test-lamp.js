/* test-lamp.js: the status bar's activity lamp: its word per phase, the swelling after a change */
import { lampState, paintLamp, swellAt, updateLamp, PULSE_CYCLES, PULSE_CYCLE_MS, PULSE_MS } from '../lib/tui/lamp.js';
import { statusLinesNow } from '../lib/tui/session-ui.js';
import { phase } from '../lib/session/state.js';
import { stripAnsi } from 'terminal';
import { setTimeout } from 'quickjs:os';

const eq = (got, want, what) => {
  if(got !== want) throw new Error(`test-lamp: ${what}: ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};

for(const [name, busy, want] of [
  ['idle', false, 'idle'],
  ['idle', true, 'thinking'],
  ['sending', true, 'thinking'],
  ['reasoning', true, 'thinking'],
  ['streaming', true, 'responding'],
  ['tool-call', true, 'tool-call'],
  ['tool', true, 'tool-call'],
  ['sub-agent', true, 'tool-call'],
  ['you', true, 'idle'],
])
  eq(lampState(name, busy), want, `${name} busy=${busy}`);

eq(swellAt(0), 0, 'at rest when it changes');
eq(swellAt(PULSE_MS), 0, 'at rest after the last cycle');
let peaks = 0;
for(let ms = 10; ms < PULSE_MS; ms += 10) if(swellAt(ms) > swellAt(ms - 10) && swellAt(ms) >= swellAt(ms + 10)) peaks++;
eq(peaks, PULSE_CYCLES, 'number of swells');

let draws = 0;
eq(updateLamp('idle', () => draws++), false, 'no change, no pulse');
eq(updateLamp('responding', () => draws++, Date.now()), true, 'change');
eq(draws, 0, 'no redraw from inside the call');
eq(stripAnsi(paintLamp()), ' responding ', 'text');
if(paintLamp(Date.now() + PULSE_CYCLE_MS / 2) === paintLamp(Date.now() + PULSE_MS)) throw new Error('test-lamp: the swell does not change the colours');

/* the bottom status row starts with it, at one width in every state */
const stats = { totals: () => ({ requests: 0, total: 0 }), live: () => [], last: () => null, records: [] };
for(const [name, want] of [['idle', 'idle'], ['streaming', 'responding'], ['tool', 'tool-call']]) {
  phase.name = name;
  const row = stripAnsi(statusLinesNow({ mode: 'auto', root: '.', model: 'm', provider: 'p' }, stats, [], 0, false, null, null, 200)[2]);
  if(!row.slice(0, 12).includes(want.trim())) throw new Error(`test-lamp: row in ${name}: ${row}`);
}

/* the frames stop by themselves: each later change took the redraw over, so count the last one */
let frames = 0;
updateLamp('thinking', () => frames++);
setTimeout(() => {
  const n = frames;
  if(n < 10) throw new Error(`test-lamp: ${n} frames`);
  setTimeout(() => {
    eq(frames, n, 'no frame after the pulse');
    console.log('ok test-lamp');
  }, 300);
}, PULSE_MS + 200);
