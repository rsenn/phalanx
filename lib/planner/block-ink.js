/* block-ink: highlighting for a planner block, dark inks that read on every agent colour.
 *
 * ```js
 * const paint = blockPainter();
 * paint('REPLY FORMAT: ...');   // { text }, markdown until here
 * paint('{"calls": []}');       // { text } with keys, strings and numbers coloured
 * paint('PATCH_FILE: `a.js`');  // diff from here to END_FILE
 * paint('+new');                // { text: '+new', back: '#c9f2c9' }
 * ```
 *
 * One painter per block, fed the lines in order; a line's section depends
 * on the ones before it. The visible text is never changed.
 */
import { fgSgr } from '../ansi.js';
import { AGENT_INK } from '../agent-colors.js';

const INK = fgSgr(AGENT_INK);
const [BLUE, GREEN, VIOLET, BROWN, GREY] = ['#08246b', '#0b3d0b', '#4a1a6b', '#5c3200', '#3a3a3a'].map(fgSgr);
/* rows of a diff get a background of their own: red or green ink is lost on a red or green agent */
export const ADD_BACK = '#c9f2c9',
  DEL_BACK = '#f7c6c6';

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
    format = false;

  return line => {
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

    if(fence === 'diff' || patch) {
      if(line.startsWith('@@')) return { text: ink(VIOLET, line) };
      if(line.startsWith('+')) return { text: line, back: ADD_BACK };
      if(line.startsWith('-')) return { text: line, back: DEL_BACK };
      return { text: line };
    }

    if(/^REPLY FORMAT\b/.test(line)) {
      format = true;
      return { text: markdown(line) };
    }

    if(/^(js|json)$/.test(fence) || (fence === null && format && /^\s*[{[]/.test(line))) return { text: json(line) };

    return { text: fence === null ? markdown(line) : line };
  };
}
