/* test-count-arg.js: the k and M units of numeric command arguments */
import { exit } from 'std';
import { isCount, parseAmount, parseCount } from '../lib/count-arg.js';
import { parseBrief } from '../lib/project/brief-spec.js';
import { parseQueueArg } from '../lib/tui/prompt-queue.js';
import { parseLimitValue } from '../lib/agent/limits.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-count-arg: ${what}`);
    exit(1);
  }
};

check('plain', parseCount('65536') === 65536 && parseCount('0') === 0);
check('k', parseCount('64k') === 65536 && parseCount('64K') === 65536);
check('M', parseCount('2M') === 2097152 && parseCount('1m') === 1048576);
check('fraction of a unit', parseCount('1.5k') === 1536);
check('a count is whole', Number.isNaN(parseCount('2.5')) && !isCount('2.5'));
check('an amount need not be', parseAmount('0.2') === 0.2);
check('garbage', ['', 'k', '-1', '1kk', '1g', '1e3', 'x1', undefined].every(t => Number.isNaN(parseCount(t))));

const spec = parseBrief('explore preload=0 max-chars=64k ctx=1k');
check('/brief options', spec.preload === 0 && spec.chars === 65536 && spec.ctx === 1024);
check('/brief bare size', parseBrief('recon 6k').chars === 6144);
check('/brief from FILE size', parseBrief('from notes.md 8k').chars === 8192 && parseBrief('from notes.md 8k').file === 'notes.md');
check('/brief bad number', /takes a number/.test(parseBrief('preload=many').error));
check('/queue drop', parseQueueArg('drop 1k').n === 1024 && parseQueueArg('pick x').op === 'usage');
check('/limits set', parseLimitValue('readBytes', '64k').value === 65536);
check('/limits keeps fractions and its range', parseLimitValue('staleMinNew', '0.5').value === 0.5 && !!parseLimitValue('readBytes', '-1').error);

console.log('ok test-count-arg');
exit(0);
