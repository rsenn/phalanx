/**
 * screenshot: the rows of the screen as plain Unicode text.
 *
 * ```js
 * screenText({ log: ['\x1b[2mhi\x1b[0m'], width: 4, pane: ['p'], below: ['> '] });
 * // 'hi  │ p\n>'
 * ```
 *
 *   Array   log    transcript rows, with their escapes
 *   number  width  columns of the transcript, where the pane starts
 *   Array   pane   rows of the right-hand pane, null without one
 *   Array   below  rule, input and status rows
 *
 *   returns  the lines, escapes stripped, without trailing blanks
 */
import { stripAnsi, stringWidth } from 'terminal';

export function screenText({ log, width, pane = null, below }) {
  const beside = (row, i) => `${row}${' '.repeat(Math.max(0, width - stringWidth(row)))}│ ${stripAnsi(pane[i] ?? '')}`;
  const top = log.map(stripAnsi);
  const rows = [...(pane ? top.map(beside) : top), ...below.map(stripAnsi)];

  return rows.map(r => r.trimEnd()).join('\n') + '\n';
}
