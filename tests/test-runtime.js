/* test-runtime.js: expose() makes live properties; a setter writes through, a name without one is read-only */
import { runtime, expose } from '../lib/session/runtime.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-runtime: ${what}`);
};

let a = 1;
const b = { n: 2 };
expose({ a: [() => a, v => (a = v)], b: [() => b], later: [() => later] });
check('reads the current value', runtime.a === 1);
a = 5;
check('follows the variable', runtime.a === 5);
runtime.a = 9;
check('a setter writes through', a === 9);
check('an object is the same object', runtime.b === b);
let threw = false;
try {
  'use strict';
  Object.defineProperty({}, 'x', { get: () => 1 });
  runtime.b = 1;
} catch(e) {
  threw = true;
}
check('no setter: assignment does not change it', runtime.b === b);
const later = 'declared after expose';
check('a name declared later is fine (lazy)', runtime.later === later);
console.log('test-runtime: ok');
