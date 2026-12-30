// lib/agent/edit-recovery.js: what a failed edit call is told. No network, no gateway.
//
//   qjsm tests/test-edit-recovery.js
import { exit, puts } from 'std';
import { nearLines, withRecovery } from '../lib/agent/edit-recovery.js';
import { writeProblem } from '../lib/agent/tool-requests.js';

let failed = 0;
const ok = (name, cond) => {
  puts(`${cond ? 'ok  ' : 'FAIL'} ${name}\n`);
  if(!cond) failed++;
};

const file = 'int\nf(int a) {\n\tif(a)\n\t\treturn 1;\n\treturn 0;\n}\n';

ok('whitespace differs: the block as it reads', nearLines(file, '  if(a)\n    return 1;').includes('Lines 3-4 are the one near match') && nearLines(file, '  if(a)\n    return 1;').endsWith('\tif(a)\n\t\treturn 1;'));
ok('one line of three differs: still found', nearLines(file, '\tif(a)\n\t\treturn 2;\n\treturn 0;').endsWith('\tif(a)\n\t\treturn 1;\n\treturn 0;'));
ok('two equal candidates: no block', !nearLines('a\nb\na\nb\n', '  a\n  b').includes('one near match'));
ok('one line of text: the lines that hold it', nearLines(file, 'return 1;  ').includes('4: \t\treturn 1;'));
ok('nothing alike', nearLines(file, 'zzz\nyyy') === '');

const messages = [
  { role: 'assistant', toolCalls: [{ name: 'read_file', args: { path: 'a.c' } }] },
  { role: 'assistant', toolCalls: [{ name: 'read_file', args: { path: 'lib/b.c' } }, { name: 'grep', args: {} }] },
];
const missing = 'error: the path argument is missing - give the file to change';

ok('no path: the last file read is named', withRecovery('edit_file', {}, missing, messages).endsWith('the file you read last is lib/b.c'));
ok('nothing read: unchanged', withRecovery('edit_file', {}, missing, []) === missing);
ok('other tool: unchanged', withRecovery('grep', {}, missing, messages) === missing);
ok('path given: unchanged', withRecovery('write_file', { path: 'x' }, missing, messages) === missing);
ok('edit_file without path gives that error', /^error: .*path argument is missing/.test(writeProblem('edit_file', { old_string: 'a', new_string: 'b' }, '.')));

exit(failed ? 1 : 0);
