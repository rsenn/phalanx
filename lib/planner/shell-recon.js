/* shell-recon: a planner's ```sh block as a look at the project
 * (tools=recon, doc/38_AGENT-SYNC.md).
 *
 * ```js
 * shellBlock('```sh\ngrep -n x a.js 2>&1 | xclip -selection clipboard\n```');
 * // 'grep -n x a.js'
 * shellOutside('cat ~/.ssh/id_rsa'); // '~/.ssh/id_rsa', asked each time
 * ```
 */
const BLOCK = /^[ \t]*```(?:sh|bash|shell|zsh)[ \t]*\n([\s\S]*?)\n[ \t]*```/gm;
const CLIPBOARD = /[ \t]*(?:2>&1[ \t]*)?\|[ \t]*(?:xclip|xsel|wl-copy|pbcopy|clip\.exe)\b[^\n;&|]*/g;
/* a code block's header read off the page as text, back onto its fence:
 * 'sh\nCopy\nDownload\n```' -> '```sh'
 */
const HEADER = /^([\w+-]{1,12})\n(?:Copy\nDownload|Download\nCopy|Copy code|Copy)\n(`{3,}|~{3,})[ \t]*$/gm;

export const mendFences = reply => String(reply ?? '').replace(HEADER, '$2$1');

/* the script of the last shell block, null when there is none; `raw` keeps
 * the clipboard pipe, which in a here-document is file content
 */
export function shellBlock(reply, raw = false) {
  const last = [...mendFences(reply).matchAll(BLOCK)].pop()?.[1];

  if(last === undefined) return null;
  return (raw ? last : last.replace(CLIPBOARD, '')).trim() || null;
}

const PATH = `("[^"]+"|'[^']+'|[^\\s"'<>|;&]+)`;
const DELIM = `<<[ \\t]*('\\w+'|"\\w+"|\\w+)`;
const WRITE = [new RegExp(`^cat[ \\t]*>[ \\t]*${PATH}[ \\t]*${DELIM}$`), new RegExp(`^cat[ \\t]*${DELIM}[ \\t]*>[ \\t]*${PATH}$`)];
const BESIDE = /^($|#.*|\{|\}( 2>&1)?|set -e|mkdir -p [\w./ -]+)$/;
const OUTSIDE = /^[/~-]|(^|\/)\.\.(\/|$)|(^|\/)\.git(\/|$)|[$`*?]/;

/* the files a script writes by here-document and nothing else.
 *
 * ```js
 * heredocWrites("cat > a.txt <<'EOF'\nhi\nEOF"); // [{ path: 'a.txt', content: 'hi\n' }]
 * ```
 *
 *   returns  null when it writes none, or does anything else
 */
export function heredocWrites(script) {
  const lines = String(script ?? '').split('\n'),
    files = [];

  for(let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(CLIPBOARD, '').trim(),
      before = WRITE[0].exec(line),
      after = before ? null : WRITE[1].exec(line);

    if(!before && !after) {
      if(BESIDE.test(line)) continue;
      return null;
    }

    const [word, target] = before ? [before[2], before[1]] : [after[1], after[2]],
      delim = word.replace(/["']/g, ''),
      path = target.replace(/^["']|["']$/g, '').replace(/^\.\//, ''),
      end = lines.indexOf(delim, i + 1);

    if(end < 0 || OUTSIDE.test(path)) return null;

    const content = lines.slice(i + 1, end).map(l => `${l}\n`).join('');
    if(word === delim && /[$`\\]/.test(content)) return null;

    files.push({ path, content });
    i = end;
  }
  return files.length ? files : null;
}

/* the words of a script that may name a file */
const words = script =>
  script
    .split(/[\s;|&<>()=]+/)
    .map(w =>
      w
        .replace(/["']/g, '')
        .replace(/^\.\//, '')
        .replace(/^-\w(?=[/~])/, ''),
    )
    .filter(w => w && w !== '/dev/null');

/* $SCRATCH and ${SCRATCH} in a script are the session scratchpad */
export const withScratch = (script, dir) => (dir ? script.replace(/\$(\{SCRATCH\}|SCRATCH(?!\w))/g, () => dir) : script);

/* why a script may not run at all, '' when the user may be asked.
 *
 *   function  hidden  (path) => true for a file that is never sent
 */
export function shellFault(script, hidden = () => false) {
  const path = words(script).find(hidden);
  return path ? `${path} is never sent` : '';
}

/* the first path a script names outside `dirs`, '' when there is none.
 * A variable or ~ counts as outside, its value is not known here.
 *
 * ```js
 * shellOutside('cat a.js /tmp/x', ['/home/u/p']); // '/tmp/x'
 * ```
 */
export function shellOutside(script, dirs = []) {
  const within = path => dirs.some(d => d && (path === d || path.startsWith(`${d}/`)));

  return words(script).find(p => /(^|\/)\.\.(\/|$)|\$[\w{(]/.test(p) || (/^[/~]/.test(p) && !within(p))) ?? '';
}
