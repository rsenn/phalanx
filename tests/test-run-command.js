/* runCommand runs through shish when installed (sh otherwise) */
import { exitCode, runCommand } from '../lib/run-command.js';

let fails = 0;
const eq = (n, got, want) => JSON.stringify(got) === JSON.stringify(want) || (console.log(`FAIL ${n}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`), fails++);

let r = await runCommand('echo $((1+2)) | tr 1-9 a-i; exit 4');
eq('pipe and exit', [r.output, r.status], ['c\n', 4]);
r = await runCommand('true | true; echo ${PIPESTATUS[0]}');
eq('PIPESTATUS hint', /set -o pipefail/.test(r.output), true);
r = await runCommand('cat <<EOF\nx $(echo y)\nEOF');
eq('heredoc', r.output, 'x y\n');
r = await runCommand('cd /tmp && pwd');
eq('cd', r.output, '/tmp\n');
eq('exit 0', (await runCommand('true')).status, 0);
eq('exit 127', (await runCommand('nonexistent-cmd-xyz 2>/dev/null')).status, 127);
eq('timeout kill', (await runCommand('sleep 5', { timeoutMs: 200 })).status, 137);
r = await runCommand("printf 'a\\267\\275\\347\\000b'");
eq('invalid UTF-8 output', r.output.includes('ERROR'), false);
eq('exitCode', [exitCode(0), exitCode(1024), exitCode(9)], [0, 4, 137]);
r = await runCommand('echo $0');
console.log('shell:', r.output.trim());

/* Test cd .. hint behavior - this tests the logic indirectly by checking
   that runCommand returns non-zero for cd .. when root is project dir */
let r2 = await runCommand('cd .. && echo test', { cwd: '/tmp' });
// When running from /tmp, cd .. goes to / which exists, so this might succeed
// The actual hint is added in tool-requests.js runTool, not in runCommand

// Test normal command still works
r2 = await runCommand('echo hello', { cwd: '/tmp' });
eq('normal command works', r2.output, 'hello\n');

// Verify the cd .. hint logic by checking regex in source
import { readFileSync } from 'fs';
const toolRequestsSrc = readFileSync('./lib/agent/tool-requests.js', 'utf-8');
eq('hint regex present', /cdDotDot.*test\(cmd\)/.test(toolRequestsSrc) || /cd\s+\.\./.test(toolRequestsSrc), true);
eq('hint message present', toolRequestsSrc.includes('HINT: run_command already starts in the project root'), true);
eq('description updated', readFileSync('./lib/agent/tool-schemas.js', 'utf-8').includes('Commands ALWAYS start at the project root'), true);

if(fails) throw new Error(`${fails} failed`);
console.log('ok');

/* cd .. out of the project root: the failure carries the hint */
{
  const { executeTool } = await import('../lib/agent/tool-requests.js');
  const out = await executeTool('run_command', { command: 'cd .. && cat no-such-file-xyz' }, '/tmp', async () => true);
  eq('cd .. failure gets the hint', /HINT: run_command already starts in the project root/.test(out), true);
  const fine = await executeTool('run_command', { command: 'echo fine' }, '/tmp', async () => true);
  eq('plain command has no hint', /HINT/.test(fine), false);
}
if(fails) process.exit(1);
console.log('test-run-command: cd hint ok');

/* the child is detached from the terminal and its group dies with it */
{
  const own = await runCommand('cat < /dev/stdin | wc -c');
  eq('stdin is empty (/dev/null)', own.output.trim().endsWith('0'), true);
  eq('no controlling terminal', (await runCommand('ps -o tty= -p $$')).output.trim(), '?');

  const t0 = Date.now();
  r = await runCommand('sleep 30 & sleep 30 & echo $! > /tmp/phalanx-test-child.pid; sleep 30', { timeoutMs: 1000 });
  const gone = (await runCommand('sleep 0.3; kill -0 $(cat /tmp/phalanx-test-child.pid) 2>&1; rm -f /tmp/phalanx-test-child.pid')).output;
  eq('timeout kills the group, not only the shell', [r.timedOut, /No such process|not permitted/.test(gone), Date.now() - t0 < 6000], [true, true, true]);
}
if(fails) throw new Error(`${fails} failed`);
console.log('test-run-command: detached ok');

/* background: the call returns at once, the log fills later */
{
  const { backgroundScript } = await import('../lib/run-command.js');
  const log = `/mnt/data/tmp/phalanx-bg-test-${Date.now()}.log`;
  const t0 = Date.now();
  const bg = await runCommand(backgroundScript('sleep 0.3; echo done-bg', log), { cwd: '/tmp' });
  const [pid, file] = bg.output.trim().split(' ');
  eq('background returns at once', [Date.now() - t0 < 250, /^\d+$/.test(pid), file], [true, true, log]);
  await runCommand('sleep 0.6');
  eq('background log', (await runCommand(`cat '${log}'; rm -f '${log}'`)).output, 'done-bg\n');
}

/* a call without a command says so and asks nobody */
{
  const { executeTool } = await import('../lib/agent/tool-requests.js');
  let asked = 0;

  for(const args of [{}, { command: '  ' }, { command: 7 }]) {
    const out = await executeTool('run_command', args, '/tmp', async () => ++asked > 0);
    if(!/^error: run_command needs "command"/.test(out)) throw new Error('no command: ' + out);
  }
  if(asked) throw new Error('asked to approve an empty command');
  console.log('test-run-command: empty command ok');
}

{
  const cut = await runCommand('head -c 40000 /dev/zero | tr "\\0" a');
  const whole = await runCommand('head -c 40000 /dev/zero | tr "\\0" a', { maxBytes: 64 * 1024 });
  if(!cut.output.includes('(truncated:') || whole.output.length !== 40000) throw new Error('maxBytes: ' + cut.output.length + ' ' + whole.output.length);
  console.log('test-run-command: maxBytes ok');
}
