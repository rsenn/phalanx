/* test-outline.js: outlineOf lists definitions with line numbers per file type */
import { outlineOf } from '../lib/agent/outline.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-outline: ${what}`);
};
const c = 'int x;\n\nstatic int tar_next(struct tar *t,\n                   int a)\n{\n  if(a) return 1;\n  return 0;\n}\n\nvoid tar_close(struct tar *t) {\n}\n#define MAX 4\n';
const o = outlineOf(c, 'a.c');
check('c function with a wrapped signature', /^3: static int tar_next/m.test(o));
check('c function on one line', /^10: void tar_close/m.test(o));
check('c macro', /^12: #define MAX/m.test(o));
check('c if is not a definition', !/if\(a\)/.test(o));
const j = outlineOf('export function a() {}\nconst b = async (x) => x;\nclass K {\n  run(a) {\n  }\n}\n', 'a.js');
check('js function, arrow, class and method', ['1: export function a', '2: const b', '3: class K', '4: run(a)'].every(s => j.includes(s)));
check('markdown headings', outlineOf('# A\ntext\n## B\n', 'a.md') === '1: # A\n3: ## B');
check('unknown type says so', /no outline/.test(outlineOf('x', 'a.bin')));
console.log('test-outline: ok');
