/* shell AST tools: splice, parse, and the harness protocol against a fake shish */
import { writeFileSync, chmodSync, mkdirSync } from 'fs';
import { getenv } from 'std';
import { stat } from 'quickjs:os';
import { parseScript, spliceScript, runHarness, setHarnessCommand, harnessAvailable, astDetail } from '../lib/agent/shell-ast.js';

let fails = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) !== JSON.stringify(want)) {
    console.log(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
    fails++;
  }
};

/* splice: out of order edits, UTF-8 offsets, errors */
eq('splice', spliceScript('echo hi; rm -rf /x', [{ start: 9, end: 11, text: 'ls' }, { start: 0, end: 4, text: 'printf' }]), 'printf hi; ls -rf /x');
eq('splice utf8', spliceScript('echo é x', [{ start: 9, end: 9, text: '!' }]), 'echo é x!');
eq('overlap', spliceScript('abcdef', [{ start: 0, end: 3, text: '' }, { start: 2, end: 4, text: '' }]).slice(0, 14), 'error: edits 0');
eq('range', spliceScript('abc', [{ start: 2, end: 9, text: '' }]).slice(0, 12), 'error: range');
eq('empty', spliceScript('abc', []).slice(0, 6), 'error:');

const ast = await parseScript('echo hi\nrm -rf /x');
eq('parse', JSON.parse(ast)[1].kind, 'simple_command');
eq('parse error', (await parseScript('')).slice(0, 6), 'error:');

/* fake shish: --ast-harness -c SCRIPT; asks, then runs the script on y */
const dir = `${getenv('TMPDIR') || '/tmp'}/test-shell-ast-${Date.now()}`;
mkdirSync(dir, 0o700);
const fake = `${dir}/shish`;
writeFileSync(
  fake,
  `#!/bin/sh
[ "$1" = --help ] && { echo "  --ast-harness"; exit 0; }
printf '\\036{"harness":"confirm","ast":[{"kind":"list"}],"blocked":[{"command":"rm -rf /","reason":"recursive flag on root"}],"script":"echo hello"}\\n'
read ans
if [ "$ans" = y ]; then sh -c "$3"; else echo declined; exit 3; fi
`,
);
chmodSync(fake, 0o755);
setHarnessCommand(fake);
eq('available', harnessAvailable(), true);

let seen;
let payload;
let r = await runHarness('echo hello', { confirm: async (info, p) => ((seen = info), (payload = p), true) });
eq('yes status', r.status, 0);
eq('yes output', r.output, 'hello\n');
eq('yes info', seen.blocked[0].command, 'rm -rf /');
eq('yes not rejected', r.rejected, false);
eq('yes payload', [payload.middle.blocked[0].command, payload.right.script, payload.left], ['rm -rf /', seen.script, '']);

r = await runHarness('echo hello', { confirm: async () => false });
eq('no rejected', r.rejected, true);
eq('no output', r.output.includes('hello'), false);

eq('detail', astDetail({ blocked: [{ command: 'rm -rf /', reason: 'root' }], ast: { kind: 'list' } }).split('\n')[0], 'blocked: rm -rf / (root)');
eq('detail script', astDetail({ blocked: [{ command: 'x', reason: 'y' }], script: 'echo hello; :' }).includes('echo hello; :'), true);

/* the real build, when there is one: root mounted read-only, so a bug cannot hurt */
const real = `${getenv('HOME')}/Sources/shish/build/harness-on/shish`;
if(stat(real)[1] === 0 && stat('/usr/bin/bwrap')[1] === 0) {
  const wrap = `${dir}/shish-ro`;
  writeFileSync(wrap, `#!/bin/sh\nexec bwrap --ro-bind / / --dev /dev ${real} "$@"\n`);
  chmodSync(wrap, 0o755);
  setHarnessCommand(wrap);
  console.log('real build tests');
  eq('real available', harnessAvailable(), true);
  r = await runHarness('echo hello; rm -rf /', { confirm: async i => ((seen = i), true) });
  eq('real y', [r.output, r.status, seen.script], ['hello\n', 0, 'echo hello; :']);
  r = await runHarness('echo hello; rm -rf /', { confirm: async () => false });
  eq('real n', [r.rejected, r.output.includes('hello')], [true, false]);
  r = await runHarness('echo plain', { confirm: async () => { throw new Error('asked'); } });
  eq('real unblocked', [r.output, r.status], ['plain\n', 0]);
}

if(fails) throw new Error(`${fails} failed`);
console.log('ok');
