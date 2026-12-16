/* test-backoff.js: createBackoff behaviour */
import * as std from 'std';
import { createBackoff } from '../lib/gateway/backoff.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-backoff: ${what}`);
    std.exit(1);
  }
};

/* fresh: ready(0) true, state() null */
let b = createBackoff({ base: 120000, max: 600000 });
check('fresh ready', b.ready(0) === true);
check('fresh state', b.state() === null);

/* after fail(1000, 'x'): ready(1000) false, ready(1000 + 120000) true; delay 120000; report true; state().tries === 1 */
const r1 = b.fail(1000, 'x');
check('fail 1 delay', r1.delay === 120000);
check('fail 1 report', r1.report === true);
check('fail 1 tries', r1.tries === 1);
check('fail 1 ready false', b.ready(1000) === false);
check('fail 1 ready after delay', b.ready(1000 + 120000) === true);
check('fail 1 state tries', b.state().tries === 1);

/* second failure same reason: delay 240000, report false */
const r2 = b.fail(1000 + 120000, 'x');
check('fail 2 delay', r2.delay === 240000);
check('fail 2 report', r2.report === false);
check('fail 2 tries', r2.tries === 2);

/* a different reason: report true */
const r3 = b.fail(1000 + 120000 + 240000, 'y');
check('fail 3 diff reason report', r3.report === true);
check('fail 3 delay', r3.delay === 480000);
check('fail 3 tries', r3.tries === 3);

/* delays 120000, 240000, 480000, 600000, 600000 (cap) for 5 failures */
b = createBackoff({ base: 120000, max: 600000 });
let delays = [];
for(let i = 0; i < 5; i++) {
  const r = b.fail(i * 1000, 'same');
  delays.push(r.delay);
}
check('delays cap at max', JSON.stringify(delays) === '[120000,240000,480000,600000,600000]');

/* ok() clears: state() null, ready(0) true, next failure has delay 120000 and report true */
b.ok();
check('ok clears state', b.state() === null);
check('ok clears ready', b.ready(0) === true);
const rAfterOk = b.fail(2000, 'z');
check('after ok delay base', rAfterOk.delay === 120000);
check('after ok report true', rAfterOk.report === true);

console.log('ok test-backoff');