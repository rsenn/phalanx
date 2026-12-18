/* test-delegate-check.js: cited files that do not exist are reported */
import { missingPaths, checkNote, docDensity } from '../lib/agent/delegate-check.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-delegate-check: ${what}`);
};
const root = '.';

check('existing files pass', missingPaths('see `lib/agent/peer.js` and `README.md`', root).length === 0);
check('missing one reported', missingPaths('see `lib/agent/peer.js`, `lib/nope.js`, `lib/nope.js`', root).join() === 'lib/nope.js');
check('versions, words and urls are no paths', missingPaths('use `1.4.2`, `bun`, `example.com`, `foo()`', root).length === 0);
check('note names them', /do not exist: x\/y\.js/.test(checkNote('`x/y.js`', root)));
check('no note when fine', checkNote('`README.md`', root) === '');
const good = '## A\n' + '| flag | meaning |\n|---|---|\n| -a | all |\n'.repeat(1) + 'x'.repeat(1600);
check('dense doc passes', docDensity(good).problems.length === 0 && docDensity(good).rows === 1);
check('stub flagged', docDensity('## A\nTBD').problems.length >= 3);
console.log('ok');
