/* declared: what is generated from the command declarations (spec/).
 *
 * ```js
 * completeDeclared('/proxy', ['keyless']);  // ['apply', 'clear', 'fix']
 * synopsisOf(commandOf('/env'));            // '/env [forget]'
 * takesLine('/usage history', '/usage history 30');  // true
 * parseDeclared('/theme', '/theme x');      // { args: ['x'], error: 'usage: ...' }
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

/* every name and alias, for completing the command itself */
export const allNames = () => COMMANDS.flatMap(c => [c.name, ...(c.aliases ?? [])]).sort();

const fits = (line, name, takes = 'args') => {
  if(line === name) return takes !== 'needs';
  if(takes === 'bare') return false;
  if(takes === 'space') return line.startsWith(name) && /^\s/.test(line.slice(name.length));
  if(takes === 'args' || takes === 'needs') return line.startsWith(`${name} `);
  if(takes.tail) return line.startsWith(`${name} ${takes.tail}`);

  return takes.some(w => line === `${name} ${w}`);
};

/* whether dispatch gives `line` to `path`: a command ('/usage') or one of its
 * parts ('/usage history', '/context *') */
export function takesLine(path, line) {
  const [name, part] = path.split(' ');
  const c = commandOf(name);

  if(part === '*') return new RegExp(`^${name}\\s+\\S`).test(line) && line !== `${name} all`;
  if(part) return fits(line, path, c.parts[part]);
  if(c.also && new RegExp(`^/${c.also}(\\s|$)`).test(line)) return true;

  return [c.name, ...(c.aliases ?? []), ...(c.short ? [c.short] : [])].some(n => fits(line, n, c.takes));
}

export const usageOf = name => `usage: ${synopsisOf(commandOf(name))}`;

/* the words after the command name; `error` is the usage line when a closed
 * command got anything but one of its words */
export function parseDeclared(name, line) {
  const c = commandOf(name);
  const args = line.trim().split(/\s+/).slice(1);
  const bad = c.closed && (args.length > 1 || (args.length === 1 && !c.words.includes(args[0])));

  return { args, error: bad ? usageOf(name) : null };
}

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
