/* help-pane: a command's help in a box above the typed line, shown in
 * place of its form with `/config set dialogs false`.
 */
import { pad, stringWidth, truncate } from 'terminal';
import { helpFor } from '../commands/help-detail.js';
import { paneSynopsis } from '../planner/agent-options.js';
import { BORDER, HINT } from '../palette.js';

const COMMANDS = ['/agent', '/planner', '/review', '/brief', '/handoff', '/config'];

/* `line` broken at spaces to `width` columns, its indent kept */
function fold(line, width) {
  const indent = /^\s*/.exec(line)[0];
  const out = [];

  while(line.length > width) {
    const space = line.lastIndexOf(' ', width);
    const bar = line.lastIndexOf('|', width - 1) + 1; /* a long list of values */
    const at = space > indent.length ? space : bar > indent.length ? bar : width;

    out.push(line.slice(0, at));
    line = indent + line.slice(at).trimStart();
  }
  return [...out, line];
}

/* paneText: the pane's lines for `cmd`, and how many of them, from the
 * top, are the synopsis the marker moves over.
 */
function paneText(cmd) {
  if(cmd === '/agent' || cmd === '/planner') {
    const lines = paneSynopsis(cmd);
    return { lines, synopsis: lines.length };
  }

  /* the help without its `Usage` row; its first block is the synopsis */
  const lines = helpFor(cmd).text.replace(/^Usage\n/, '').split('\n');
  const end = lines.indexOf('');

  return { lines, synopsis: end < 0 ? lines.length : end };
}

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

  /* `name=value` and `bridge:SITE`: the value inside the name's list */
  const sep = value.search(/[=:]/);

  if(sep >= 0) {
    const literal = sep < value.length - 1 && find(value);
    if(literal) return literal;

    const m = new RegExp(`(?<![\\w-])${value.slice(0, sep + 1)}[^\\s\\]]*`).exec(text);

    if(m) {
      const item = value.slice(sep + 1).split(',').pop();
      const at = item ? word(item).exec(m[0].slice(sep + 1)) : null;

      if(at) return [m.index + sep + 1 + at.index, item.length];
      return [m.index, item ? m[0].length : sep + 1];
    }
    if(value[sep] === '=') return find('name=value');
  }

  return find(value) ?? (/^\d+$/.test(value) ? find('CHARS') : (find('MODEL') ?? find('ID') ?? find('KEY')));
}

/* helpOrder: the completions for `line` in the order their words stand in
 * the synopsis, those without a place last.
 */
export function helpOrder(line, values) {
  const cmd = /^(\/[a-z-]+)\s/.exec(line)?.[1];
  if(!COMMANDS.includes(cmd)) return values;

  const { lines, synopsis: n } = paneText(cmd);
  const synopsis = lines.slice(0, n).join(' ');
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
  const { lines, synopsis } = paneText(cmd);
  let marked = !mark;
  const text = lines.flatMap((l, i) => {
    const at = !marked && i < synopsis && spot(line, l, mark);

    /* \x01 \x02 stand for the colour until the line is folded */
    if(at) {
      marked = true;
      l = `${l.slice(0, at[0])}\x01${l.slice(at[0], at[0] + at[1])}\x02${l.slice(at[0] + at[1])}`;
    }
    return fold(l, inner - 2);
  });

  /* the rows shown, moved down as far as the mark needs */
  const first = Math.max(0, text.findIndex(l => l.includes('\x01')) - (rows - 3));
  const shown = text.slice(first, first + rows - 2).map(l => l.replace('\x01', '\x1b[30;43m').replace('\x02', '\x1b[0m'));
  const cut = text.length > rows - 2;
  const keys = mark ? `Tab next · Enter take ${mark.trim()} · Esc` : `Tab completes · Esc close${cut ? ` · /help ${cmd.slice(1)} for the rest` : ''}`;
  const foot = truncate(` ${keys} `, inner);
  const head = ` ${cmd} `;
  const [b, h, r] = [fgSgr(BORDER), fgSgr(HINT), '\x1b[0m'];
  const rule = label => '─'.repeat(Math.max(0, inner - stringWidth(label)));

  return [
    `${b}┌${head}${rule(head)}┐${r}`,
    ...shown.map(l => `${b}│${r}${pad(` ${l}`, inner)}${b}│${r}`),
    `${b}└${r}${h}${foot}${r}${b}${rule(foot)}┘${r}`,
  ];
}
