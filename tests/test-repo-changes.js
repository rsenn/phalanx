/* test-repo-changes.js: the planner's diff and commit, submodules included. */
import { planCommit, planDiff } from '../lib/planner/repo-changes.js';
import { exit, popen } from 'std';
import { exec, getpid } from 'os';

let failed = 0;
const eq = (name, got, want) => {
  if(JSON.stringify(got) === JSON.stringify(want)) return;
  failed++;
  console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
};
const tmp = `/tmp/phalanx-test-repos-${getpid()}`,
  top = `${tmp}/top`;
const sh = cmd => {
  const p = popen(`cd ${top} 2>/dev/null; ${cmd} 2>&1`, 'r'),
    out = p.readAsString();
  p.close();
  return out.trim();
};

/* top > "third party/lib" > deep, each with a bare remote */
exec(['sh', '-c', `set -e
export GIT_AUTHOR_NAME=a GIT_AUTHOR_EMAIL=a@b GIT_COMMITTER_NAME=a GIT_COMMITTER_EMAIL=a@b
mkdir -p ${tmp} && cd ${tmp}
new() { git init -q --bare -b main $1.git && git clone -q $1.git $1 2>/dev/null && cd $1 && echo $1 >a.c && git add a.c && git commit -qm a && cd ..; }
new deep; new lib; new top
add() { git -c protocol.file.allow=always submodule --quiet add ${tmp}/$1.git "$2" && git commit -qm sub; }
(cd deep && git push -q)
(cd lib && add deep deep && git push -q)
(cd top && add lib 'third party/lib' && git -c protocol.file.allow=always submodule --quiet update --init --recursive && git push -q)
for d in 'top/third party/lib' 'top/third party/lib/deep'; do git -C "$d" checkout -q main; done
for d in top 'top/third party/lib' 'top/third party/lib/deep'; do git -C "$d" config user.name a; git -C "$d" config user.email a@b; done`]);

const paths = ['a.c', 'third party/lib/new.c', 'third party/lib/deep/a.c'];
sh(`echo changed >a.c; echo fresh >'third party/lib/new.c'; echo inner >'third party/lib/deep/a.c'; echo mine >staged.c; git add staged.c`);

const patch = await planDiff(top, paths);
eq('patch paths are the project\'s', [...patch.matchAll(/^\+\+\+ b\/(.*?)\t?$/gm)].map(m => m[1]).sort(), [...paths].sort());

const c = await planCommit(top, paths, 'edit', { push: true });
eq('committed and pushed', [c.ok, c.note], [true, '']);
eq('clean, the staged file stays the user\'s', sh('git status --short'), 'A  staged.c');
eq('every repo is pushed', ['.', "'third party/lib'", "'third party/lib/deep'"].map(d => sh(`git -C ${d} rev-list --count @{u}..`)), ['0', '0', '0']);
eq('the message', sh("git -C 'third party/lib/deep' log -1 --format=%s"), 'planner: edit');

/* a detached submodule: committed, pointer too, nothing above is pushed */
sh("git -C 'third party/lib' checkout -q --detach; echo again >'third party/lib/a.c'");
const d = await planCommit(top, ['third party/lib/a.c'], 'two', { push: true });
eq('detached is not pushed', [d.ok, d.output.split('\n').pop()], [false, 'committed in third party/lib, the project; not pushed: third party/lib and what holds it']);
eq('the project stays unpushed', sh('git rev-list --count @{u}..'), '1');

/* a later task must not publish the pointer to the unpushed commit */
sh('echo later >a.c');
const l = await planCommit(top, ['a.c'], 'later', { push: true });
eq('no dangling pointer is pushed', [l.ok, sh('git rev-list --count @{u}..')], [false, '2']);
eq('the last lines say why', [/submodule/.test(l.output), l.output.split('\n').pop()], [true, 'committed in the project; not pushed: the project']);

/* a file written and restored does not stop the other commits */
sh('echo real >a.c');
const n = await planCommit(top, ['a.c', 'third party/lib/deep/a.c'], 'partly');
eq('unchanged files are passed over', [n.ok, sh('git log -1 --format=%s')], [true, 'planner: partly']);
const none = await planCommit(top, ['a.c'], 'nothing');
eq('no change is no commit', [none.ok, none.output], [false, 'nothing to commit']);

/* a pointer the user moved is not committed */
sh("git -C 'third party/lib' commit -q --allow-empty -m theirs; echo three >'third party/lib/a.c'");
const e = await planCommit(top, ['third party/lib/a.c'], 'three');
eq('moved pointer is left', [e.ok, e.note.includes('pointer of third party/lib not committed'), e.note.includes('detached'), sh('git log -1 --format=%s')], [true, true, true, 'planner: partly']);

exec(['rm', '-rf', tmp]);
console.log(failed ? `${failed} failed` : 'repo changes: all ok');
exit(failed ? 1 : 0);
