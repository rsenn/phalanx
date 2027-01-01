/* test-handoff-apply.js: handoff tasks with a finished patch are applied, checked, recorded, committed and
   pushed by script; a failing step stops the queue for the model (lib/apply/). */
import './own-cache.js';
import { mkdir } from 'quickjs:os';
import { loadFile, open, getenv } from 'std';
import { parseBlock, addChangelog, applyEdit, isoDate } from '../lib/apply/apply-block.js';
import { openQueue, applyQueue } from '../lib/apply/apply-run.js';
import { runCommand } from '../lib/run-command.js';
import { applyFirst } from '../lib/commands/apply.js';
import { runtime } from '../lib/session/runtime.js';
import { patchDiff } from '../lib/look.js';
import { changes } from '../lib/agent/state.js';
import { countChange } from '../lib/tui/changes-pane.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`FAIL test-handoff-apply: ${what}`);
};
const put = (path, text) => {
  const f = open(path, 'w');
  f.puts(text);
  f.close();
};
const throws = fn => {
  try {
    fn();
  } catch(e) {
    return true;
  }
  return false;
};

check('a task without a block is not scripted', parseBlock('Task A1', 'A1') === null);
check('a forced push is refused', throws(() => parseBlock('```handoff\n{"files":["a"],"commit":"c","push":["origin +main"]}\n```\n', 'A1')));
check('a push option is refused', throws(() => parseBlock('```handoff\n{"files":["a"],"commit":"c","push":["--force main"]}\n```\n', 'A1')));
check('a new heading goes on top', addChangelog('2026:\n\n- old\n', { heading: '{date}:', text: '- new' }, 'D') === 'D:\n\n- new\n\n2026:\n\n- old\n');
check('an existing heading takes the entry on top', addChangelog('D:\n\n- old\n', { text: '- new' }, 'D') === 'D:\n\n- new\n\n- old\n');
check('an entry goes with its indented lines', applyEdit('- a:\n  x\n\n    y\n\n- b:\n', { delete_entry: '- a:' }) === '- b:\n');
check('an entry is replaced', applyEdit('- a:\n  x\n\n- b:\n', { replace_entry: '- a:', with: '- c:\n  z' }) === '- c:\n  z\n\n- b:\n');
check('a missing line is an error', throws(() => applyEdit('a\n', { file: 'TODO', delete_line: 'b' })));

const two = patchDiff('--- a/x\n+++ b/x\n@@ -1 +1 @@\n--- y\n+z\n@@ -9,0 +10 @@\n+w\n-- \n2.1\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+new\n');
check('a patch is split by file', two.map(f => f.path).join() === 'x,n');
check('hunk lines are counted, a signature is not', JSON.stringify(two.map(f => countChange(f.diff))) === '[{"add":2,"del":1},{"add":1,"del":0}]');

check('the date is ISO, local', isoDate(new Date(2027, 0, 5, 0, 30)) === '2027-01-05');

/* a real repository with a bare remote; A2's check fails */
const base = `${getenv('XDG_CACHE_HOME')}/apply-${Date.now()}`;
const proj = `${base}/proj`,
  dir = `${proj}/handoff/x`;
const sh = async (command, cwd = proj) => {
  const r = await runCommand(command, { cwd });
  check(`${command}: ${r.output}`, r.status === 0);
  return r.output;
};

mkdir(base, 0o755);
mkdir(proj, 0o755);
await sh(`git init -q --bare ../remote.git && git init -q -b main && git config user.email t@t && git config user.name t && git remote add origin ../remote.git &&
  echo one > a.txt && printf 'D0:\\n\\n- start\\n' > ChangeLog && printf -- '- x:\\n    A1\\n    A2\\n' > TODO && echo handoff/ > .gitignore && git add . && git commit -qm start && mkdir -p handoff/x`);

