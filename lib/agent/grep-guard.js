/**
 * grep-guard: a recursive grep that would scan a big tree gets a time limit and a line cap.
 *
 * ```js
 * guardGrep('grep -rn foo .')   // { command: 'timeout 15 grep -rn foo . | head -200', note: '...' }
 * guardGrep('grep -rn foo . --include=*.js')   // null: already narrowed
 * ```
 *
 *   string  command  the run_command script
 *
 *   returns  { command, note } for a single plain `grep -r` / `grep -R` with no narrowing, else null
 *
 * Only one plain command is touched: any `;`, `&&`, `||`, `|`, redirect, subshell or heredoc leaves it alone.
 * Narrowed means --include, --exclude-dir, -m / --max-count, or -l / -c / -q (short output, stops early).
 */
export const GREP_SECONDS = 15;
export const GREP_LINES = 200;

const RECURSIVE = /^grep\s+(?:\S+\s+)*?(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive|--dereference-recursive)(?=\s)/;
const NARROW = /(^|\s)(--include\S*|--exclude\S*|-m\s*\d+|--max-count\S*|-[a-zA-Z]*[lcq][a-zA-Z]*)(?=\s|$)/;
const COMPOUND = /[;&|<>`()]|\$\(|\n/;

export function guardGrep(command) {
  const c = String(command ?? '').trim();

  if(!RECURSIVE.test(c) || COMPOUND.test(c) || NARROW.test(c)) return null;

  return {
    command: `timeout ${GREP_SECONDS} ${c} | head -${GREP_LINES}`,
    note: `(harness: recursive grep limited to ${GREP_SECONDS} s and the first ${GREP_LINES} lines; add --include=GLOB, -m N or a narrower path for the full result)`,
  };
}
