/* goalFiles: the files a planner goal names with @, sent along with it.
 *
 * ```js
 * goalFiles('do @task.txt', p => loadFile(p), p => false);
 * // { goal: 'do task.txt', files: '## task.txt\n```\n...\n```' }
 * ```
 *
 *   string    goal    as typed; "@path" of a sent file loses its @, which
 *                     some chat sites take for a mention of their own
 *   function  read    path -> content, null when it may not be read
 *   function  hidden  path -> true when it is never sent
 *
 *   returns   { goal, files }, files is '' when none was named
 */
export function goalFiles(goal, read, hidden) {
  const found = new Map();
  const text = goal.replace(/(^|[\s("'`])@([^\s"'`()]+)/g, (all, before, token) => {
    const path = token.replace(/[.,;:!?]+$/, '').replace(/^\.\//, ''),
      content = hidden(path) ? null : read(path);

    if(content == null) return all;
    found.set(path, content);
    return before + token;
  });
  const blocks = [...found].map(([path, content]) => {
    const fence = '`'.repeat(Math.max(3, ...(content.match(/^`{3,}/gm) ?? []).map(f => f.length + 1)));

    return `## ${path}\n${fence}\n${content.replace(/\n$/, '')}\n${fence}`;
  });

  return { goal: text, files: blocks.join('\n\n') };
}

/* goalPaths: the files under the paths a goal names, so that recon reads
 * them even when git ignores them.
 *
 * ```js
 * goalPaths('do handoff/', p => ({ handoff: ['a.md'], 'handoff/a.md': false })[p] ?? null, p => false);
 * // ['handoff/a.md']
 * ```
 *
 *   string    goal     a path counts when it has a "/" or starts with @
 *   function  entries  path -> names of a directory, false for a file,
 *                      null when it is missing or out of reach
 *   function  hidden   path -> true when it is never sent
 *   number    max      most files taken from one named path
 *
 *   returns   relative paths, the project root is never one of the named
 */
export function goalPaths(goal, entries, hidden, max = 200) {
  const found = new Set();

  for(const [, token] of String(goal).matchAll(/(?:^|[\s("'`])(@?[^\s"'`()]+)/g)) {
    if(!token.startsWith('@') && !token.includes('/')) continue;

    const path = token.replace(/^@/, '').replace(/[.,;:!?]+$/, '').replace(/^(\.\/)+/, '').replace(/\/+$/, ''),
      parts = path.split('/');

    if(!path || path === '.' || parts[0] === '' || parts.includes('..') || parts.includes('.git')) continue;

    const todo = [path];
    let taken = 0;

    while(todo.length && taken < max) {
      const at = todo.shift(),
        names = hidden(at) ? null : entries(at);

      if(names === false) (found.add(at), taken++);
      else for(const n of names ?? []) if(n !== '.' && n !== '..' && n !== '.git') todo.push(`${at}/${n}`);
    }
  }

  return [...found];
}
