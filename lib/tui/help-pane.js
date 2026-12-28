/* help-pane: a command's help in the rows under the typed line, shown in
 * place of its form with `/config set dialogs false`.
 */
import { helpFor } from '../commands/help-detail.js';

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

/* helpRows: the pane for the typed line.
 *
 *   string  line         '/brief '
 *   number  width, rows  the space there is
 *
 *   returns  at most `rows` rows, [] for another command
 */
export function helpRows(line, { width, rows }) {
  const cmd = /^(\/[a-z-]+)\s/.exec(line)?.[1];
  if(!COMMANDS.includes(cmd)) return [];

  const text = helpFor(cmd).text.split('\n').flatMap(l => fold(l, width));
  const cut = text.length > rows - 1;

  return [...text.slice(0, rows - 1), `\x1b[2mTab completes · Esc close${cut ? ` · /help ${cmd.slice(1)} for the rest` : ''}\x1b[0m`];
}
