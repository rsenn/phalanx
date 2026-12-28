/**
 * rewrap: the transcript rows wrapped again at another width.
 *
 * ```js
 * const r = rewrapRows({ rows, soft, kinds, owner }, 120);
 * // r.rows, r.soft, r.kinds, r.owner: the same history at 120 columns
 * ```
 *
 * A row ends in a soft wrap when the text hit the width; those rows are
 * joined back into the line they came from and wrapped at the new width.
 * An SGR in effect at the end of a row starts the next one and a reset ends
 * the row (as Tui#write does). Rows of a panel (owner != 0) stay as they are.
 */
import * as terminal from 'terminal';

const { charWidth, stringWidth } = terminal;

const ESC = '\x1b';
const RESET = '\x1b[0m';
const ANSI_AT = /^\x1b(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?|[ -\/]*[0-~])/;
const SGR = /^\x1b\[[\d;]*m$/;

/** the SGR in effect after `text` when it starts with none: '' after a reset */
function sgrAfterJs(text, sgr = '') {
  for(let i = 0; i < text.length;) {
    if(text[i] === ESC) {
      const m = ANSI_AT.exec(text.slice(i));

      if(m) {
        if(SGR.test(m[0])) sgr = /^\x1b\[0?m$/.test(m[0]) ? '' : sgr + m[0];
        i += m[0].length;
        continue;
      }
    }

    i++;
  }

  return sgr;
}

/** `text` (one logical line, SGR only) cut into rows of at most `width` cells; every row but the last is soft */
function wrapLineJs(text, width) {
  const w = Math.max(1, width);
  const rows = [];
  let sgr = '';
  let cur = '';
  let col = 0;

  for(let i = 0; i < text.length;) {
    if(text[i] === ESC) {
      const m = ANSI_AT.exec(text.slice(i));

      if(m) {
        cur += m[0];
        if(SGR.test(m[0])) sgr = /^\x1b\[0?m$/.test(m[0]) ? '' : sgr + m[0];
        i += m[0].length;
        continue;
      }
    }

    const ch = String.fromCodePoint(text.codePointAt(i));
    const cw = charWidth(ch);
    i += ch.length;

    if(cw === 0 && ch < ' ') continue;

    if(col + cw > w) {
      rows.push(cur + (sgr ? RESET : ''));
      cur = sgr;
      col = 0;
    }

    cur += ch;
    col += cw;
  }

  rows.push(cur + (sgr ? RESET : ''));
  return rows;
}

/** the logical line of rows[a..b]: a soft row's closing reset and the SGR the next row starts with are removed */
function join(rows, a, b) {
  let text = rows[a];

  for(let i = a + 1; i <= b; i++) {
    const base = text.endsWith(RESET) ? text.slice(0, -RESET.length) : text;
    const open = sgrAfterJs(base);

    text = open && rows[i].startsWith(open) ? base + rows[i].slice(open.length) : text + rows[i];
  }

  return text;
}

/**
 * @param {object} h          the history: rows, soft (row i ended in a soft wrap), kinds, owner
 * @param {number} width      the new width in cells
 * @returns {object}          the same four arrays at the new width
 */
function rewrapRowsJs({ rows, soft, kinds, owner }, width) {
  const out = { rows: [], soft: [], kinds: [], owner: [] };

  for(let i = 0; i < rows.length;) {
    let j = i;

    if(!owner[i]) while(j + 1 < rows.length && soft[j] && kinds[j + 1] === kinds[i] && !owner[j + 1]) j++;

    const parts = owner[i] ? [rows[i]] : wrapLineJs(join(rows, i, j), width);

    for(const [k, p] of parts.entries()) {
      out.rows.push(p);
      out.soft.push(k < parts.length - 1);
      out.kinds.push(kinds[i]);
      out.owner.push(owner[i]);
    }

    i = j + 1;
  }

  return out;
}

/* the native versions of qjs-modules' terminal module (about 60 times faster on a long history), the JS above when
   the running qjsm is older and lacks them */
export const sgrAfter = terminal.sgrAfter ?? sgrAfterJs;
export const wrapLine = terminal.wrapCells ?? wrapLineJs;
export const rewrapRows = terminal.rewrapRows ?? rewrapRowsJs;

/* a coloured line in rows of `width` cells, cut after a `/` or a space where
 * one fits; the rows after the first are indented by `indent`
 *
 *   wrapAt('1 provider/model-name', 14, 2)  ->  '1 provider/', '  model-name'
 */
export function wrapAt(text, width, indent = 0) {
  const size = s => stringWidth(terminal.stripAnsi(s));
  const rows = [];
  let cur = '';
  let sgr = ''; // in effect at the end of cur
  const room = () => Math.max(1, width - (rows.length ? indent : 0));
  const cut = () => {
    rows.push(sgr ? cur + RESET : cur);
    cur = sgr;
  };

  for(const token of text.split(/(?<=[/ ])/)) {
    if(size(cur) && size(cur + token.trimEnd()) > room()) cut();

    /* longer than a whole row: cut by cells */
    if(size(cur + token.trimEnd()) > room()) {
      const parts = wrapLine(cur + token, room());

      for(const p of parts.slice(0, -1)) rows.push(p);
      cur = parts.at(-1).endsWith(RESET) ? parts.at(-1).slice(0, -RESET.length) : parts.at(-1);
    } else cur += token;

    sgr = sgrAfter(token, sgr);
  }

  cut();
  return rows.map((r, i) => (i ? ' '.repeat(indent) : '') + r);
}

/** task text wrapped at word breaks to `w` columns, at most `max` lines, the last ending in … when cut */
export function wrapTask(text, w, max) {
  const lines = [];
  let line = '';
  for(const word of text.split(/\s+/).filter(Boolean)) {
    if(line && line.length + 1 + word.length > w) lines.push(line), (line = '');
    line = line ? `${line} ${word}` : word;
    while(line.length > w) lines.push(line.slice(0, w)), (line = line.slice(w));
  }
  if(line) lines.push(line);
  if(lines.length <= max) return lines;
  const cut = lines.slice(0, max);
  cut[max - 1] = `${cut[max - 1].slice(0, w - 1)}…`;
  return cut;
}
