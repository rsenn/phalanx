/* test-brief-cache.js: the brief cache is keyed by the absolute root, so "." in two directories never shares an entry */
import { getenv, setenv } from 'std';
import { chdir, getcwd, mkdir } from 'quickjs:os';
import { lastBrief, storeBrief } from '../lib/project/project-brief.js';

const base = `${getenv('TMPDIR') || '/tmp'}/test-brief-cache-${Date.now()}`;
setenv('XDG_CONFIG_HOME', `${base}/cfg`);
mkdir(base, 0o755);
for(const d of ['cfg', 'a', 'b']) mkdir(`${base}/${d}`, 0o755);

const ok = (c, what) => {
  if(!c) throw new Error(`test-brief-cache: ${what}`);
};
const home = getcwd()[0];

try {
  chdir(`${base}/a`);
  storeBrief('.', 'brief of a', 'm');
  chdir(`${base}/b`);
  ok(lastBrief('.') === null, 'b sees the brief of a through "."');
  storeBrief('.', 'brief of b', 'm');
  chdir(`${base}/a`);
  ok(lastBrief('.')?.brief === 'brief of a', 'a lost its brief');
  ok(lastBrief(`${base}/a`)?.brief === 'brief of a', 'the absolute path does not find the "." entry');
} finally {
  chdir(home);
}

console.log('test-brief-cache: ok');
