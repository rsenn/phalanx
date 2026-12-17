/* test-memo.js: memoTtl serves equal keys from memory for ttl ms, then computes again */
import * as os from 'quickjs:os';
import * as std from 'std';
import { memoTtl } from '../lib/memo.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-memo: ${what}`);
    std.exit(1);
  }
};

let n = 0;
const f = memoTtl(x => ({ x, n: ++n }), x => [x], 80, 2);

const a = f(1);
check('the same key gives the same result', f(1) === a && n === 1);
check('another key is computed', f(2).x === 2 && n === 2);
f(3);
check('the oldest of `size` results is dropped', f(1) !== a);

const b = f(5);
await new Promise(r => os.setTimeout(r, 120));
check('a result older than ttl is computed again', f(5) !== b);

const c = f(7);
f.clear();
check('clear() forgets', f(7) !== c);

const o = {};
const g = memoTtl(() => ({}), (p, q) => [p, q], 1000);
check('keys compare by identity', g(o, 1) === g(o, 1) && g({}, 1) !== g({}, 1));

console.log('test-memo: ok');
