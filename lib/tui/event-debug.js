/**
 * EventDebug: the TUI input-event popover (Ctrl-X M), as pure functions (no I/O).
 *
 * ```js
 * const ev = parseMouse('\x1b[<64;10;5M');  // { type: 'mouse', kind: 'wheel up', b, x, y, press, mods, raw }
 * const k = parseKey('\x1b[1;5A');          // { type: 'key', kind: 'Ctrl+Up', mods: ['ctrl'], raw }
 * st = inputState(st, ev);                  // { down: ['left'], x, y, mods, key }
 * log = pushEvent(log, ev);                 // newest last, at most `MAX` kept
 * const box = eventDebugLines(log, { state: st, maxWidth: 64, maxHeight: 14 });
 * ```
 *
 * The top lines always show the buttons held, the last cell, the modifiers of the last event and the last key.
 * A terminal does not report modifiers on their own: they are those of the last key or mouse report.
 */
import { pad, stringWidth, truncate } from 'terminal';
import { BORDER, HINT, MUTED } from '../palette.js';
import { placeMenu } from './menu.js';

const CSI = '\x1b[';
const RESET = `${CSI}0m`;
const fgSgr = hex => `${CSI}38;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}m`;

/** the most events the popover keeps */
export const MAX = 200;

const BUTTONS = ['left', 'middle', 'right', 'none'];
const WHEEL = ['wheel up', 'wheel down', 'wheel left', 'wheel right'];

/** an empty state for inputState() */
export const emptyState = () => ({ down: [], x: 0, y: 0, mods: [], key: '' });

/**
 * decodes one SGR mouse report
 *
 * @param {string} raw  e.g. '\x1b[<0;10;5M'
 * @returns {{type: 'mouse', b: number, x: number, y: number, press: boolean, kind: string, mods: string[], raw: string}|null}
 *   `kind`: `left`, `right`, ... plus ` drag` while moving with a button down, `move` with none, `wheel up` ...
 */
export function parseMouse(raw) {
  const m = /<(\d+);(\d+);(\d+)([Mm])/.exec(raw);
  if(!m) return null;

  const b = +m[1];
  const mods = [b & 4 && 'shift', b & 8 && 'alt', b & 16 && 'ctrl'].filter(Boolean);
  let kind;

  if(b & 64) kind = WHEEL[b & 3];
  else if(b & 32) kind = (b & 3) === 3 ? 'move' : `${BUTTONS[b & 3]} drag`;
  else kind = BUTTONS[b & 3];

  return { type: 'mouse', b, x: +m[2], y: +m[3], press: m[4] === 'M', kind, mods, raw };
}

const CSI_NAME = { A: 'Up', B: 'Down', C: 'Right', D: 'Left', H: 'Home', F: 'End', P: 'F1', Q: 'F2', R: 'F3', S: 'F4' };
const TILDE_NAME = { 1: 'Home', 2: 'Insert', 3: 'Delete', 4: 'End', 5: 'PgUp', 6: 'PgDn', 7: 'Home', 8: 'End', 15: 'F5', 17: 'F6', 18: 'F7', 19: 'F8', 20: 'F9', 21: 'F10', 23: 'F11', 24: 'F12' };
const CTRL_NAME = { 0: 'Space', 9: 'Tab', 13: 'Enter', 10: 'Enter (LF)', 27: 'Esc', 28: '\\', 29: ']', 30: '^', 31: '_' };

/* the modifiers of an xterm parameter: 1 + shift(1) alt(2) ctrl(4) meta(8) */
const paramMods = p => [(p - 1) & 1 && 'shift', (p - 1) & 2 && 'alt', (p - 1) & 4 && 'ctrl', (p - 1) & 8 && 'meta'].filter(Boolean);

/**
 * decodes the bytes of one key (what ChatREPL#handleKey gets)
 *
 * @param {string} raw  e.g. '\x1b[1;5A' (Ctrl-Up), '\x01' (Ctrl-A), '\x1bf' (Alt-F), 'x'
 * @returns {{type: 'key', kind: string, name: string, mods: string[], raw: string}}  `kind` is the label shown, e.g. `Ctrl+Alt+Up`
 */
