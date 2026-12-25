/* test-fluent-progress.js: the estimate rises with time, never reaches 1, learns the speed, and the line keeps its bar */
import { Estimator, barLine } from '../lib/tui/fluent-progress.js';

const ok = (c, what) => {
  if(!c) throw new Error(`test-fluent-progress: ${what}`);
};
const plain = s => s.replace(/\x1b\[[0-9;]*m/g, '');

const e = new Estimator({ rate: 1000 });
e.begin(10000, 0); /* expected 10 s */
ok(e.fraction(0) === 0, 'starts at 0');
const f5 = e.fraction(5000);
const f10 = e.fraction(10000);
ok(f5 > 0.5 && f5 < f10, `rises: ${f5} ${f10}`);
ok(f10 > 0.9 && f10 < 1 && e.fraction(600000) <= 0.98, 'near 1 at the expected time, never 1');
ok(e.eta(4000) === 6 && e.eta(20000) === 0, 'eta');

e.end(20000); /* took 20 s: 500 chars/s observed */
ok(e.rate < 1000 && e.rate > 500, `learned ${e.rate}`);
ok(e.fraction(1) === 0, 'idle after end');

e.begin(2000, 0);
const line = plain(barLine('brief: ./doc/17_ARCHITECTURE.md (6/19, 174333 chars -> ~8546)', e, 80, '#4ade80', 1000));
ok(line.length <= 80 && /\d+%/.test(line) && /[█▏▎▍▌▋▊▉]|·/.test(line) && /left|still/.test(line), `line: ${line}`);
ok(line.startsWith('brief: ./doc/17_ARCHITECTURE.md'), 'text kept when it fits');

console.log('test-fluent-progress: ok');
