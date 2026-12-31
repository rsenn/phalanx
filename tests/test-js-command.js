/* test-js-command: /js keeps what the REPL prints for an expression */
import { exit, puts } from 'std';
import { REPL } from 'repl';
import { cmdJs } from '../lib/commands/project.js';
import { runtime } from '../lib/session/runtime.js';

let failed = 0;
const check = (name, ok) => ok || (failed++, puts(`FAIL ${name}\n`));

const repl = Object.create(REPL.prototype);
Object.assign(repl, { resultCount: 0, inspectOptions: { colors: true }, handleCmdEnd() {} });
runtime.repl = repl;
runtime.remote = true;

/* what `/js LINE` hands to console.log, which is what phalanx-ctl gets */
async function js(line) {
  const log = console.log;
  let out = '';
  console.log = (...args) => (out += args.join(' '));
  try {
    await cmdJs(`/js ${line}`);
  } finally {
    console.log = log;
  }
  return out;
}

check('a result is printed', (await js('1+1')) === '2');
check('a promise is shown as one', (await js('Promise.resolve(7).then(n => n * 6)')).includes('Promise'));
check('$n names the result', (await js('$1 + 1')) === '3');
check('an error is printed', (await js('nope()')).startsWith('ReferenceError:'));
check('the printers are put back', !Object.hasOwn(repl, 'printEvalResult'));

puts(`test-js-command: ${failed ? `${failed} failed` : 'ok'}\n`);
exit(failed ? 1 : 0);
