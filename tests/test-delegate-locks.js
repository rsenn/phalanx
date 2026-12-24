/* test-delegate-locks.js: two write delegations never own the same file */
import { DelegateLocks, lockPath } from '../lib/agent/delegate-locks.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-delegate-locks: ${what}`);
};

check('plain', lockPath('./lib//a.js') === 'lib/a.js' && lockPath('/r/lib/../x') === 'r/x');

const l = new DelegateLocks();
check('first write takes the file', l.take('a1', 'lib/x.js') === null);
check('again by the same agent', l.take('a1', './lib/x.js') === null);
check('another file is free', l.take('a2', 'tests/t.js') === null);
const hit = l.take('a2', 'lib//x.js');
check('a second writer is told who holds it', hit?.id === 'a1' && hit.path === 'lib/x.js');
check('both are listed', l.list().length === 2);
l.release('a1');
check('released file is free', l.take('a2', 'lib/x.js') === null);
console.log('ok');
