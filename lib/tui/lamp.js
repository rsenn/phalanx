/* lamp: the activity indicator of the status bar, a gradient cell saying
 * idle, thinking, tool-call or responding, that swells when it changes
 *
 *   updateLamp(lampState(phase.name, busy), () => tui.drawStatus());
 *   paintLamp()   // ' thinking ' on a violet to pink background
 */
import { clearTimeout, setTimeout } from 'quickjs:os';

export const PULSE_CYCLES = 3;
export const PULSE_CYCLE_MS = 500;
export const PULSE_MS = PULSE_CYCLES * PULSE_CYCLE_MS;

const FRAME_MS = 80;

/* how far towards white the background goes at the top of a swell */
const SWELL = 0.65;

/* left and right end of each gradient; light enough for black text */
const COLORS = {
  idle: [[34, 197, 94], [45, 212, 191]],
  thinking: [[167, 139, 250], [244, 114, 182]],
  'tool-call': [[251, 191, 36], [251, 113, 60]],
  responding: [[34, 211, 238], [129, 140, 248]],
};

const WIDTH = Math.max(...Object.keys(COLORS).map(s => s.length)) + 2;

const PHASES = {
  sending: 'thinking',
  waiting: 'thinking',
  headers: 'thinking',
  reasoning: 'thinking',
  receiving: 'responding',
  streaming: 'responding',
  'tool-call': 'tool-call',
  tool: 'tool-call',
  'sub-agent': 'tool-call',
};

let state = 'idle';
let changedAt = -Infinity;
let timer = null;

/* the lamp's word for a phase; a running turn between two requests is
   thinking, and waiting for the user is idle */
export function lampState(phaseName, busy) {
  if(phaseName === 'you') return 'idle';
  return PHASES[phaseName] ?? (busy ? 'thinking' : 'idle');
}

/* take the new state; on a change `redraw` is called every frame until the
   swelling ends, never from inside this call */
export function updateLamp(next, redraw, now = Date.now()) {
  if(next === state) return false;

  state = next;
  changedAt = now;
  if(timer != null) clearTimeout(timer);

  const tick = () => {
    const done = Date.now() - changedAt >= PULSE_MS;
    timer = done ? null : setTimeout(tick, FRAME_MS);
    redraw();
  };

  timer = setTimeout(tick, 0);
  return true;
}

/* 0 at rest, up to SWELL at the middle of a cycle */
export function swellAt(ms) {
  if(!(ms >= 0 && ms < PULSE_MS)) return 0;
  return (SWELL * (1 - Math.cos((2 * Math.PI * ms) / PULSE_CYCLE_MS))) / 2;
}

export function paintLamp(now = Date.now()) {
  const [from, to] = COLORS[state];
  const lift = swellAt(now - changedAt);
  const left = Math.floor((WIDTH - state.length) / 2);
  const text = (' '.repeat(left) + state).padEnd(WIDTH);

  const cells = [...text].map((ch, i) => {
    const rgb = from.map((c, k) => {
      const v = c + ((to[k] - c) * i) / (WIDTH - 1);
      return Math.round(v + (255 - v) * lift);
    });
    return `\x1b[48;2;${rgb.join(';')}m${ch}`;
  });

  return `\x1b[1;38;2;10;10;10m${cells.join('')}\x1b[0m`;
}