export function parseKey(raw) {
  const ORDER = ['ctrl', 'alt', 'shift', 'meta'];
  const out = (name, list = []) => {
    const mods = [...new Set(list)].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
    return { type: 'key', kind: [...mods.map(m => m[0].toUpperCase() + m.slice(1)), name].join('+'), name, mods, raw };
  };
  let m;

  if((m = /^\x1b\[(?:(\d+))?(?:;(\d+))?([A-DFHPQRS~Z])$/.exec(raw))) {
    if(m[3] === 'Z') return out('Tab', ['shift']);
    const mods = m[2] ? paramMods(+m[2]) : [];
    if(m[3] === '~') return out(TILDE_NAME[m[1]] ?? `CSI ${m[1]}~`, mods);
    return out(CSI_NAME[m[3]], mods);
  }

  if((m = /^\x1bO([ABCDPQRS])$/.exec(raw))) return out(CSI_NAME[m[1]]);
  if(raw === '\x1b') return out('Esc');
  if(raw.length === 2 && raw[0] === '\x1b') {
    const k = parseKey(raw[1]);
    return out(k.name, ['alt', ...k.mods]);
  }

  if(raw === '\x7f' || raw === '\b') return out('Backspace');
  if(raw.length === 1 && raw.charCodeAt(0) < 32) {
    const c = raw.charCodeAt(0);
    if(c === 9 || c === 13 || c === 27) return out(CTRL_NAME[c]);
    return out(c >= 1 && c <= 26 ? String.fromCharCode(64 + c) : CTRL_NAME[c] ?? `^${c}`, ['ctrl']);
  }

  if(raw.length === 1 && raw !== raw.toLowerCase()) return out(raw, ['shift']);
  return out(raw.length > 1 ? `text (${[...raw].length})` : raw);
}

/**
 * the input state after `ev`: buttons down, the last cell, the modifiers of the last event, the last key. A press
 * adds a button, a release removes it; wheel and move events only update the cell.
 *
 * @param {object} st  from emptyState()
 */
export function inputState(st, ev) {
  if(ev.type === 'key') return { ...st, mods: ev.mods, key: ev.kind };

  const base = ev.kind.replace(/ drag$/, '');
  let down = st.down;

  if(BUTTONS.slice(0, 3).includes(base) && !ev.kind.endsWith('drag')) down = ev.press ? [...new Set([...down, base])] : down.filter(k => k !== base);
  else if(ev.kind.endsWith('drag') && !down.includes(base)) down = [...down, base];

  return { ...st, down, x: ev.x, y: ev.y, mods: ev.mods };
}

/** the log with `ev` added at the end, the oldest dropped past MAX; a new array */
export const pushEvent = (log, ev) => [...log, ev].slice(-MAX);

/* control bytes visible: ESC as ^[, others as \xNN */
const show = raw => raw.replace(/[\x00-\x1f\x7f]/g, c => (c === '\x1b' ? '^[' : `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`));

/* one event as a line: "  4 mouse left        shift      v b=  4 x= 10 y=  5" or "  5 key   Ctrl+Up    ctrl       ^[[1;5A" */
const rowText = (ev, n) => {
  const rest = ev.type === 'mouse' ? `${ev.press ? 'v' : '^'} b=${String(ev.b).padStart(3)} x=${String(ev.x).padStart(3)} y=${String(ev.y).padStart(3)}` : show(ev.raw);
  return `${String(n).padStart(3)} ${pad(ev.type, 5)} ${pad(ev.kind, 12)} ${pad(ev.mods.join('+') || '-', 10)} ${rest}`;
};

/**
 * the popover as a box of lines: the state on top, then the newest events at the bottom, a hint line at the foot
 *
 * @param {object[]} log  events from parseMouse() / parseKey(), oldest first
 * @param {object} [o]
 * @param {number} [o.maxWidth]   the box is never wider (cells)
 * @param {number} [o.maxHeight]  the box is never taller (lines)
 * @param {number} [o.total]      events seen so far (the row numbers), default log.length
 * @param {object} [o.state]      inputState(): shown on the top lines, always
 * @returns {{lines: string[], width: number, height: number}}
 */
export function eventDebugLines(log, { maxWidth = 64, maxHeight = 14, total = log.length, state = emptyState() } = {}) {
  const border = fgSgr(BORDER);
  const title = ' input events ';
  const hint = 'Esc close · c clear';
  const head = [
    `buttons: ${pad(state.down.join('+') || 'none', 16)} x=${String(state.x).padStart(3)} y=${String(state.y).padStart(3)}`,
    `mods:    ${pad(state.mods.join('+') || 'none', 16)} (of the last event)`,
    `key:     ${state.key || 'none'}`,
  ];
  const sample = rowText({ type: 'mouse', kind: '', mods: [], b: 0, x: 0, y: 0, press: true, raw: '' }, 0);
  const inner = Math.min(Math.max(8, maxWidth - 2), Math.max(stringWidth(sample) + 2, ...head.map(h => stringWidth(h) + 2), stringWidth(hint) + 2, stringWidth(title) + 4));
  const size = Math.max(1, maxHeight - head.length - 4);
  const shown = log.slice(-size);
  const first = total - shown.length + 1;
  const lines = [`${border}┌${title}${'─'.repeat(Math.max(0, inner - stringWidth(title)))}┐${RESET}`];
  const row = (text, sgr = '') => `${border}│${RESET} ${sgr}${pad(truncate(text, inner - 2), inner - 2)}${sgr ? RESET : ''} ${border}│${RESET}`;
  const rule = `${border}├${'─'.repeat(inner)}┤${RESET}`;

  for(const h of head) lines.push(row(h, `${CSI}1m`));
  lines.push(rule);
  if(!shown.length) lines.push(row('press a key, move, click or scroll', fgSgr(MUTED)));
  shown.forEach((ev, i) => lines.push(row(rowText(ev, first + i))));
  lines.push(rule);
  lines.push(row(hint, fgSgr(HINT)));
  lines.push(`${border}└${'─'.repeat(inner)}┘${RESET}`);
  return { lines, width: inner + 2, height: lines.length };
}

/* EventDebugBox: the input-event popover, lower right of the transcript.
 *
 * ```js
 * const box = new EventDebugBox({ tui, blocked, closeMenu });
 * box.toggle();                // true: open
 * box.add(parseKey('\x1b[A'));
 * ```
 *
 *   function  tui        the Tui to draw into
 *   function  blocked    true while it may not open
 *   function  closeMenu  closes the context menu, which shares the overlay
 */
export class EventDebugBox {
  #state = null; /* { log, total, state } while open */
  #host;

  constructor(host) {
    this.#host = host;
  }

  /* open unless a resize dropped the box, then it is closed too */
  get isOpen() {
    if(this.#state && !this.#host.tui()?.overlay) this.#state = null;
    return !!this.#state;
  }

  /* opens it, a second call closes it; returns whether it is open */
  toggle() {
    if(this.isOpen) return this.close(), false;
    if(this.#host.blocked()) return false;
    this.#host.closeMenu();
    this.#state = { log: [], total: 0, state: emptyState() };
    this.#draw();
    return true;
  }

  close() {
    if(!this.#state) return;
    this.#state = null;
    this.#host.tui()?.setOverlay(null);
  }

  /* adds an event to the log and the state, draws the box again */
  add(ev) {
    const d = this.#state;
    d.log = pushEvent(d.log, ev);
    d.total++;
    d.state = inputState(d.state, ev);
    this.#draw();
  }

  clear() {
    this.#state.log = [];
    this.#draw();
  }

  #draw() {
    const d = this.#state;
    const tui = this.#host.tui();
    const box = eventDebugLines(d.log, { maxWidth: Math.min(tui.width, 64), maxHeight: Math.min(14, tui.top - 1), total: d.total, state: d.state });
    const pos = placeMenu(box, { x: tui.width, y: tui.top }, tui.width, tui.top - 1);
    tui.setOverlay({ lines: box.lines, x: pos.x, y: pos.y });
  }
}
