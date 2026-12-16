/**
 * abbreviate: a long text cut to a share of the screen.
 *
 * ```js
 * abbreviate(text, { cols: 100, rows: 40 })
 * // up to 20 rows (half the screen) of head, then
 * // '... 12 more lines, 5210 chars (verbose shows all)'
 * ```
 */

/**
 * Text that fits in half the screen comes back as it is; a longer one keeps
 * its first rows and says how much was left out. Wrapped rows count.
 *
 * @param {string} text
 * @param {object} o
 * @param {number} o.cols      terminal columns
 * @param {number} o.rows      terminal rows
 * @param {number} [o.share]   part of the screen allowed, default 0.5
 * @returns {string}
 */
export function abbreviate(text, { cols, rows, share = 0.5 }) {
  const max = Math.max(3, Math.floor(rows * share));
  const width = Math.max(20, cols - 10);
  const lines = String(text).split('\n');
  const out = [];
  let used = 0;
  let at = 0;

  for(; at < lines.length; at++) {
    const need = Math.max(1, Math.ceil(lines[at].length / width));
    if(used + need > max) break;
    out.push(lines[at]);
    used += need;
  }

  if(at >= lines.length) return String(text);

  /* one line longer than the allowance: its head is kept */
  if(out.length === 0) {
    out.push(lines[0].slice(0, width * (max - 1)));
    at = 1;
  }

  const hidden = lines.length - at;
  const chars = String(text).length - out.join('\n').length;
  return `${out.join('\n')}\n... ${hidden ? `${hidden} more line${hidden === 1 ? '' : 's'}, ` : ''}${chars} more chars (verbose shows all)`;
}

// Moved from repl.js
export const oneLine = (s, n = 90) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);
