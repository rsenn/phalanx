/**
 * git-guard: refuses git commands that destroy work nobody can get back.
 *
 * ```js
 * destructiveGit('git reset --hard HEAD~1'); // 'git reset --hard throws ...'
 * destructiveGit('git status');              // null
 * ```
 *
 *   string  script  the run_command script, any number of commands
 *
 *   returns  a one-line reason, or null when nothing in it destroys work
 */
/* `git`, then any of -C DIR, -c KEY=VAL, --no-pager, then a space */
const GIT = String.raw`\bgit(?:\s+(?:-C\s+\S+|-c\s+\S+|--no-pager))*\s+`;

const RULES = [
  [/reset\s+(?:\S+\s+)*--hard\b/, 'git reset --hard throws away uncommitted work and files of the commit it moves off'],
  [/clean\s+(?:\S+\s+)*-\w*[fdx]/, 'git clean deletes untracked files'],
  [/checkout\s+(?:\S+\s+)*(?:--\s+)?\.(?:\s|$|;|&|\|)/, 'git checkout . overwrites every changed file'],
  [/checkout\s+(?:\S+\s+)*(?:-f|--force)\b/, 'git checkout -f overwrites changed files'],
  [/restore\s+(?!--staged\b)(?:\S+\s+)*\.(?:\s|$|;|&|\|)/, 'git restore . overwrites every changed file'],
  [/stash\s+(?:drop|clear)\b/, 'git stash drop/clear deletes stashed work'],
  [/push\s+(?:\S+\s+)*(?:-f\b|--force(?!-with-lease)\b)/, 'git push --force rewrites the remote history'],
  [/branch\s+(?:\S+\s+)*-D\b/, 'git branch -D deletes an unmerged branch'],
];

/* the table is RULES: [pattern after `git `, reason]; first match wins */
export function destructiveGit(script) {
  for(const [re, why] of RULES) if(new RegExp(GIT + re.source).test(script)) return why;
  return null;
}

/* the tool result for a refused script: the reason and what to do instead */
export const gitRefusal = why => `error: refused: ${why}. Nothing was run. Ask the user to run it themselves (they can type \`! <command>\`); to undo a commit keep the work with \`git revert\` or \`git stash -u\` first.`;
