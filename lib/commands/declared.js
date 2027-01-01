/* declared: what is generated from the command declarations (spec/).
 *
 * ```js
 * completeDeclared('/proxy', ['keyless']);  // ['apply', 'clear', 'fix']
 * synopsisOf(commandOf('/env'));            // '/env [forget]'
 * ```
 */
import { COMMANDS } from './spec/commands.js';

export const commandOf = name => COMMANDS.find(c => c.name === name || c.aliases?.includes(name));

/* the fixed words that fit after `args` of command `name` */
export function completeDeclared(name, args) {
  const c = commandOf(name);
  const words = args.length === 0 ? c?.words : args.length === 1 && c?.after && Object.hasOwn(c.after, args[0]) ? c.after[args[0]] : [];

  return [...(words ?? [])];
}

export const synopsisOf = (c, name = c.name) => (c.syn ? c.syn.replace(c.name, name) : c.words ? `${name} [${c.words.join('|')}]` : name);

/* the web popup's rows: [name, synopsis, summary, words]; an alias gets its
 * own row */
export function webTable() {
  const words = c => (c.words ?? []).flatMap(w => [w, ...(c.after && Object.hasOwn(c.after, w) ? c.after[w].map(x => `${w} ${x}`) : [])]);

  return COMMANDS.flatMap(c =>
    [c.name, ...(c.aliases ?? [])].map(name => {
      const row = [name, synopsisOf(c, name), name === c.name ? c.summary : `same as ${c.name}`];

      if(c.words) row.push(words(c));

      return row;
    }),
  );
}

export const webSource = () => `/* the slash commands the web input completes: [name, synopsis, short
 * description, argument words]. generated from lib/commands/spec/commands.js:
 * UPDATE=1 qjsm tests/test-declared.js */
const SLASH = [
${webTable()
  .map(r => `  ${JSON.stringify(r)},`)
  .join('\n')}
];
`;
