/* highlight-c.js: C and C++ code coloured line by line, in the terminal
 * colours of qjs-modules/utilities/highlight.js
 */

/* bold 8-colour; each span ends by resetting weight and foreground only, so
 * a background around the code block stays */
const span = color => s => `\x1b[1;${color}m${s}\x1b[22;39m`;
const keyword = span(31);
const comment = span(32);
const identifier = span(33);
const number = span(34);
const regex = span(35);
const punct = span(36); /* strings too */

const KEYWORDS = new Set(
  ('auto bool break case catch char class const constexpr continue default delete do double else enum explicit extern false ' +
    'float for friend goto if inline int long mutable namespace new noexcept nullptr operator private protected public ' +
    'register restrict return short signed sizeof static struct switch template this throw true try typedef typename union ' +
    'unsigned using virtual void volatile while _Alignas _Alignof _Atomic _Bool _Generic _Noreturn _Static_assert').split(' '),
);

/* comment, string, number, word, punctuation, in this order of precedence */
const TOKEN = /(\/\/.*|\/\*.*?(?:\*\/|$))|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(\.?\d(?:[eEpP][+-]|[\w.])*)|([A-Za-z_]\w*)|([^\sA-Za-z_0-9"'\/]+|\/)/g;

/** whether a fence's language word is one of C or C++ */
export const isC = lang => /^(c|h|cc|cpp|cxx|hh|hpp|c\+\+)$/i.test(lang ?? '');

/**
 * cPainter: colours the lines of one C block, fed in order; a block comment
 * left open colours the lines up to its end.
 *
 * ```js
 * const paint = cPainter();
 * lines.map(paint); // one coloured line each, the characters unchanged
 * ```
 */
export function cPainter() {
  let open = false; /* inside a block comment */

  const code = text =>
    text.replace(TOKEN, (m, note, str, num, word, sign) => {
      if(note) {
        open = note.startsWith('/*') && !(note.length > 3 && note.endsWith('*/'));
        return comment(note);
      }
      if(str) return punct(str);
      if(num) return number(num);
      if(word) return KEYWORDS.has(word) ? keyword(word) : identifier(word);
      return punct(sign);
    });

  return line => {
    if(open) {
      const end = line.indexOf('*/');

      if(end < 0) return line && comment(line);
      open = false;
      return comment(line.slice(0, end + 2)) + code(line.slice(end + 2));
    }

    /* a preprocessor line is one token */
    return /^\s*#\s*[a-z]+/.test(line) ? comment(line) : code(line);
  };
}
