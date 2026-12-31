import * as terminal from 'terminal';
import { charWidth } from 'terminal';

export const ESC = '\x1b';

/* one escape sequence at the start of a string, same set terminal.js strips */
export const ANSI_AT = /^\x1b(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?|[ -\/]*[0-~])/;

export const CSI = ESC + '[';

export const SAVE = ESC + '7';

export const RESTORE = ESC + '8';

/**
 * TABs as spaces up to the next 8-column stop. A TAB moves the terminal's cursor to the stop, but truncate() counts it as
 * one cell, so a row with TABs ran past the right edge and wrapped onto the left edge of the next row (a diff of a file
 * indented with TABs in the split pane).
 */
export function expandTabs(str) {
  if(!str.includes('\t')) return str;

  let out = '',
    col = 0;

  for(let i = 0; i < str.length;) {
    if(str[i] === ESC) {
      const m = ANSI_AT.exec(str.slice(i));
      if(m) {
        out += m[0];
        i += m[0].length;
        continue;
      }
    }

    const ch = String.fromCodePoint(str.codePointAt(i));
    i += ch.length;

    if(ch === '\t') {
      const n = 8 - (col % 8);
      out += ' '.repeat(n);
      col += n;
    } else {
      out += ch;
      col += charWidth(ch);
    }
  }

  return out;
}

/** str cut to `width` cells using terminal.js truncate, escape sequences kept, reset at the end; TABs are expanded first */
export function clip(str, width) {
  return terminal.truncate(expandTabs(str), width, '') + '\x1b[0m';
}

export const goto = (row, col = 1) => `${CSI}${row};${col}H`;

/** str without its first `skip` cells, every escape sequence kept; TABs are expanded first */
export function skipCells(str, skip) {
  const s = expandTabs(str);
  let out = '',
    col = 0;

  for(let i = 0; i < s.length; ) {
    const esc = /^\x1b(?:\[[0-?]*[ -\/]*[@-~]|\][^\x07]*\x07)/.exec(s.slice(i, i + 80));

    if(esc) {
      out += esc[0];
      i += esc[0].length;
      continue;
    }

    const ch = String.fromCodePoint(s.codePointAt(i));
    i += ch.length;
    if(col >= skip) out += ch;
    /* a wide character cut in half leaves a blank */
    else if(col + charWidth(ch) > skip) out += ' ';
    col += charWidth(ch);
  }

  return out;
}

/* a horizontal scrollbar for `width` cells of `total`, shifted by x;
 * null when all of it fits
 */
export function hbar(width, total, x) {
  if(total <= width) return null;

  const size = Math.max(1, Math.round((width * width) / total));
  return { width, total, size, from: Math.round(((width - size) * x) / (total - width)) };
}

export const hbarLine = b => `\x1b[2m${'─'.repeat(b.from)}\x1b[0m${'━'.repeat(b.size)}\x1b[2m${'─'.repeat(b.width - b.from - b.size)}\x1b[0m`;
