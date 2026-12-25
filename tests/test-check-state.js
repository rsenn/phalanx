/* test-check-state: which commands count as a check, and when a task is checked */
import { checkOf, checkLabel, createCheckState, shellWrites } from '../lib/agent/check-state.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-check-state: ${what}`);
};

for(const c of ['make', 'make test | tail -3', 'ctest --test-dir build', 'qjsm tests/test-x.js', 'cd a && ninja', './smoke.sh', 'for t in tests/*.js; do qjsm "$t"; done', 'rtk make'])
  check(`a check: ${c}`, !!checkOf(c));
for(const c of ['grep -n x tests/a.js', 'tail make-miditool.log', 'make -n', 'echo "make test"', 'ls tests/', "cat > a.sh <<'EOF'\nmake\nEOF"])
  check(`no check: ${c}`, !checkOf(c));

check('writes: sed', shellWrites("sed -i 's/a/b/' lib/x.js")[0] === 'lib/x.js');
check('writes: heredoc', shellWrites("cat > lib/y.js <<'EOF'\n1\nEOF")[0] === 'lib/y.js');
check('writes: a log is none', shellWrites('make > /tmp/build.log 2>&1').length === 0);
check('writes: a quoted > is none', shellWrites("awk '$1>2.5' data").length === 0);

const run = (steps, opts) => {
  const s = createCheckState(opts);
  for(const [name, args, out] of steps) s.tool(name, args, out);
  return s.snapshot().state;
};
const EDIT = ['edit_file', { path: 'a.js' }, 'edited'];
const sh = (command, exit = 0) => ['run_command', { command }, `(exit ${exit})\n`];

check('nothing changed', run([sh('make')]) === 'none');
check('a docs edit is none', run([['edit_file', { path: 'ChangeLog' }, 'edited']]) === 'none');
check('unchecked', run([EDIT]) === 'unchecked');
check('a refused edit is none', run([['edit_file', { path: 'a.js' }, 'error: nope']]) === 'none');
check('passed', run([EDIT, sh('make test')]) === 'passed');
check('failed', run([EDIT, sh('make test', 2)]) === 'failed');
check('an edit after the check', run([EDIT, sh('make'), EDIT]) === 'unchecked');
check('ls is no check', run([EDIT, sh('ls')]) === 'unchecked');
check('piped is unclear', run([EDIT, sh('make | tail -3')]) === 'masked');
check('piped with pipefail passes', run([EDIT, sh('make | tail -3')], { pipefail: true }) === 'passed');
check('141 is unclear', run([EDIT, sh('make | head -1', 141)], { pipefail: true }) === 'masked');
check('echo after it hides the status', run([EDIT, sh('make; echo $?')]) === 'masked');
check('|| hides it', run([EDIT, sh('make || true')]) === 'masked');
check('&& keeps it', run([EDIT, sh('make && echo ok')]) === 'passed');
check('2>&1 is not a separator', run([EDIT, sh('make 2>&1')]) === 'passed');
check('a shell edit counts', run([sh("sed -i 's/a/b/' lib/x.js")]) === 'unchecked');

/* a check run in the background counts when its report arrives */
const bg = createCheckState();
bg.tool(...EDIT);
bg.tool('run_command', { command: 'make test', background: true }, 'started background shell bg-1; full output goes to x.log.');
check('bg: not yet', bg.snapshot().state === 'unchecked');
bg.report('[harness] background shell bg-1 exited:\n- bg-1: make test\n  state exited, exit code 0, 3.0 s');
check('bg: passed', bg.snapshot().state === 'passed');

const again = createCheckState({ saved: JSON.parse(JSON.stringify(bg)) });
check('restored', again.snapshot().state === 'passed');
check('label', checkLabel(again.snapshot()) === 'edited 1 · checked ✔' && checkLabel({ state: 'none' }) === '');

console.log('test-check-state: ok');
