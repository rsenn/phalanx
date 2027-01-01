/* test-replace-declaration.js: lib/agent/replace-declaration.js
 *
 *   qjsm tests/test-replace-declaration.js
 */
import * as std from 'std';
import { loadFile } from 'std';
import { mkdir, remove } from 'quickjs:os';
import { loadParser, replaceDeclaration, declarationsOf } from '../lib/agent/replace-declaration.js';
import { journal, undoJournal, resetJournal, writeProblem } from '../lib/agent/file-edit.js';

let bad = 0;
const check = (name, ok, got) => {
  if(!ok) {
    bad++;
    console.log(`FAIL ${name}${got === undefined ? '' : `\n  ${got}`}`);
  }
};

const root = `${std.getenv('TMPDIR') || '/tmp'}/test-replace-declaration-${Date.now()}`;
mkdir(root);
const SOURCE = `/* adds */
export function add(a, b) {
  return a + b;
}

// the limit
const MAX = 3, MIN = 1;

export class Box {
  get size() { return 1; }
  set size(v) {}

  /* opens it */
  open() {
    return true;
  }
}
`;
const put = text => {
  const f = std.open(`${root}/a.js`, 'w');
  f.puts(text);
  f.close();
};
const run = (name, text, path = 'a.js') => {
  put(SOURCE);
  resetJournal();
  return replaceDeclaration({ path, name, text }, root);
};
const file = () => loadFile(`${root}/a.js`);

check('a parser is found', !!(await loadParser()));

let r = run('add', 'export function add(a, b) {\n  return b + a;\n}\n');
check('a function is replaced', r.startsWith('replaced add in a.js: 3 line(s) by 3\nnow ('), r);
check('the comment above stays', file().startsWith('/* adds */\nexport function add(a, b) {\n  return b + a;\n}\n\n// the limit'), file());
undoJournal();
check('/undo restores it', file() === SOURCE, file());

run('add', '/* sums */\nexport const add = (a, b) => a + b;');
check('a leading comment replaces the old one', file().startsWith('/* sums */\nexport const add = (a, b) => a + b;\n\n// the limit'), file());

run('Box.open', 'open() {\n  return false;\n}');
check('a method gets its indent', file().includes('  /* opens it */\n  open() {\n    return false;\n  }\n}\n'), file());

run('Box.open', '  /* shuts */\n  open() {}');
check('an indented text is kept as given', file().includes('\n\n  /* shuts */\n  open() {}\n}\n'), file());

r = run('nothing', 'function nothing() {}');
check('an unknown name lists the names', r.includes('declares no "nothing". It has: add, MAX, MIN, Box, Box.size'), r);
check('two declarations of one name are refused', run('Box.size', 'get size() {}').includes('declared 2 times'));
check('a shared statement is refused', run('MAX', 'const MAX = 4;').includes('shares its statement'));
r = run('add', 'export function add(a, b) {');
check('a result that does not parse is refused', r.includes('would not parse') && file() === SOURCE && !journal.size, r);
check('only JavaScript', run('add', 'x', 'a.c').includes('.js, .mjs and .cjs only'));

put(SOURCE);
check('the refusal is known before the approval', writeProblem('replace_declaration', { path: 'a.js', name: 'nothing', text: 'x' }, root)?.startsWith('error: a.js declares no'));

remove(`${root}/a.js`);
remove(root);
console.log(bad ? `test-replace-declaration: ${bad} failed` : 'test-replace-declaration: ok');
std.exit(bad ? 1 : 0);
