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

/* whether line `i` of a help text is synopsis: in Usage, the first block
 * (the Examples hold command lines too)
 */
const isSynopsis = (l, i, all) => l.startsWith('  /') && !all.slice(0, i).includes('');

const word = w => new RegExp(`(?<![\\w=-])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w=-])`);

/* where `value`, a completion for `line`, stands in the synopsis `text`:
 * [start, length], or null. The word itself, else its placeholder:
 * `preload=4` -> `preload=N`, `only=arch` -> its `arch`, `4000` -> `CHARS`.
 */
function spot(line, text, raw) {
  const value = raw.trim(); /* some completions bring their space */
  const find = w => {
    const m = word(w).exec(text);
    return m && [m.index, w.length];
  };
  /* `/config set KEY ` takes a VALUE, whatever its word */
  if(/^\/config\s+set\s+\S+\s/.test(line)) return find('VALUE');

  const eq = value.indexOf('=');

  if(eq >= 0) {
    const literal = eq < value.length - 1 && find(value);
    if(literal) return literal;

    const m = new RegExp(`(?<![\\w-])${value.slice(0, eq)}=[^\\s\\]]*`).exec(text);
    if(!m) return find('name=value');

    const item = value.slice(eq + 1).split(',').pop();
    const at = item ? word(item).exec(m[0].slice(eq + 1)) : null;

    return at ? [m.index + eq + 1 + at.index, item.length] : [m.index, m[0].length];
  }

  return find(value) ?? (/^\d+$/.test(value) ? find('CHARS') : (find('MODEL') ?? find('ID') ?? find('KEY')));
}

/* helpOrder: the completions for `line` in the order their words stand in
 * the synopsis, those without a place last.
 */
export function helpOrder(line, values) {
  const cmd = /^(\/[a-z-]+)\s/.exec(line)?.[1];
  if(!COMMANDS.includes(cmd)) return values;

  const synopsis = helpFor(cmd).text.split('\n').filter(isSynopsis).join(' ');
  const at = v => spot(line, synopsis, v)?.[0] ?? synopsis.length;

  return values.map((v, i) => [at(v), i, v]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(e => e[2]);
}

const fgSgr = hex => `\x1b[38;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}m`;

/* helpRows: the pane for the typed line.
 *
 *   string  line         '/brief '
 *   number  width, rows  the space there is, borders included
 *   string  mark         the completion to mark in the synopsis, if any
 *
 *   returns  at most `rows` rows, [] for another command
 */
export function helpRows(line, { width, rows, mark }) {
  const cmd = /^(\/[a-z-]+)\s/.exec(line)?.[1];
  if(!COMMANDS.includes(cmd) || rows < 3) return [];

  const inner = width - 2;
  let marked = !mark;
  const text = helpFor(cmd).text.split('\n').flatMap((l, i, all) => {
    const parts = fold(l, inner - 2);
    if(!isSynopsis(l, i, all)) return parts;

    /* the first folded part that holds the marked word */
    return parts.map(part => {
      const at = !marked && spot(line, part, mark);
      if(!at) return part;

      marked = true;
      return `${part.slice(0, at[0])}\x1b[30;43m${part.slice(at[0], at[0] + at[1])}\x1b[0m${part.slice(at[0] + at[1])}`;
    });
  });
  const cut = text.length > rows - 2;
  const keys = mark ? `Tab next · Enter take ${mark.trim()} · Esc` : `Tab completes · Esc close${cut ? ` · /help ${cmd.slice(1)} for the rest` : ''}`;
  const foot = truncate(` ${keys} `, inner);
  const head = ` ${cmd} `;
  const [b, h, r] = [fgSgr(BORDER), fgSgr(HINT), '\x1b[0m'];
  const rule = label => '─'.repeat(Math.max(0, inner - stringWidth(label)));

  return [
    `${b}┌${head}${rule(head)}┐${r}`,
    ...text.slice(0, rows - 2).map(l => `${b}│${r}${pad(` ${l}`, inner)}${b}│${r}`),
    `${b}└${r}${h}${foot}${r}${b}${rule(foot)}┘${r}`,
  ];
}
