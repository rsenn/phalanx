/* repo-changes: the planner's git diff and commit, in the repo each file is
 * in, submodules included.
 *
 * ```js
 * const patch = await planDiff(root, ['a.c', 'third_party/x/b.c']);
 * const { ok, output, note } = await planCommit(root, paths, msg, { push: false });
 * ```
 *
 *   commit  submodules first, then their pointer in the parent
 *   push    submodules first; nothing above one that was not pushed
 */

import { realpath, stat } from 'quickjs:os';
import { listToFile } from '../project/project-brief.js';

const quote = p => `'${String(p).replace(/'/g, "'\\''")}'`;
const quoted = list => list.map(quote).join(' ');
const parentOf = p => p.slice(0, Math.max(0, p.lastIndexOf('/')));
const depth = repo => (repo ? repo.split('/').length : 0);

async function git(root, repo, command) {
  const { text, status } = await listToFile(`(${command}) 2>&1`, repo ? `${root}/${repo}` : root);

  return { ok: status === 0, text: text.trim() };
}

/* the repo a path is in, relative to root; '' for the project's own */
async function repoOf(root, path) {
  let dir = parentOf(path);
  while(dir && stat(`${root}/${dir}`)[1]) dir = parentOf(dir);
  if(!dir) return '';

  const base = realpath(root)[0],
    { ok, text } = await git(root, dir, 'git rev-parse --show-toplevel');

  return ok && text.startsWith(base + '/') ? text.slice(base.length + 1) : '';
}

/* repo -> its files, relative to it */
async function byRepo(root, paths) {
  const repos = new Map();

  for(const path of paths) {
    const repo = await repoOf(root, path);
    if(!repos.has(repo)) repos.set(repo, []);
    repos.get(repo).push(repo ? path.slice(repo.length + 1) : path);
  }

  return repos;
}

/* tracked changes and new files, paths as seen from the project */
export async function planDiff(root, paths) {
  const patches = [];

  for(const [repo, files] of await byRepo(root, paths)) {
    const list = quoted(files),
      prefix = repo ? ` --src-prefix=${quote(`a/${repo}/`)} --dst-prefix=${quote(`b/${repo}/`)}` : '',
      { text } = await listToFile(`git diff${prefix} -- ${list}; for f in ${list}; do [ -f "$f" ] && ! git ls-files --error-unmatch -- "$f" >/dev/null 2>&1 && git diff --no-index${prefix} -- /dev/null "$f"; done`, repo ? `${root}/${repo}` : root);

    if(text.trim()) patches.push(text.trim());
  }

  return patches.join('\n');
}

/* the changed and new files under `paths`, ignored ones left out */
export async function planChanged(root, paths) {
  const found = [];

  for(const [repo, files] of await byRepo(root, paths)) {
    const list = quoted(files),
      { text } = await listToFile(`git -c core.quotepath=off diff --name-only --relative HEAD -- ${list}; git -c core.quotepath=off ls-files --others --exclude-standard -- ${list}`, repo ? `${root}/${repo}` : root);

    for(const f of text.split('\n')) if(f) found.push(repo ? `${repo}/${f}` : f);
  }

  return [...new Set(found)];
}

/* commit `paths`.
 *
 *   returns  { ok, output, note }: output ends with what was and was not done
 */
export async function planCommit(root, paths, message, { push = false, prefix = 'planner: ' } = {}) {
  const repos = await byRepo(root, paths),
    above = new Map();

  /* the parent of every submodule involved, and whether its pointer was in
     step before: a moved one is the user's, and stays uncommitted */
  for(const repo of [...repos.keys()])
    for(let r = repo; r && !above.has(r); ) {
      const parent = await repoOf(root, r),
        rel = parent ? r.slice(parent.length + 1) : r,
        pinned = await git(root, parent, `git rev-parse ${quote(`HEAD:./${rel}`)}`),
        head = await git(root, r, 'git rev-parse HEAD');

      above.set(r, { parent, rel, inStep: pinned.ok && pinned.text === head.text });
      if(!repos.has(parent)) repos.set(parent, []);
      r = parent;
    }

  const done = [],
    notes = [],
    pointers = new Map();
  const name = repo => repo || 'the project';
  /* only the last lines are shown: git's reason, then what was done */
  const why = text => text.split('\n').find(l => /^(fatal|error|The following| ! )/.test(l)) ?? text.split('\n').pop();
  const failed = (text, what) => ({ ok: false, output: `${why(text)}\n${done.length ? `committed in ${done.map(name).join(', ')}` : 'nothing committed'}; ${what}`, note: '' });
  const order = [...repos.keys()].sort((a, b) => depth(b) - depth(a));

  for(const repo of order) {
    const files = [...repos.get(repo), ...(pointers.get(repo) ?? [])];
    if(!files.length) continue;

    /* a file written and restored would make git commit fail */
    const list = quoted(files),
      state = await git(root, repo, `git status --porcelain -- ${list}`);
    if(state.ok && !state.text) continue;

    const { ok, text } = await git(root, repo, `git add -- ${list} && git commit -q -m ${quote(`${prefix}${message}`)} -- ${list}`);
    if(!ok) return failed(text, `commit failed in ${name(repo)}`);
    done.push(repo);
    if(!repo) continue;

    if(!(await git(root, repo, 'git symbolic-ref -q HEAD')).ok) notes.push(`${repo} is on a detached HEAD: make a branch to keep the commit`);

    const { parent, rel, inStep } = above.get(repo);
    if(!inStep) notes.push(`pointer of ${repo} not committed, it had moved before`);
    else pointers.set(parent, [...(pointers.get(parent) ?? []), rel]);
  }

  if(!done.length) return { ok: false, output: 'nothing to commit', note: '' };

  if(push) {
    /* deepest first, so a failure leaves everything above it unpushed */
    for(const repo of done) {
      /* check: no pointer to a submodule commit that is on no remote */
      const { ok, text } = await git(root, repo, 'git push -q --recurse-submodules=check');
      if(!ok) return failed(text, `not pushed: ${name(repo)}${repo ? ' and what holds it' : ''}`);
    }
  }

  return { ok: true, output: '', note: notes.join('; ') };
}
