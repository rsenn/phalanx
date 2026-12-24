/* help-color: a detailed help text with its commands and arguments colored.
 *
 * ```js
 * colorHelp(helpFor('brief').text, subcommandsOf('brief'));
 * ```
 *
 *   commands, subcommands        cyan
 *   name= keys, PLACEHOLDERS     yellow
 *
 * on a pipe the text comes back unchanged (lib/ansi.js).
 */
import { cyan, yellow } from '../ansi.js';
import { commandNames } from './help-detail.js';

const PLACEHOLDER = 'CHARS|FILE|LIST|NAME|N|TEXT|ID|KEY|VALUE|COMMAND|SUBCOMMAND|PROFILE|MODEL|SPEC|DIR|SIZE|COUNT|PROVIDER|PATTERN|MASK';

export function colorHelp(text, subs = []) {
  const commands = new Set(commandNames());
  const known = new Set(subs);
  /* `/cmd [sub]`, a --flag, or a placeholder; one pass, so no escape is matched */
  const token = new RegExp(`(?<![\\w./~-])/([a-z][a-z-]*)( [a-z][a-z:-]*)?|(?<![\\w-])--[a-z][a-z0-9-]*|(?<![\\w-])[a-z][a-z-]*(?==)|\\b(?:${PLACEHOLDER})\\b`, 'g');
  const paint = line =>
    line.replace(token, (m, cmd, sub) => {
      if(cmd === undefined) return yellow(m);
      if(!commands.has(cmd)) return m;
      /* the second word is colored only when it is one of the subcommands */
      return sub && known.has(sub.slice(1)) ? cyan(m) : `${cyan(`/${cmd}`)}${sub ?? ''}`;
    });

  return text
    .split('\n')
    .map(line => {
      /* a row of a two column table that starts with a subcommand */
      const row = /^( {2})(\(none\)|[a-z][a-z-]*)((?: \S+)?)(  .*|)$/.exec(line);
      if(row && (row[2] === '(none)' || known.has(row[2]))) return `${row[1]}${cyan(row[2])}${paint(row[3])}${paint(row[4])}`;

      /* a usage synopsis: the words of its [a|b|c] choices are subcommands */
      if(/^ {2}\/[a-z]/.test(line)) return paint(line.replace(/(?<=[[|])[a-z][a-z-]*(?=[\]| ])/g, w => (known.has(w) ? `\0${w}\0` : w))).replace(/\0([a-z-]+)\0/g, (_, w) => cyan(w));

      /* the closing list of a command's subcommands */
      const names = /^(Subcommands \([^)]*\): )(.*)$/.exec(line);
      if(names) return paint(names[1]) + names[2].replace(/[a-z][a-z-]*/g, w => cyan(w));

      return paint(line);
    })
    .join('\n');
}
