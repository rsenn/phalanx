/* file-blocks: the files and patches a planner reply writes as code blocks.
 *
 * ```js
 * fileBlocks('PATCH_FILE: `a.js`\n```diff\n-1\n+2\n```\nEND_FILE').edits;
 * // [{ path: 'a.js', old: '1\n', new: '2\n' }]
 * ```
 *
 *   block        edits it gives
 *   WRITE_FILE:  { path, content }, the whole of a new file
 *   PATCH_FILE:  { path, old, new }, one per hunk of the diff
 */

/* a unified diff as [{ old, new }]; `@@` line numbers are not trusted */
export function hunksOf(lines) {
  const first = lines.findIndex(l => l.startsWith('@@'));
  const body = first < 0 ? lines.filter(l => !/^(diff |index |--- |\+\+\+ )/.test(l)) : lines.slice(first);
  const groups = [[]];

  for(const l of body)
    if(l.startsWith('@@')) groups.push([]);
    else groups[groups.length - 1].push(l);

  const out = [];

  for(const g of groups) {
    while(g.length && g[g.length - 1] === '') g.pop();
    if(!g.length) continue;

    let was = '',
      is = '',
      last = ' ';

    for(const l of g) {
      if(l.startsWith('\\')) {
        /* "\ No newline at end of file" is about the line before it */
        if(last !== '+') was = was.replace(/\n$/, '');
        if(last !== '-') is = is.replace(/\n$/, '');
        continue;
      }

      const mark = l[0] === '+' || l[0] === '-' ? l[0] : ' ',
        rest = (mark !== ' ' || l[0] === ' ' ? l.slice(1) : l) + '\n';

      if(mark !== '+') was += rest;
      if(mark !== '-') is += rest;
      last = mark;
    }
    out.push({ old: was, new: is });
  }

  return out;
}

/* fileBlocks: the blocks of a reply.
 *
 *   string  reply  the chat's reply, code blocks fenced
 *
 *   returns  { edits, rest, cut, bare, stray }; `rest` is the reply without
 *            the blocks, `cut` says a block has no END_FILE line and counts
 *            for nothing, `bare` is the path of a block with no code fence,
 *            `stray` that a block ended at an END_FILE inside its content
 */
export function fileBlocks(reply) {
  const header = /^[ \t]*(?:\*\*)?(WRITE_FILE|PATCH_FILE):[ \t]*`?([^`\n]+?)`?(?:\*\*)?[ \t]*$/gm,
    edits = [];
  let rest = String(reply ?? ''),
    cut = false,
    bare;

  for(let m; (m = header.exec(rest)); ) {
    /* between header and fence only blank lines and code block labels */
    const open = /^(?:\n[^\n`~{]{0,30}){0,6}\n[ \t]*(`{3,}|~{3,})[^\n`]*\n/.exec(rest.slice(header.lastIndex));

    if(!open) {
      bare ??= m[2];
      continue;
    }

    const from = header.lastIndex + open[0].length,
      close = new RegExp('(?:^|\\n)[ \\t]*' + open[1] + '[ \\t]*\\n(?:[ \\t]*\\n)*[ \\t]*END_FILE[ \\t]*(?=\\n|$)', 'g');

    close.lastIndex = from - 1;

    const c = close.exec(rest),
      end = c ? close.lastIndex : rest.length;

    if(!c) cut = true;
    else {
      const body = rest.slice(from, Math.max(from, c.index)),
        path = m[2];

      if(m[1] === 'WRITE_FILE') edits.push({ path, content: c.index < from ? '' : body + '\n' });
      else {
        const hunks = hunksOf(body.split('\n'));

        for(const h of hunks.length ? hunks : [{ old: '', new: '' }]) edits.push({ path, ...h });
      }
    }

    rest = rest.slice(0, m.index) + ' '.repeat(end - m.index) + rest.slice(end);
    header.lastIndex = end;
  }

  const stray = !!edits.length && /^[ \t]*END_FILE[ \t]*$/m.test(rest);

  return { edits, rest, cut, bare, stray };
}
