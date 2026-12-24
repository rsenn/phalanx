/* test-own-cache.js: the tests that record events, cooldowns or ratings leave the user's cache alone */
import { getenv } from 'std';
import { exec, mkdir, readdir, remove } from 'quickjs:os';

const dir = `${getenv('TMPDIR') || '/tmp'}/phalanx-own-cache-check-${Date.now()}`;
const tests = ['failover-log-noise', 'skip-designator', 'availability-paused', 'no-failover', 'events-more'];

mkdir(dir, 0o700);
for(const name of tests) {
  const status = exec(['sh', '-c', `XDG_CACHE_HOME=${dir} qjsm tests/test-${name}.js >/dev/null 2>&1`]);
  const left = readdir(dir)[0].filter(f => f !== '.' && f !== '..');

  if(status !== 0 || left.length) throw new Error(`FAIL test-own-cache: ${name} status ${status}, wrote ${left.join(', ') || 'nothing'}`);
}

remove(dir);
console.log('test-own-cache: ok');
