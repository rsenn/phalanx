/**
 * MouseDebug: the mouse-event debugging popover, as pure functions (no I/O).
 *
 * ```js
 * const ev = parseMouse('\x1b[<64;10;5M');  // { b, x, y, press, kind: 'wheel up', mods: [], raw }
 * log = pushEvent(log, ev);                   // newest last, at most `MAX` kept
 * const box = mouseDebugLines(log, { maxWidth: 60, maxHeight: 14 });
 * // box.lines: strings with SGR, box.width, box.height
 * ```
 *
 * Open with Ctrl-X M; every SGR report (`ESC [ < b ; x ; y M|m`) the terminal sends is listed with its decoded
 * button, modifiers and cell; Esc closes, `c` clears.
 */
import { pad, stringWidth, truncate } from 'terminal';
import { BORDER, HINT, MUTED } from '../palette.js';

const CSI = '\x1b[';
const RESET = `${CSI}0m`;
const fgSgr = hex => `${CSI}38;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}m`;

/** the most events the popover keeps */
export const MAX = 200;

const BUTTONS = ['left', 'middle', 'right', 'none'];
const WHEEL = ['wheel up', 'wheel down', 'wheel left', 'wheel right'];

/**
 * decodes one SGR mouse report
 *
 * @param {string} raw  e.g. '\x1b[<0;10;5M'
 * @returns {{b: number, x: number, y: number, press: boolean, kind: string, mods: string[], raw: string}|null}
 *   `kind`: `left`, `right`, ... plus ` drag` while moving with a button down, `move` with none, `wheel up` ...
 */
export function parseMouse(raw) {
  const m = /<(\d+);(\d+);(\d+)([Mm])/.exec(raw);
  if(!m) return null;

  const b = +m[1];
  const mods = [b & 4 && 'shift', b & 8 && 'alt', b & 16 && 'ctrl'].filter(Boolean);
  const press = m[4] === 'M';
  let kind;

  if(b & 64) kind = WHEEL[b & 3];
  else if(b & 32) kind = (b & 3) === 3 ? 'move' : `${BUTTONS[b & 3]} drag`;
  else kind = BUTTONS[b & 3];

  return { b, x: +m[2], y: +m[3], press, kind, mods, raw };
}

/** the log with `ev` added at the end, the oldest dropped past MAX; a new array */
export const pushEvent = (log, ev) => [...log, ev].slice(-MAX);

/* one event as a line: "M  left        shift+alt   b=  4   x= 10 y=  5" */
const rowText = (ev, n) => `${String(n).padStart(3)} ${ev.press ? 'v' : '^'} ${pad(ev.kind, 11)} ${pad(ev.mods.join('+') || '-', 10)} b=${String(ev.b).padStart(3)} x=${String(ev.x).padStart(3)} y=${String(ev.y).padStart(3)}`;

/**
 * the popover as a box of lines: the newest events at the bottom, a hint line at the foot
 *
 * @param {object[]} log  events from parseMouse(), oldest first
 * @param {object} [o]
 * @param {number} [o.maxWidth]   the box is never wider (cells)
 * @param {number} [o.maxHeight]  the box is never taller (lines)
 * @param {number} [o.total]      events seen so far (the row numbers), default log.length
 * @returns {{lines: string[], width: number, height: number}}
 */
export function mouseDebugLines(log, { maxWidth = 60, maxHeight = 14, total = log.length } = {}) {
  const border = fgSgr(BORDER);
  const title = ' mouse events ';
  const hint = 'Esc close · c clear';
  const sample = rowText({ kind: '', mods: [], b: 0, x: 0, y: 0, press: true }, 0);
  const inner = Math.min(Math.max(8, maxWidth - 2), Math.max(stringWidth(sample) + 2, stringWidth(hint) + 2, stringWidth(title) + 4));
  const size = Math.max(1, maxHeight - 4);
  const shown = log.slice(-size);
  const first = total - shown.length + 1;
  const lines = [`${border}┌${title}${'─'.repeat(Math.max(0, inner - stringWidth(title)))}┐${RESET}`];
  const row = (text, sgr = '') => `${border}│${RESET} ${sgr}${pad(truncate(text, inner - 2), inner - 2)}${sgr ? RESET : ''} ${border}│${RESET}`;

  if(!shown.length) lines.push(row('move, click or scroll the mouse', fgSgr(MUTED)));
  shown.forEach((ev, i) => lines.push(row(rowText(ev, first + i))));
  lines.push(`${border}├${'─'.repeat(inner)}┤${RESET}`);
  lines.push(row(hint, fgSgr(HINT)));
  lines.push(`${border}└${'─'.repeat(inner)}┘${RESET}`);
  return { lines, width: inner + 2, height: lines.length };
}