const makePatch = async (id, from, to) => {
  await sh(`echo ${to} > a.txt && git diff > ${dir}/${id}.patch && git checkout -q a.txt`);
};
const task = (id, expect, extra = '') =>
  `Task ${id}\n${extra}\n\`\`\`handoff\n${JSON.stringify({
    files: ['a.txt'],
    env: { F: 'a.txt' },
    steps: [{ run: 'cat $F; test -n "$T"', expect }],
    changelog: { file: 'ChangeLog', text: `- ${id} done` },
    edits: [{ file: 'TODO', delete_line: `    ${id}` }],
    commit: `a: ${id}`,
    push: ['origin main'],
  })}\n\`\`\`\n`;

await makePatch('A1', 'one', 'two');
await sh(`echo two > a.txt && git stash -q`);
await sh(`git stash apply -q && git add a.txt && echo three > a.txt && git diff > ${dir}/A2.patch && git reset -q --hard && git stash drop -q`);
put(`${dir}/task-A1.md`, task('A1', '^two$'));
put(`${dir}/task-A2.md`, task('A2', '^never$', 'Needs: A1\n'));
put(`${dir}/status.md`, '- [ ] A1 task-A1.md\n- [ ] A2 task-A2.md\n');

const env = { run: runCommand, log: () => {}, date: 'D1', scratch: `${base}/scratch` };
const result = await applyQueue(openQueue(dir), env);
const status = loadFile(`${dir}/status.md`);

check(`A1 is done: ${JSON.stringify(result.failed)}`, result.done.join() === 'A1');
check('A1 is marked with its commit', /^- \[x\] A1 task-A1\.md -- check ok, [0-9a-f]+$/m.test(status));
check('the commit message is the block\'s', (await sh('git log --format=%B -1')).trim() === 'a: A1');
check('the commit reached the remote', (await sh('git log --format=%s -1 main', `${base}/remote.git`)).trim() === 'a: A1');
check('the ChangeLog has the entry', loadFile(`${proj}/ChangeLog`).startsWith('D1:\n\n- A1 done\n\nD0:'));
check('the TODO line is gone', loadFile(`${proj}/TODO`) === '- x:\n    A2\n');
check('A2 failed at its check', result.failed?.id === 'A2' && result.failed.what.includes('output lacks /^never$/'));
check('A2 is left running for the model', /^- \[~\] A2 /m.test(status));
check('nothing of A2 is committed', (await sh('git status --porcelain')).trim() === 'M a.txt');
check('the model keeps A2', result.rest.join() === 'A2');
check('a running task is not scripted again', openQueue(dir).tasks.length === 0);

/* a dirty file is left alone */
put(`${dir}/status.md`, '- [x] A1 task-A1.md\n- [ ] A2 task-A2.md\n');
const dirty = await applyQueue(openQueue(dir, 'task-A2.md'), env);
check('a modified file stops the task', dirty.failed?.what.includes('already modified'));
check('the edit is kept', loadFile(`${proj}/a.txt`) === 'three\n');

/* a typed request runs the script first; the model gets the line only for what is left */
let answer = 2;
runtime.opts = { root: proj };
runtime.agent = { allowedAlways: new Set() };
runtime.repl = { choose: async () => answer };
runtime.scratchPadDir = `${base}/scratch`;
runtime.stopRequested = false;

await sh('git checkout -q a.txt');
await makePatch('A3', 'two', 'four');
put(`${dir}/task-A3.md`, task('A2', '^four$').replaceAll('a: A2', 'a: A3').replace('{"files"', '{"patch":"A3.patch","files"'));
put(`${dir}/status.md`, '- [ ] A3 task-A3.md\n');
const request = 'Read handoff/x/prompt.txt and follow it.';
check('a line that names no handoff is untouched', (await applyFirst('read a.txt')) === 'read a.txt');
check('declined: the line goes to the model', (await applyFirst(request)) === request && loadFile(`${proj}/a.txt`) === 'two\n');
answer = 0;
check('all scripted: no model request', (await applyFirst(request)) === null);
check('a typed request dates the entry in ISO', loadFile(`${proj}/ChangeLog`).startsWith(`${isoDate()}:`));
check('and the patch is in', loadFile(`${proj}/a.txt`) === 'four\n');
check('the changes pane lists what was written', changes.map(c => c.title).join() === 'apply a.txt,apply ChangeLog,apply TODO');

console.log('test-handoff-apply: ok');
