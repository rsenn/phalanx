/* tools/command-comments.js: the comment of every command function in lib/commands/*.js, from the /help text.
 *
 *   bun tools/command-comments.js [--yes] [HELP_SOURCE]
 *
 * For each `export async function cmdX(prompt[, ctx])` without a comment above it, finds the line of HELP_TEXT that
 * describes the command (cmdUsageHistory -> /usage history, cmdHandoffModel -> /handoff-model) and writes
 *
 *   /* /undo - restore every file the model changed during the last prompt.
 *    *
 *    *   string  prompt  the typed line
 *    *   Object  ctx     what `main` shares: opts, tui
 *    *\/
 *
 * Dry run unless --yes. Lowercase start, 75 columns, as CLAUDE.md asks.
 */
import fs from 'fs';
import path from 'path';

const args = process.argv.slice(2);
const yes = args.includes('--yes');
const redo = args.includes('--redo'); /* write the comments this tool wrote earlier again */
const helpFile = args.find(a => !a.startsWith('--')) ?? 'repl.js';
const dir = 'lib/commands';

const helpSrc = fs.readFileSync(helpFile, 'utf8');
const help = new Map();
/* the text runs to the line that ends the template; a `${...}` inside it holds backticks of its own */
const m = /const HELP_TEXT = `([\s\S]*?)`;\n/.exec(helpSrc);
for(const line of (m?.[1] ?? '').split('\n')) {
  const h = /^(\/[a-z][\w-]*(?: [a-z][\w-]*)?)(?:[^-\n]*?)\s+- (.*)$/.exec(line);
  if(h) help.set(h[1], h[2]);
}

const kebab = s => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const wrap = (text, width) => {
  const out = [];
  let cur = '';
  for(const w of text.split(/\s+/)) {
    if(cur && (cur + ' ' + w).length > width) {
      out.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if(cur) out.push(cur);
  return out;
};

const lowerFirst = t => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);

let changed = 0;
for(const f of fs.readdirSync(dir).filter(x => x.endsWith('.js'))) {
  const file = path.join(dir, f);
  let text = fs.readFileSync(file, 'utf8');
  const re = /(^|\n)(?<before>(?:\/\*[\s\S]*?\*\/\n|\/\/[^\n]*\n)?)export async function (?<name>cmd[A-Z]\w*)\((?<params>[^)]*)\)/g;
  text = text.replace(re, (all, nl, _b, _n, _p, _o, _s, groups) => {
    const { before, name, params } = groups;
    /* a comment that only says `/x command.` is a placeholder from an earlier run: written again */
    if(before && !/^\/\* \/[^\n]* command\.\n/.test(before) && !(redo && /the line the user typed/.test(before))) return all;

    const words = name.slice(3).replace(/(Arg|\d+)$/, '').split(/(?=[A-Z])/).map(w => w.toLowerCase());
    const key = [`/${words.join(' ')}`, `/${words.join('-')}`, `/${words[0]}`].find(k => help.has(k));
    /* the help line, cut at its first clause: a comment is 4 lines at most */
    const short = key ? lowerFirst(help.get(key)).split(/(?<=[a-z)])[.;:] | \(/)[0].replace(/\.$/, '').slice(0, 150) : '';
    const what = key ? `${key} - ${short}` : `/${words.join(' ')} command`;
    const lines = wrap(`${what}.`, 72);
    const body = ['/* ' + lines[0], ...lines.slice(1).map(l => ` * ${l}`), ' *', ' *   string  prompt  the line the user typed'];
    if(/\bctx\b/.test(params)) body.push(' *   Object  ctx     what `main` shares with it, see makeCtx in repl.js');
    body.push(' */');
    changed++;
    return `${nl}${body.join('\n')}\nexport async function ${name}(${params})`;
  });
  if(yes) fs.writeFileSync(file, text);
  else console.log(text.split('\n').filter((l, i, a) => /^\/\*|^ \*|^export async function/.test(l)).join('\n'));
}
console.error(`${changed} comment(s) ${yes ? 'written' : 'would be written (--yes)'}`);
