/* test-web-commands.js: every command of HELP_TEXT (lib/commands/help-text.js) is in the web popup table, with a synopsis and a description */
import fs from 'fs';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-web-commands: ${what}`);
};
const dir = import.meta.url.replace(/^file:\/\//, '').replace(/[^/]*$/, '');
const read = f => fs.readFileSync(`${dir}${f}`, 'utf8');
const SLASH = new Function(`${read('../web/commands.js')}; return SLASH;`)();
const help = /export const HELP_TEXT = `([^]*?)`;/.exec(read('../lib/commands/help-text.js'))[1];
const names = new Set([...help.matchAll(/(?:^|, )(\/[a-z-]+)/gm)].map(m => m[1]));
const have = new Set(SLASH.map(c => c[0]));

for(const n of names) check(`${n} missing from web/commands.js`, have.has(n));
for(const c of SLASH) {
  check(`${c[0]}: synopsis must start with the name`, c[1].startsWith(c[0]));
  check(`${c[0]}: description missing`, typeof c[2] == 'string' && c[2].length > 0);
}
check('names are unique', have.size == SLASH.length);
/* the view button lights (red) on Raw, not on Monitor */
check('view button lit on raw', read('../web/app.js').includes('$("viewbtn").classList.toggle("on", v == "raw")'));
check('view button lit red', /#viewbtn\.on \{[^}]*#e5352b/.test(read('../web/style.css')));
console.log('test-web-commands: ok', SLASH.length, 'commands');
