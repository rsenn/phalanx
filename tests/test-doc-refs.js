/* test-doc-refs.js: every `doc/NAME.md` that a source or a current document mentions exists */
import { exit, loadFile } from 'std';
import { readdir, stat } from 'quickjs:os';

const files = (dir, ext) => (readdir(dir)[0] ?? []).flatMap(n => {
  if(n === '.' || n === '..') return [];
  const p = `${dir}/${n}`;
  if((stat(p)[0]?.mode & 0o170000) === 0o040000) return n === 'history' ? [] : files(p, ext);
  return ext.test(n) ? [p] : [];
});

/* sample paths, and files of the shish and qjs-lws repositories */
const ELSEWHERE = ['doc/y.md', 'doc/TODO.md', 'doc/X.md', 'doc/WEB-UI.md', 'doc/building.md', 'doc/debug-output.md', 'doc/HARNESS.md', 'doc/proposal-no-setjmp.md', 'doc/DRAFT-key-scopes-2026-12-18.md'];

const missing = [];

for(const f of ['repl.js', 'ctl.js', 'README.md', 'TODO.md', ...files('lib', /\.(js|md)$/), ...files('tools', /\.js$/), ...files('doc', /\.md$/)])
  for(const [ref] of (loadFile(f) ?? '').matchAll(/(?<![\w/.-])doc\/[\w.-]+\.md/g))
    if(!ELSEWHERE.includes(ref) && stat(ref)[1] !== 0) missing.push(`${f}: ${ref}`);

if(missing.length) {
  console.log(`FAIL test-doc-refs:\n${[...new Set(missing)].join('\n')}`);
  exit(1);
}

console.log('ok test-doc-refs');
exit(0);
