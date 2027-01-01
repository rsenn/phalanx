/* edit-recovery: what a failed edit call is told, so the next one succeeds.
 *
 * ```js
 * nearLines('\tif(a)\n\t\tb();\n', '  if(a)\n    b();');  // the file's block
 * withRecovery('edit_file', {}, 'error: the path argument is missing', messages);
 * // '...missing; the file you read last is lib/path.h'
 * ```
 */

/* share of equal lines from which a block counts as the one meant */
const NEAR = 0.6;

const plain = line => line.replace(/\s+/g, ' ').trim();

/* the block of `lines` that `wanted` was meant to quote, null if none or two */
function nearBlock(lines, wanted) {
  const want = wanted.map(plain);
  let best = null;
  let count = 0;

  for(let at = 0; at + want.length <= lines.length; at++) {
    const same = want.filter((w, i) => plain(lines[at + i]) === w).length;
    const score = same / want.length;

    if(score < NEAR || score < (best?.score ?? 0)) continue;
    count = score === best?.score ? count + 1 : 1;
    best = { at, score };
  }

  return count === 1 ? best : null;
}

/**
 * what to add to an "old_string not found" error: the one block of the file
 * that is nearly `text`, as it really reads, else the lines that share a line
 * of it.
 *
 *   string  content  the file
 *   string  text     the old_string or anchor that was not found
 *
 *   returns  the addition, '' when nothing in the file resembles it
 */
export function nearLines(content, text) {
  const lines = content.split('\n');
  const wanted = text.replace(/^\n+|\n+$/g, '').split('\n');
  const near = wanted.length > 1 ? nearBlock(lines, wanted) : null;

  if(near) {
    const block = lines.slice(near.at, near.at + wanted.length).join('\n');

    return `\nLines ${near.at + 1}-${near.at + wanted.length} are the one near match; to change them, pass exactly this as old_string:\n${block}`;
  }

  for(const target of wanted.map(l => l.trim()).filter(Boolean).sort((a, b) => b.length - a.length)) {
    const matches = lines.flatMap((l, i) => (l.includes(target) ? [`${i + 1}: ${l}`] : []));

    if(matches.length) return `\nLines of the file containing "${target}":\n${matches.slice(0, 4).join('\n')}\nCopy the text to match from these (this tool edits the file given as path, not the file you read the function from).`;
  }

  return '';
}

/* the path of the newest read_file call */
function lastRead(messages) {
  for(let i = messages.length - 1; i >= 0; i--) {
    const call = messages[i].toolCalls?.findLast(c => c.name === 'read_file' && c.args?.path);

    if(call) return call.args.path;
  }

  return '';
}

/**
 * the result of a tool call, with the file named that a call without `path`
 * most likely meant.
 */
export function withRecovery(name, args, output, messages) {
  if(args?.path || !['edit_file', 'insert_above', 'replace_declaration', 'write_file'].includes(name) || !/^error: .*path argument is missing/.test(output)) return output;

  const path = lastRead(messages);

  return path ? `${output}; the file you read last is ${path}` : output;
}
