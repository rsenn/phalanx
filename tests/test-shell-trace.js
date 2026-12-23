/* test-shell-trace.js: lib/shell-trace.js on a canned trace, and runCommand against a traced shish when PHALANX_SHELL_TRACE is set */
import * as std from 'std';
import { analyzeTrace, field, parseLine, timingDiagram } from '../lib/shell-trace.js';
import { shellRow } from '../lib/shell-record.js';
import { runCommand } from '../lib/run-command.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-shell-trace: ${what}`);
};

const TRACE = `[10:1 t=100.000000] sh.start(argc=3, argv=["shish", "-c", "x"], pid=10, ppid=1)
[10:1 t=100.000100] eval.simple_command(loc="<string>:1:1", nassign=0, nredir=0, bgnd=0)
[10:1 t=100.000200] exec.lookup(name="nosuch", mask=0, cache=miss, kind=H_PROGRAM, path=NULL, errno=2)
[10:1 t=100.000300] eval.simple_command(loc="<string>:1:9", nassign=0, nredir=0, bgnd=0)
[10:1 t=100.000400] exec.command(kind=H_PROGRAM, name="sleep", path="/usr/bin/sleep", argc=2, argv=["sleep", "0.5"], flag=0)
[10:1 t=100.000500] sh.forked(old=10, new=11)
garbage line that is not a trace
[10:1 t=100.500900] exec.program.status(path="/usr/bin/sleep", pid=11, wait=0x0, exit=0)
[10:1 t=100.501000] eval.simple_command(loc="<string>:1:20", nassign=0, nredir=0, bgnd=0)
[10:1 t=100.501100] exec.command(kind=H_BUILTIN, name="echo", path=NULL, argc=2, argv=["echo", "a, b"], flag=0)
[10:1 t=100.501200] builtin.status(name="echo", status=0)
[10:1 t=100.501300] expand.arith.unsupported(kind=ARITH_TERNARY)
[10:1 t=100.501400] exec.program.execve_failed(errno=13, path="/tmp/noexec")
`;

check('parseLine', parseLine('[7:2 t=1.5] a.b(x=1)').ev === 'a.b' && parseLine('[7:2] a.b => 3').t === null && parseLine('nope') === null);
check('field: string, list, number', field(' name="a, b", n=3, v=["x", "y"]', 'name') === 'a, b' && field('n=3, x=1', 'n') === '3' && field('v=["x", "y"], z=1', 'v') === '["x", "y"]' && field('a=1', 'b') === null);

const a = analyzeTrace(TRACE);
check('wall', a.wall === 1.4e-3 + 0.5 || Math.abs(a.wall - 0.5014) < 1e-6);
check('missing by lookup, with its source location', a.missing.some(m => m.name === 'nosuch' && m.loc === '<string>:1:1' && m.how === 'lookup'));
check('missing by failed execve', a.missing.some(m => m.name === '/tmp/noexec' && m.how === 'execve' && m.errno === 13));
check('unsupported arithmetic', a.unsupported[0]?.detail === 'ARITH_TERNARY');
check('forks counted', a.forks === 1);
const sleep = a.cmds.find(c => c.name === 'sleep');
check('command duration and status', sleep.ms === 500.5 && sleep.status === 0 && sleep.loc === '<string>:1:9');
check('slowest first', a.slow[0].name === 'sleep');
check('builtin closed by its status', a.cmds.find(c => c.name === 'echo').status === 0);
check('diagram has a bar for sleep', timingDiagram(a).some(l => /sleep 0\.5/.test(l) && /#/.test(l)));

check('a clean traced run still makes a row', shellRow({ tool: 'run_command', command: 'true', output: '', status: 0, trace: TRACE }).trace.ncmds === 2);
check('a clean untraced run does not', shellRow({ tool: 'run_command', command: 'true', output: '', status: 0 }) === null);

/* live: only with a traced shish */
const traced = std.getenv('PHALANX_SHELL_TRACE');
if(traced) {
  const r = await runCommand('echo a; nosuch x; sleep 0.2; echo $((1+1))', { trace: true });
  const live = analyzeTrace(r.trace ?? '');
  check('live: output unchanged', /^a\n/.test(r.output) && /\n2\n$/.test(r.output));
  check('live: nosuch is missing', live.missing.some(m => m.name === 'nosuch'));
  check('live: sleep took ~200 ms', live.cmds.some(c => c.name === 'sleep' && c.ms > 150 && c.ms < 600));
  check('live: an untraced call has no trace', (await runCommand('true')).trace === undefined);
} else console.log('test-shell-trace: live part skipped (PHALANX_SHELL_TRACE not set)');

console.log('test-shell-trace: ok');
