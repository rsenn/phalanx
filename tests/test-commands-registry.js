/* the command registry: names in the order they are tried, shadowing */
import * as std from 'std';
import { commands } from '../lib/commands/index.js';

const check = (what, ok) => {
  if(!ok) { console.log(`FAIL ${what}`); std.exit(1); }
};
const names = commands.map(c => c[0]);
const at = n => names.indexOf(n);

check('78 commands', names.length === 78);
check('names are unique', new Set(names).size === names.length);
const pick = p => commands.find(c => c[1](p))?.[0];
check('limits and exit come first', at('limits') === 0 && at('exit') === 1);
check('/limits x', pick('/limits x') === 'limits');
check('usageHistory before usage', at('usageHistory') < at('usage'));
check('contextTools before contextArg', at('contextTools') < at('contextArg'));
check('contextAll after contextArg, excluded there', at('contextAll') > at('contextArg'));
check('/usage history [DAYS] sums up earlier sessions', pick('/usage history') === 'usageHistory' && pick('/usage history 30') === 'usageHistory');
check('/usage stays usage', pick('/usage') === 'usage' && pick('/usage week') === 'usage');
check('/copy, bare too', pick('/copy') === 'copy' && pick('/copy 3') === 'copy');
check('/monitor, bare too', pick('/monitor') === 'monitor' && pick('/monitor agent-1 off') === 'monitor');
check('/say, bare too', pick('/say') === 'say' && pick('/say agent-1 go') === 'say');
check('/model x', pick('/model x') === 'model' && pick('-m x') === 'model');
check('/context all', pick('/context all') === 'contextAll');
check('/context foo', pick('/context foo') === 'contextArg');
check('/triad refine', pick('/triad refine') === 'triad');
check('/report, bare too', pick('/report') === 'report' && pick('/report 3 by=local') === 'report');
check('/goal, bare too', pick('/goal') === 'goal' && pick('/goal all done') === 'goal');
check('/bg', pick('/bg') === 'bg' && pick('/bg wait bg-1 5') === 'bg')
check('plain text is not a command', pick('hello') === undefined && pick('/nosuch') === undefined);
console.log('test-commands-registry: ok');
