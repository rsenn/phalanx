/* highlight-sh.js: shell code coloured line by line, in the terminal
 * colours of qjs-modules/utilities/highlight.js
 */

/* bold 8-colour; each span ends by resetting weight and foreground only, so
 * a background around the code block stays */
const span = color => s => `\x1b[1;${color}m${s}\x1b[22;39m`;
const keyword = span(31);
const comment = span(32);
const identifier = span(33);
const number = span(34);
const command = span(35); /* `backticks` */
const punct = span(36); /* strings too */

const KEYWORDS = new Set('case coproc do done elif else esac fi for function if in select then time until while'.split(' '));

/* comment (a # that starts a word), escape, quote, variable, number, word,
   punctuation, in this order of precedence */
const TOKEN = /((?<![^\s;|&()])#.*)|(\\.)|(["'`])|(\$(?:\{[^}"'`]*\}|[A-Za-z_]\w*|[\d@*#?!$-]))|(\d+(?![\w-]))|([A-Za-z_0-9][\w-]*)|([^\s\w"'`\\#$]+|[\\#$])/g;
const HEREDOC = /(?<!<)<<(-?)\s*\\?(["']?)([A-Za-z_]\w*)\2/;

/** whether a fence's language word is a shell's */
export const isShell = lang => /^(sh|bash|zsh|ksh|dash|ash|shell)$/i.test(lang ?? '');

/* the index after the closing `quote` from `i` on, or -1 */
function closing(line, i, quote) {
  for(; i < line.length; i++) {
    if(line[i] === quote) return i + 1;
    if(line[i] === '\\' && quote !== "'") i++;
  }

  return -1;
}

/**
 * shPainter: colours the lines of one shell block, fed in order; an open
 * quote or here-document colours the lines up to its end.
 *
 * ```js
 * const paint = shPainter();
 * lines.map(paint); // one coloured line each, the characters unchanged
 * ```
 */
export function shPainter() {
  let quote = null; /* the quote left open */
  let here = null; /* { word, tabs } of a here-document */

  const quoted = (q, text) => (q === '`' ? command : punct)(text);

  return line => {
    if(here) {
      if((here.tabs ? line.replace(/^\t+/, '') : line) !== here.word) return line && punct(line);
      here = null;
      return identifier(line);
    }

    let out = '',
      pos = 0,
      next = null;

    if(quote) {
      const end = closing(line, 0, quote);

      if(end < 0) return line && quoted(quote, line);
      out = quoted(quote, line.slice(0, end));
      pos = end;
      quote = null;
    }

    while(pos < line.length) {
      TOKEN.lastIndex = pos;
      const m = TOKEN.exec(line);

      if(!m) break;

      const [text, note, escape, open, variable, num, word] = m;
      out += line.slice(pos, m.index);
      pos = m.index + text.length;

      if(open) {
        const end = closing(line, pos, open);

        if(end < 0) quote = open;
        out += quoted(open, line.slice(m.index, end < 0 ? line.length : end));
        pos = end < 0 ? line.length : end;
        continue;
      }

      /* `<<EOF` outside quotes and comments starts after this line */
      if(!note && !next && text.startsWith('<<')) {
        const h = HEREDOC.exec(line.slice(m.index));
        if(h && h.index === 0) next = { tabs: h[1] === '-', word: h[3] };
      }

      if(note) out += comment(text);
      else if(variable) out += identifier(text);
      else if(num) out += number(text);
      else if(word) out += KEYWORDS.has(text) ? keyword(text) : identifier(text);
      else out += punct(text);
    }

    here = next;
    return out + line.slice(pos);
  };
}
