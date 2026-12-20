/* test-run-command-sigpipe.js: sigpipe gap parsing and shellIsShish argv-shaping */
import { shellIsShish } from '../lib/run-command.js';
import { detectGaps } from '../lib/shish-gaps.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-shish-gaps: ${what}`);
};
check('detectGaps on a cat sigpipe line',
  JSON.stringify(detectGaps('<string>:1:1: cat: write error: Broken pipe\n')) ===
  JSON.stringify([{ kind: 'sigpipe', builtin: 'cat' }]));

check('shellIsShish() is a boolean', typeof shellIsShish() === 'boolean');

console.log('ok test-run-command-sigpipe');
