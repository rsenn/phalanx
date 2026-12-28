/* scanDocRefs: the references a project's docs make to its files */
import { exit, open } from 'std';
import { chdir, mkdir, remove } from 'os';
import { docRefList, scanDocRefs } from '../lib/project/doc-refs.js';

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

const ref = (path, docs, exists = true) => ({ path, docs, exists });
check('the list: existing only, most named first', docRefList([ref('b', 1), ref('c', 3), ref('x', 9, false), ref('a', 1)]), 'c (3 docs)\na\nb');
check('the list is capped', docRefList([ref('a', 1), ref('b', 2)], 1), 'b (2 docs)');

const twice = open(`${dir}/b.md`, 'w');
twice.puts('[a](lib/a.js) `lib/a.js`');
twice.close();
paths('.', '[a](lib/a.js) `lib/a.js`');
check('docs counts each naming doc once', scanDocRefs('.', ['README.md', 'b.md'], ['lib/a.js']).map(r => r.docs), [2]);

remove(`${dir}/b.md`);
remove(`${dir}/README.md`);
remove(dir);
console.log('test-scan-doc-refs: ok');
exit(0);
