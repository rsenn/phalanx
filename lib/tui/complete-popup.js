/**
 * complete-popup: the Tab completions as a small bounded box above the input line instead of a list printed into
 * the transcript. Pure functions (no I/O), like menu.js.
 *
 * ```js
 * const box = popupLines(items, { cursor: 0, first: 0 });
 * // box.lines: strings with SGR, box.width, box.height, box.first: the first item shown
 * const r = popupKey('\t', cursor, items.length);   // { cursor } | { action: 'take' | 'close' | 'pass' }
 * ```
 *
 *   string[]  items     the completion labels
 *   number    cursor    the selected item
 *   number    first     the first item shown, moved to keep the cursor in view
 *   number    maxRows   items shown at once (default 10)
 *   number    maxWidth  columns of the box, borders included (default 60)
 *   Set       marked    item indices picked so far; given for a box that
 *                       takes several (picksMany), undefined otherwise
 */
import { pad, stringWidth, truncate } from 'terminal';
import { bgSgr } from '../ansi.js';
import { BORDER, HINT, SELECT_BG } from '../palette.js';

const CSI = '\x1b[';
const RESET = `${CSI}0m`;
const fgSgr = hex => `${CSI}38;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}m`;

/* the lines whose completions are /view panel numbers */
export const panelLine = line => /^\/(view|copy)\s|^\/say\s+\S+\s/.test(line);

/* and of those, the ones that take several numbers at once */
export const picksMany = (line, items) => !/^\/view\s/.test(line) && panelLine(line) && items.some(isNumber);

const isNumber = item => /^\d+ ?$/.test(item);

/* the selection after a toggle or a range step.
 *
 *   object    sel     { marked: Set, anchor: number|null, base: Set|null }
 *   object    r       what popupKey returned
 *   number    cursor  where the cursor was before the key
 *   string[]  items   the completions; only numbers can be marked
 *
 *   returns  the new sel; a plain move ends the range and keeps its marks
 */
export function popupSelect(sel, r, cursor, items) {
  if(r.action === 'toggle') {
    const marked = new Set(sel.marked);

    if(!marked.delete(cursor) && isNumber(items[cursor])) marked.add(cursor);
    return { marked, anchor: null, base: null };
  }

  if(!r.extend) return { marked: sel.marked, anchor: null, base: null };

  const anchor = sel.anchor ?? cursor,
    base = sel.base ?? sel.marked,
    marked = new Set(base);

  for(let i = Math.min(anchor, r.cursor); i <= Math.max(anchor, r.cursor); i++) if(isNumber(items[i])) marked.add(i);
  return { marked, anchor, base };
}

export function popupLines(items, { cursor = 0, first = 0, maxRows = 10, maxWidth = 60, title = 'complete', marked } = {}) {
  const foot = marked ? ' S-↑↓ range · Space mark · Enter take · Esc ' : ' Tab next · Enter take · Esc ';
  const rows = Math.max(1, Math.min(maxRows, items.length));
  const inner = Math.max(24, Math.min(maxWidth - 2, Math.max(marked ? stringWidth(foot) : 0, ...items.map(s => stringWidth(s))) + 2));
  const top = Math.max(0, Math.min(first, cursor, items.length - rows));
  const start = cursor >= top + rows ? cursor - rows + 1 : top;
  const b = fgSgr(BORDER);
  const h = fgSgr(HINT);
  const lines = [];

  const head = ` ${title} ${cursor + 1}/${items.length} ${marked?.size ? `· ${marked.size} marked ` : ''}`;
  lines.push(`${b}┌${head}${'─'.repeat(Math.max(0, inner - stringWidth(head)))}┐${RESET}`);

  for(let i = start; i < start + rows; i++) {
    const text = pad(`${marked?.has(i) ? '✓' : ' '}${truncate(items[i], inner - 2)}`, inner);
    /* a reset inside a coloured row would end the selection's background */
    const row = i === cursor ? `${bgSgr(SELECT_BG)}${text.replaceAll(RESET, `${RESET}${bgSgr(SELECT_BG)}`)}${RESET}` : `${text}${RESET}`;
    lines.push(`${b}│${RESET}${row}${b}│${RESET}`);
  }

  lines.push(`${b}└${RESET}${h}${truncate(foot, inner)}${RESET}${b}${'─'.repeat(Math.max(0, inner - stringWidth(foot)))}┘${RESET}`);

  return { lines, width: inner + 2, height: rows + 2, first: start };
}

/**
 * what a key does while the popup is open: moves the cursor, takes the item, closes it, or `pass` (any other key
 * closes the popup and is handled as usual). `many`: Shift-↑/↓ extend a range, Space and Insert toggle one
 */
export function popupKey(keys, cursor, n, many) {
  const move = d => ({ cursor: (cursor + d + n) % n });

  /* a range stops at the ends instead of wrapping round */
  if(many)
    switch (keys) {
      case '\x1b[1;2A': return { cursor: Math.max(0, cursor - 1), extend: true };
      case '\x1b[1;2B': return { cursor: Math.min(n - 1, cursor + 1), extend: true };
      case ' ': case '\x1b[2~': return { action: 'toggle' };
    }

  switch (keys) {
    case '\t': case '\x1b[B': case '\x0e': return move(1);
    case '\x1b[Z': case '\x1b[A': case '\x10': return move(-1);
    case '\x1b[6~': return { cursor: Math.min(n - 1, cursor + 10) };
    case '\x1b[5~': return { cursor: Math.max(0, cursor - 10) };
    case '\x1b[H': return { cursor: 0 };
    case '\x1b[F': return { cursor: n - 1 };
    case '\r': case '\n': case '\x1b[C': return { action: 'take' };
    case '\x1b': case '\x07': return { action: 'close' };
    default: return { action: 'pass' };
  }
}
