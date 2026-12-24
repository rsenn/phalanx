/* test-help-color.js: /help COMMAND colors commands and arguments and changes no text. Needs a terminal:
 * script -qec "qjsm tests/test-help-color.js" /dev/null
 */
import { helpFor, commandNames, subcommandsOf } from '../lib/commands/help-detail.js';
import { colorHelp } from '../lib/commands/help-color.js';
import { piped } from '../lib/ansi.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-help-color: ${what}`);
};

if(piped) console.log('test-help-color: skipped, no terminal');
else {
  for(const n of commandNames()) {
    const { text } = helpFor(n);
    check(`/${n}: same text`, colorHelp(text, subcommandsOf(n)).replace(/\x1b\[\d+m/g, '') === text);
  }

  const seen = (q, word, code) => check(`${q}: ${word} colored`, colorHelp(helpFor(q).text, subcommandsOf(q)).includes(`\x1b[${code}m${word}\x1b[0m`));
  for(const [q, word] of [['brief', 'recon'], ['brief', '/brief'], ['model', 'skip']]) seen(q, word, 36);
  for(const [q, word] of [['brief', 'preload'], ['brief', 'FILE'], ['model', 'tier'], ['model', 'PROVIDER']]) seen(q, word, 33);
  console.log('test-help-color: ok');
}
