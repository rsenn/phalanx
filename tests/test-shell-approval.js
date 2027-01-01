/* shell-approval: the dry run's verdict, and what each answer covers */
import './own-cache.js';
import { mkdir, remove } from 'quickjs:os';
import { loadFile, open, exit } from 'std';
import { approveShell, dryRunBlind, dryRunShell, shellVerdict, dryrunPath } from '../lib/agent/shell-approval.js';
import { runtime } from '../lib/session/runtime.js';

let failed = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if(!ok) failed++;
  console.log(`${ok ? 'ok' : 'FAIL'}  ${name}${ok ? '' : `: ${JSON.stringify(got)}`}`);
};

const clean = { status: 'ok', exit: 0, stderr: '', changes: [] };
const kind = (script, r = {}) => shellVerdict(script, { ...clean, ...r }, '/p').kind;

eq('a clean run reads', kind('grep -n x a.c | head'), 'read');
eq('no result', shellVerdict('ls', null).kind, 'unknown');
eq('unknown status', kind('git status', { status: 'unknown', reasons: ['x'] }), 'unknown');
eq('after an unknown call', kind('ls', { after_unknown: true }), 'unknown');
eq('exit status', kind('grep zz a.c', { exit: 1 }), 'unknown');
eq('stderr', kind('ls', { stderr: 'Function not implemented\n' }), 'unknown');
eq('changes win over status', shellVerdict('x', { ...clean, status: 'unknown', changes: [{ op: 'write', path: '/p/a.c' }] }, '/p'), { kind: 'writes', text: 'it WRITES: write a.c' });

for(const s of ['mkdir d', 'true; chmod +x a', 'if ln a b; then :; fi', 'X=1 kill 5', "e''val ls", '. ./env.sh', 'cat "$HOME/notes"', 'ls ~/x', 'cd && ls', 'cd; ls'])
  eq(`blind: ${s}`, dryRunBlind(s) !== '', true);
for(const s of ['ls -la', 'grep -n "a$" a.c', 'cd src && cat a.c', 'find . -name a.c', 'grep -rn source_of lib'])
  eq(`seen: ${s}`, dryRunBlind(s), '');

/* the question: its options, and what each ALWAYS covers */
const asked = [];
let answer;
runtime.agent = { allowedAlways: new Set() };
runtime.tui = null;
runtime.repl = { choose: async (question, options) => (asked.push([question, options]), options.indexOf(answer)) };

const dir = `/tmp/phalanx-shell-approval-${Date.now()}`;
mkdir(dir);
const f = open(`${dir}/a.txt`, 'w');
f.puts('hi\n');
f.close();
runtime.opts = { root: dir };

if(!dryrunPath()) console.log('skip  no dryrun.js');
else {
  eq('dry run reads', (await dryRunShell('cat a.txt', dir)).kind, 'read');
  eq('dry run writes', await dryRunShell('echo x > b.txt', dir), { kind: 'writes', text: 'it WRITES: write b.txt' });
  eq('nothing was written', loadFile(`${dir}/b.txt`), null);

  answer = 'No';
  eq('declined', await approveShell('cat a.txt', 'agent-1'), false);
  eq('question names the sender', asked.at(-1), ['Execute shell script from agent-1?', ['Yes', 'ALWAYS for read-only scripts', 'No']]);

  answer = 'ALWAYS for read-only scripts';
  eq('always read-only runs', await approveShell('cat a.txt', 'agent-1'), true);
  let n = asked.length;
  eq('next reading script is not asked', [await approveShell('head -1 a.txt', 'agent-1'), asked.length - n], [true, 0]);

  answer = 'No';
  eq('a writing one still is', await approveShell('echo x > b.txt', 'agent-1'), false);
  eq('with the dangerous choice', asked.at(-1)[1], ['Yes', 'ALWAYS for read-only scripts', 'ALWAYS when read OR write (dangerous!)', 'No']);
  eq('another sender is asked', await approveShell('cat a.txt', 'the model'), false);

  answer = 'ALWAYS when read OR write (dangerous!)';
  await approveShell('echo x > b.txt', 'agent-1');
  n = asked.length;
  eq('read or write: never asked again', [await approveShell('echo y > b.txt', 'agent-1'), asked.length - n], [true, 0]);

  runtime.repl.choose = async () => -1;
  eq('a dismissed question declines', await approveShell('cat a.txt', 'agent-2'), false);
}

remove(`${dir}/a.txt`);
remove(dir);
console.log(failed ? `${failed} failed` : 'test-shell-approval: ok');
exit(failed ? 1 : 0);
