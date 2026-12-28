/* test-help-agrees.js: /help, the command registry, the detailed help and the manual name the same commands */
import { loadFile } from 'std';
import { commands } from '../lib/commands/index.js';
import { HELP_TEXT } from '../lib/commands/help-text.js';
import { commandNames } from '../lib/commands/help-detail.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-help-agrees: ${what}`);
};
const readme = loadFile(new URL('../doc/22_MANUAL.md', import.meta.url).pathname);
const inHelp = [...new Set(HELP_TEXT.split('\n').flatMap(l => /^\/([a-z][a-z-]*)/.exec(l)?.[1] ?? []))];
const runs = line => commands.some(c => c[1](line));
/* a command needs a bare form or one argument to be recognised */
const known = n => ['', ' x', ' on', ' 1', ' list'].some(a => runs(`/${n}${a}`));
/* some are run by the input loop, not by the registry: a literal '/name' or a (name|other) pattern there */
const loop = ['../lib/commands/run-line.js', '../lib/tui/chat-repl.js'].map(f => loadFile(new URL(f, import.meta.url).pathname)).join('\n');
const inLoop = n => new RegExp(`(["'\`]/|\\\\/\\(?([a-z-]+\\|)*)${n}(?![a-z-])`).test(loop);

check('a made-up name is run by nothing', !known('nosuch') && !inLoop('nosuch'));
check('the help lists commands', inHelp.length > 30);
const unrun = inHelp.filter(n => !known(n) && !inLoop(n));
check(`in /help, run by nothing: ${unrun}`, !unrun.length);
const unhelped = commandNames().filter(n => !new RegExp(`/${n}(?![a-z-])`).test(HELP_TEXT));
check(`with detailed help, not in /help: ${unhelped}`, !unhelped.length);
const undocumented = inHelp.filter(n => !new RegExp(`/${n}(?![a-z-])`).test(readme));
check(`in /help, not in the manual: ${undocumented}`, !undocumented.length);

console.log(`test-help-agrees: ok (${inHelp.length} commands)`);
