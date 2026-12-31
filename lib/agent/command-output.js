/** what the model is told when a command was killed by the time limit */
export const TIMEOUT_HINT = '\nHINT: the command ran into the time limit and was killed. Do not run it again unchanged: narrow it (test ONE file or a dry-run, head, grep -m, a smaller batch), give it more time with timeout_seconds (at most 600), or run it with background: true and read the log it names.';

/**
 * `text` cut to about `max` chars from the middle: the head (a third) and the tail (two thirds) stay, since the
 * error or the result of a command is at the end. Short text comes back unchanged.
 *
 * ```js
 * clipMiddle('a'.repeat(100) + 'END', 30);   // 'aaaaaaaaaa
... (73 chars cut) ...
aaaaaaaaaaaaaaaaaaaEND'
 * ```
 */
export function clipMiddle(text, max) {
  if(text.length <= max) return text;

  const head = Math.floor(max / 3);
  const tail = max - head;
  return `${text.slice(0, head)}\n... (${text.length - max} chars cut) ...\n${text.slice(text.length - tail)}`;
}

/**
 * run_command output over 150 lines (and 4 KB) keeps the first 100 and the last 20 lines, with the count between.
 *
 *   clipLines(threeHundredLines)   // lines 1-100, '... (300 lines; 180 omitted ...)', lines 281-300
 */
export function clipLines(text, max = 150, head = 100, tail = 20) {
  const s = String(text ?? '');
  if(s.length <= 4096) return s;

  const lines = s.split('\n');
  if(lines.length <= max) return s;

  const gone = lines.length - head - tail;
  return `${lines.slice(0, head).join('\n')}\n... (${lines.length} lines; ${gone} omitted: narrow it with grep or head, or redirect it to a file and read_file a range)\n${lines.slice(-tail).join('\n')}`;
}

/**
 * A tool result cut to its first `caps[name]` lines (a sub-agent's small model drowns in a long one); other tools and short
 * results unchanged.
 *
 *   capLines('list_directory', 'a\nb\nc', { list_directory: 2 })   // 'a\nb\n... (output truncated to save context. Please narrow your search.)'
 */
export function capLines(name, output, caps) {
  const n = caps?.[name];
  const text = String(output ?? '');
  if(!n) return output;

  const lines = text.split('\n');
  return lines.length <= n ? output : `${lines.slice(0, n).join('\n')}\n... (output truncated to save context. Please narrow your search.)`;
}
