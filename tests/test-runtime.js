/* test-runtime.js: runtime is a plain object; a property exists once its owner assigns it */
import { runtime } from '../lib/session/runtime.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-runtime: ${what}`);
};

check('empty until an owner assigns', !('zzTest' in runtime));
runtime.zzTest = 1;
check('assigned in place', runtime.zzTest === 1);
const same = runtime;
check('every reader sees it', same.zzTest === 1);
const b = { n: 2 };
runtime.zzObj = b;
check('an object is the same object', runtime.zzObj === b);
runtime.zzTest = null;
check('reassigned in place', same.zzTest === null);
delete runtime.zzTest;
delete runtime.zzObj;
console.log('test-runtime: ok');
