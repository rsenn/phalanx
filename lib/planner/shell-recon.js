/* shell-recon: a planner's ```sh block as a look at the project
 * (tools=recon, doc/38_AGENT-SYNC.md).
 *
 * ```js
 * shellBlock('```sh\ngrep -n x a.js 2>&1 | xclip -selection clipboard\n```');
 * // 'grep -n x a.js'
 * shellFault('cat ~/.ssh/id_rsa'); // 'it reaches outside the project: ~/.ssh/id_rsa'
 * ```
 */
import { isReadOnlyCommand } from '../agent/loop-control.js';

const BLOCK = /^[ \t]*```(?:sh|bash|shell|zsh)[ \t]*\n([\s\S]*?)\n[ \t]*```/gm;
const CLIPBOARD = /[ \t]*(?:2>&1[ \t]*)?\|[ \t]*(?:xclip|xsel|wl-copy|pbcopy|clip\.exe)\b[^\n;&|]*/g;
const QUOTED = /'[^']*'|"(?:[^"\\$`]|\\.)*"/g;
/* options of looking commands that write or run something */
const ACTS = /(^|\s)(--output|--pre|--open-files-in-pager|-O|-i|--in-place|-delete|-exec\w*|-ok\w*|-f(print|ls)\w*)(=|\s|$)|\bgit\s+branch\s+(?!-v)\S/;
/* a sed script that writes a file or runs a command */
const SED_ACTS = /\bsed\b[^|;&\n]*(['"])(?:[^'"]*[;{0-9$/])?\s*[we](\s[^'"]*)?\1/;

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

/* why a script may not run as a look, '' when it may.
 *
 *   function  hidden  (path) => true for a file that is never sent
 */
export function shellFault(script, hidden = () => false) {
  /* { a; b; } 2>&1 is its commands */
  const bare = script.replace(QUOTED, 'Q').replace(/(^|\n)[ \t]*\{[ \t]+/g, '$1').replace(/;?[ \t]*\}[ \t]*(2>&1)?[ \t]*(?=\n|$)/g, '');

  if(!isReadOnlyCommand(bare) || ACTS.test(bare) || SED_ACTS.test(script) || /(^|[^&])&($|[^&1])/.test(bare.replace(/2>&1/g, ''))) return 'only commands that read are run';

  for(const word of script.split(/[\s;|&<>()]+/)) {
    const path = word.replace(/["']/g, '').replace(/^\.\//, '');

    if(path === '/dev/null' || !path) continue;
    if(/^[/~]|(^|\/)\.\.(\/|$)|\$[\w{(]/.test(path)) return `it reaches outside the project: ${path}`;
    if(hidden(path)) return `${path} is never sent`;
  }
  return '';
}
