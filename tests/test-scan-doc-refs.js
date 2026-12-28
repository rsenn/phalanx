/* scanDocRefs: the references a project's docs make to its files */
import { exit, open } from 'std';
import { chdir, mkdir, remove } from 'os';
import { scanDocRefs } from '../lib/project/doc-refs.js';

const dir = '/tmp/phalanx-test-scan-doc-refs';
mkdir(dir);
const check = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  console.log(`FAIL ${name}: ${JSON.stringify(got)}`);
  exit(1);
};
const paths = (root, text) => {
  const f = open(`${dir}/README.md`, 'w');
  f.puts(text);
  f.close();
  return scanDocRefs(root, ['README.md'], ['lib/a.js']).map(r => r.path);
};

check('relative and backticked', paths(dir, '[a](lib/a.js) `lib/b.js`'), ['lib/a.js', 'lib/b.js']);
check('absolute under an absolute root', paths(dir, `[a](${dir}/lib/a.js)`), ['lib/a.js']);

/* a relative root has no outside to compare an absolute path with */
chdir(dir);
check('absolute and ~ under a relative root', paths('.', '[a](/etc/passwd) `~/x.js` [b](lib/a.js)'), ['lib/a.js']);

remove(`${dir}/README.md`);
remove(dir);
console.log('test-scan-doc-refs: ok');
exit(0);
