/* test-shell-record.js: shell diagnostics and the shell.jsonl rows (lib/shell-record.js) */
import * as std from 'std';
import { detectShellDiag, shellRow, recordShell, readShellRows } from '../lib/shell-record.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-shell-record: ${what}`);
};
const kinds = (o, s) => detectShellDiag(o, s).map(d => d.kind);

check('sh not found', kinds('sh: 1: nosuch: not found', 127).join() === 'not-found');
check('shish not found', kinds('<string>:1:1: nosuch: command not found', 127).join() === 'not-found');
check('shish wording, exit 127', kinds('<string>:1:1: nosuch: No such file or directory', 127).join() === 'not-found');
check('same wording, exit 1 is a missing file', kinds('<string>:1:5: nofile: No such file or directory', 1).join() === 'no-file');
check('a file error with exit 127 stays no-file + not-found', kinds('<string>:1:1: cat: x: No such file or directory', 127).join() === 'no-file,not-found');
check('exit 127 alone', kinds('', 127).join() === 'not-found');
check('syntax', kinds('sh: 1: Syntax error: ")" unexpected', 2).join() === 'syntax');
check('shish syntax', kinds('<string>:2:5: unexpected token `)`', 2).join() === 'syntax');
check('bad substitution', kinds('sh: 1: Bad substitution', 2).join() === 'bad-substitution');
check('permission', kinds('x: Permission denied', 126).join() === 'permission');
check('clean output has none', kinds('hello\nworld', 0).length === 0);
check('a plain failure has no kind', kinds('boom', 1).length === 0);

check('clean run: no row', shellRow({ tool: 'run_command', command: 'true', output: '', status: 0 }) === null);
const row = shellRow({ tool: 'run_command', command: 'false', output: 'a\nb', status: 1 });
check('failed run: a row', row.exit === 1 && row.tail.join() === 'a,b' && row.tool === 'run_command');
check('timeout is a row', shellRow({ tool: 'run_command', command: 'x', output: '', status: 0, timedOut: true }).timedOut === true);

const file = `${std.getenv('TMPDIR') || '/tmp'}/test-shell-record-${Date.now()}.jsonl`;
recordShell({ tool: 'grep', command: 'nosuch', output: 'sh: 1: nosuch: not found', status: 127, root: '/r' }, file);
recordShell({ tool: 'run_command', command: 'ok', output: '', status: 0 }, file);
const rows = readShellRows(file);
check('one row written', rows.length === 1 && rows[0].tool === 'grep' && rows[0].diag[0].kind === 'not-found');
std.remove?.(file);

console.log('test-shell-record: ok');
