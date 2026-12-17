/* shish gap detection and recording (lib/shish-gaps.js) */
import { setenv, getenv, loadFile } from 'std';
import { rmSync } from 'fs';
import { mkdir } from 'quickjs:os';
import { detectGaps, noteShellGaps, readGaps, summarizeGaps, gapsFile } from '../lib/shish-gaps.js';

let fails = 0;
const eq = (n, got, want) => JSON.stringify(got) === JSON.stringify(want) || (console.log(`FAIL ${n}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`), fails++);

/* real lines from the session logs of 2026-11-25..29 */
eq('grep -r', detectGaps('<string>:1:1: grep: -r: invalid option\nusage: grep [options] <pattern-list>\n'), [{ kind: 'option', builtin: 'grep', option: '-r' }]);
eq('grep -A', detectGaps('<string>:1:58: grep: -A: invalid option'), [{ kind: 'option', builtin: 'grep', option: '-A' }]);
eq('long option', detectGaps('<string>:1:18: grep: --version: invalid option'), [{ kind: 'option', builtin: 'grep', option: '--version' }]);
eq('sed -i', detectGaps('<string>:1:1: sed: -i: invalid option'), [{ kind: 'option', builtin: 'sed', option: '-i' }]);
eq('broken pipe', detectGaps('<string>:1:1: ls: write error: Broken pipe'), [{ kind: 'sigpipe', builtin: 'ls' }]);
eq('syntax', detectGaps('<string>:137:39: unexpected token ('), [{ kind: 'syntax', message: 'unexpected token (' }]);
eq('missing', detectGaps('<string>:1:1: foo: command not found'), [{ kind: 'missing', builtin: 'foo', message: 'command not found' }]);
eq('dedup', detectGaps('<string>:1:1: grep: -r: invalid option\n<string>:2:1: grep: -r: invalid option\n').length, 1);

/* not shish: no prefix, or an ordinary error */
eq('no prefix', detectGaps('grep: -r: invalid option'), []);
eq('system grep', detectGaps("grep: invalid option -- 'r'"), []);
eq('missing file', detectGaps('<string>:1:1: ls: docs: No such file or directory'), []);

/* recording */
const dir = `${getenv('XDG_RUNTIME_DIR') || '/tmp'}/test-shish-gaps-${Date.now()}`;
mkdir(dir, 0o700);
setenv('XDG_CACHE_HOME', dir);
mkdir(`${dir}/phalanx`, 0o700);
setenv('PHALANX_SHELL', 'shish');

noteShellGaps({ tool: 'grep', command: 'grep -rnE x . | head', output: '<string>:1:1: grep: -r: invalid option\n', root: '.' });
noteShellGaps({ tool: 'run_command', command: 'ls | head', output: '<string>:1:1: ls: write error: Broken pipe\n', root: '.' });
noteShellGaps({ tool: 'run_command', command: 'echo (', output: '<string>:1:6: unexpected token (\n', root: '.' });
noteShellGaps({ tool: 'run_command', command: 'ls', output: 'a\nb\n', root: '.' });

const rows = readGaps();
eq('rows', rows.map(r => `${r.kind}:${r.tool}`), ['option:grep', 'sigpipe:run_command', 'syntax:run_command']);
eq('shParses of a real syntax error', rows[2].shParses, false);
eq('summary', summarizeGaps(rows).map(s => s.key), ['option grep -r', 'sigpipe ls']);

rmSync(gapsFile(), { force: true });
rmSync(dir, { recursive: true, force: true });

console.log(fails ? `${fails} failed` : 'ok');
if(fails) throw new Error('test-shish-gaps failed');
