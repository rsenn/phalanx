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
