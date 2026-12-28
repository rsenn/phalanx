/* block-ink: highlighting for a planner block, light inks for its black background.
 *
 * ```js
 * const paint = blockPainter();
 * paint('REPLY FORMAT: ...');   // { text }, markdown until here
 * paint('{"calls": []}');       // { text } with keys, strings and numbers coloured
 * paint('PATCH_FILE: `a.js`');  // diff from here to END_FILE
 * paint('+new');                // { text: '+new', back: '#1f4d26' }
 * paint('diff --git a/a b/a');   // a git diff, to the first line that is none
 * ```
 *
 * One painter per block, fed the lines in order; a line's section depends
 * on the ones before it. The visible text is never changed.
 */
import { fgSgr } from '../ansi.js';

export const BLOCK_TEXT = '#e6e6e6';

const INK = fgSgr(BLOCK_TEXT);
const [BLUE, GREEN, VIOLET, BROWN, GREY] = ['#9ecbff', '#b5e89b', '#d7b4ff', '#ffcf8a', '#a0a0a0'].map(fgSgr);
/* rows of a diff get a background of their own: red or green ink is lost on a red or green agent */
export const ADD_BACK = '#1f4d26',
  DEL_BACK = '#6e2222';

/* never a full reset: that would take the block's background with it */
const ink = (color, s) => `${color}${s}${INK}`;
const bold = s => `\x1b[1m${s}\x1b[22m`;

const json = line =>
  line.replace(/("(?:[^"\\]|\\.)*")(\s*:)?|(-?\b\d+(?:\.\d+)?\b)|\b(true|false|null)\b/g, (m, str, colon, num, lit) => {
    if(str) return colon ? ink(BLUE, str) + colon : ink(GREEN, str);
    return ink(num ? VIOLET : BROWN, m);
  });

function markdown(line) {
  if(/^\s*(#{1,6}\s|»)/.test(line)) return ink(BLUE, bold(line));

  return line
    .replace(/^(\s*)([-*]|\d+\.)(\s)/, (m, pad, mark, gap) => pad + ink(BLUE, mark) + gap)
    .replace(/(`+)([^`]+)\1|\*\*([^*]+)\*\*/g, (m, tick, code, strong) => (strong ? bold(m) : ink(BROWN, m)));
}

export function blockPainter() {
  let fence = null, // the language of the open ``` block
    patch = false,
    format = false,
    git = null; // in a bare git diff: 'head' or 'hunk'

  const changed = line => {
    if(line.startsWith('@@')) return { text: ink(VIOLET, line) };
    if(line.startsWith('+')) return { text: line, back: ADD_BACK };
    if(line.startsWith('-')) return { text: line, back: DEL_BACK };
    return { text: line };
  };

  return line => {
    /* a report carries git's output as it is, without a fence */
    if(fence === null && !patch) {
      if(/^diff --git /.test(line)) {
        git = 'head';
        return { text: ink(VIOLET, bold(line)) };
      }
      if(/^@@ -\d/.test(line)) git = 'hunk';
      /* a blank context line of a diff still has its space */
      if(git === 'hunk') {
        if(/^[ +\\@-]/.test(line)) return changed(line);
        git = null;
      } else if(git === 'head') {
        if(/^(index|---|\+\+\+|new file|deleted file|old mode|new mode|similarity|rename|copy|Binary) /.test(line)) return { text: ink(GREY, line) };
        git = null;
      }
    }

    const mark = /^\s*```(\S*)\s*$/.exec(line);

    if(mark) {
      fence = fence === null ? mark[1] : null;
      return { text: ink(GREY, line) };
    }

    if(/^\s*END_FILE\b/.test(line)) {
      patch = false;
      return { text: ink(VIOLET, bold(line)) };
    }

    const file = /^\s*(PATCH_FILE|WRITE_FILE):/.exec(line);

    if(file && fence === null) {
      patch = file[1] === 'PATCH_FILE';
      return { text: ink(VIOLET, bold(line)) };
    }

    if(fence === 'diff' || patch) return changed(line);

    if(/^REPLY FORMAT\b/.test(line)) {
      format = true;
      return { text: markdown(line) };
    }

    if(/^(js|javascript|json[5c]?)$/i.test(fence) || (fence === null && format && /^\s*[{[]/.test(line))) return { text: json(line) };

    return { text: fence === null ? markdown(line) : line };
  };
}
