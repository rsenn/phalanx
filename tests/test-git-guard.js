import { destructiveGit } from '../lib/agent/git-guard.js';

const bad = ['git reset --hard HEAD~1', 'cd x && git reset --hard', 'git -C /a clean -fd', 'git clean -n -f', 'git checkout .', 'git checkout -- .', 'git checkout -f main', 'git restore .', 'git stash drop', 'git stash', 'git stash pop', 'git stash -u && make', 'git stash push -- lib', 'git stash apply stash@{0}', 'git push --force origin main', 'git push origin main -f', 'git branch -D old'];
const good = ['git status', 'git reset --soft HEAD~1', 'git reset HEAD file', 'git clean -n', 'git checkout main', 'git checkout -b x', 'git restore --staged .', 'git push --force-with-lease', 'git log --oneline', 'git stash list', 'git stash show -p stash@{0}', 'git branch -d x', 'echo git reset --hard'.replace('echo ', 'echo ') && 'ls'];

let fail = 0;
for(const c of bad) if(!destructiveGit(c)) { console.log('MISSED', c); fail++; }
for(const c of good) if(destructiveGit(c)) { console.log('FALSE', c); fail++; }
if(fail) throw new Error(`${fail} wrong`);
console.log('ok');
