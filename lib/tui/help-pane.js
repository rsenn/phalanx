/* help-pane: a command's help in a box above the typed line, shown in
 * place of its form with `/config set dialogs false`.
 */
import { pad, stringWidth, truncate } from 'terminal';
import { helpFor } from '../commands/help-detail.js';
import { BORDER, HINT } from '../palette.js';

const COMMANDS = ['/agent', '/planner', '/review', '/brief', '/handoff', '/config'];

/* `line` broken at spaces to `width` columns, its indent kept */
function fold(line, width) {
  const indent = /^\s*/.exec(line)[0];
  const out = [];

  while(line.length > width) {
    const space = line.lastIndexOf(' ', width);
    const at = space > indent.length ? space : width;

    out.push(line.slice(0, at));
    line = indent + line.slice(at).trimStart();
  }
  return [...out, line];
}

const fgSgr = hex => `\x1b[38;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}m`;

/* helpRows: the pane for the typed line.
 *
 *   string  line         '/brief '
 *   number  width, rows  the space there is, borders included
 *
 *   returns  at most `rows` rows, [] for another command
 */
export function helpRows(line, { width, rows }) {
  const cmd = /^(\/[a-z-]+)\s/.exec(line)?.[1];
  if(!COMMANDS.includes(cmd) || rows < 3) return [];

  const inner = width - 2;
  const text = helpFor(cmd).text.split('\n').flatMap(l => fold(l, inner - 2));
  const cut = text.length > rows - 2;
  const foot = truncate(` Tab completes · Esc close${cut ? ` · /help ${cmd.slice(1)} for the rest` : ''} `, inner);
  const head = ` ${cmd} `;
  const [b, h, r] = [fgSgr(BORDER), fgSgr(HINT), '\x1b[0m'];
  const rule = label => '─'.repeat(Math.max(0, inner - stringWidth(label)));

  return [
    `${b}┌${head}${rule(head)}┐${r}`,
    ...text.slice(0, rows - 2).map(l => `${b}│${r}${pad(` ${l}`, inner)}${b}│${r}`),
    `${b}└${r}${h}${foot}${r}${b}${rule(foot)}┘${r}`,
  ];
}
