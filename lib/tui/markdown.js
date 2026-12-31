/**
 * markdown: renders the model's markdown for the terminal, one line at a
 * time, so a streamed reply is shown as each line completes.
 *
 * ```js
 * const md = new MarkdownStream(80);  // width limits tables
 * formatOutput(text, 80);             // renders text only if it is markdown
 * stdout.puts(md.push(token));   // complete lines, styled
 * stdout.puts(md.end());         // the rest
 * ```
 *
 *   # Heading        bold, teal (level 1), amber (level 2), bold (3+)
 *   - item, 1. item  colored bullet or number, [ ] [x] as ☐ ☑
 *   > quote          dim bar
 *   | a | b |        a table (with its |---| row) in box lines, cells wrapped
 *   ```js ... ```    code in a frame, strings, numbers, comments and
 *                    keywords colored
 *   `code` **b** *i* ~~s~~ [text](url)   inline styles
 */
import { cPainter, isC } from './highlight-c.js';
import { isShell, shPainter } from './highlight-sh.js';
import { pad, stringWidth, stripAnsi, wrap } from 'terminal';
import { HIGHLIGHT, RAW_STRING, onThemeChange, REPLY, RAW_KEY, RAW_LITERAL, OK } from '../palette.js';

const CSI = '\x1b[';
const fg = hex => `${CSI}38;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}m`;

let RAW_KEY_SGR = fg(RAW_KEY);
let HIGHLIGHT_SGR = fg(HIGHLIGHT);
let RAW_STRING_SGR = fg(RAW_STRING);
let BASE = fg(REPLY);
let RAW_LITERAL_SGR = fg(RAW_LITERAL);
let DIFF_ADD_SGR = fg(OK);
const DIM = CSI + '2m';
const BOLD = CSI + '1m';
const RESET = CSI + '0m';

/* the theme editor changes the colours while the REPL runs */
onThemeChange(() => {
  RAW_KEY_SGR = fg(RAW_KEY);
  HIGHLIGHT_SGR = fg(HIGHLIGHT);
  RAW_STRING_SGR = fg(RAW_STRING);
  BASE = fg(REPLY);
  RAW_LITERAL_SGR = fg(RAW_LITERAL);
  DIFF_ADD_SGR = fg(OK);
});

/* the plain text of a reply in the reply color; every reset inside it (inline code, bold) starts the color again */
const body = s => (s ? BASE + s.replaceAll(RESET, RESET + BASE) + RESET : s);

const KEYWORDS = new Set(
  'async await break case catch class const continue def default delete do elif else enum export extends false fn for from func function if impl import in include instanceof let match mut new nil None null pub return self static struct switch this throw true True False try type typeof undefined var void while yield'.split(' '),
);

/* one line of code, colored by token: comments, strings, numbers, keywords */
export function highlight(line) {
  return line.replace(/(\/\/.*$|#(?!include|define)\s.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(\d[\d_.xXa-fA-F]*)\b|\b([A-Za-z_]\w*)\b/g, (m, comment, str, num, word) => {
    if(comment) return DIM + comment + RESET;
    if(str) return RAW_STRING_SGR + str + RESET;
    if(num) return HIGHLIGHT_SGR + num + RESET;
    return KEYWORDS.has(word) ? RAW_LITERAL_SGR + word + RESET : word;
  });
}

/* inline markdown of one line: `code` first, so nothing inside it is touched */
export function inline(text) {
  return text
    .split(/(`[^`]+`)/)
    .map((part, k) =>
      k % 2
        ? HIGHLIGHT_SGR + part.slice(1, -1) + RESET
        : part
            .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (m, a, b) => BOLD + (a ?? b) + RESET)
            .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\*)/g, (m, pre, t) => `${pre}${CSI}3m${t}${RESET}`)
            .replace(/~~([^~]+)~~/g, (m, t) => `${CSI}9m${t}${RESET}`)
            .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (m, t, u) => `${CSI}4m${t}${RESET}${DIM} (${u})${RESET}`),
    )
    .join('');
}

/* `| a | b |` -> ['a', 'b']; `\|` is a literal bar */
const cells = l =>
  l
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map(c => c.trim().replaceAll('\\|', '|'));

const isRow = l => /^\s*\|.*\|\s*$/.test(l);
const isRule = l => /^[\s|:-]*-[\s|:-]*$/.test(l) && l.includes('|');

/* a table in box lines, at most `width` columns: the widest column gives way
 * and its cells wrap. `lines` are header, |---| row, then the body rows */
export function table(lines, width = 100) {
  const align = cells(lines[1]).map(c => (c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : 'left'));
  const rows = [lines[0], ...lines.slice(2)].map(l => cells(l).map(inline));
  const count = Math.max(...rows.map(r => r.length));
  const size = s => stringWidth(stripAnsi(s));
  const widths = Array.from({ length: count }, (_, k) => Math.max(1, ...rows.map(r => size(r[k] ?? ''))));

  while(widths.reduce((a, w) => a + w + 3, 1) > width && Math.max(...widths) > 3) widths[widths.indexOf(Math.max(...widths))]--;

  const rule = (l, m, r) => DIM + l + widths.map(w => '─'.repeat(w + 2)).join(m) + r + RESET;
  const bar = DIM + '│' + RESET;
  const fill = (s, k) => {
    const room = widths[k] - size(s);
    const left = align[k] === 'right' ? room : align[k] === 'center' ? room >> 1 : 0;
    return ' '.repeat(Math.max(0, left)) + s + ' '.repeat(Math.max(0, room - left));
  };
  const row = (r, head) => {
    const parts = widths.map((w, k) => (size(r[k] ?? '') > w ? wrap(r[k], w) : [r[k] ?? '']));
    const high = Math.max(...parts.map(p => p.length));

    return Array.from({ length: high }, (_, i) => bar + parts.map((p, k) => ` ${fill(head && p[i] ? BOLD + p[i] + RESET : body(p[i] ?? ''), k)} `).join(bar) + bar);
  };

  return [rule('┌', '┬', '┐'), ...row(rows[0], true), rule('├', '┼', '┤'), ...rows.slice(1).flatMap(r => row(r)), rule('└', '┴', '┘')];
}

/* an invisible mark (OSC 7777) before a table's box: its row count and its
 * source, so the Tui can lay the box out again when the width changes. the
 * source is coded as numbers: nothing colours or matches a word inside it */
const TABLE_MARK = /\x1b\]7777;(\d+);([0-9a-z.]*)\x07/;

const tableMark = (lines, rows) => `\x1b]7777;${rows};${[...JSON.stringify(lines)].map(c => c.codePointAt(0).toString(36)).join('.')}\x07`;

/** the table mark in `text`: { rows, render(width) -> lines }, null without one */
export function readTableMark(text) {
  const m = TABLE_MARK.exec(text);
  if(!m) return null;

  const lines = JSON.parse(String.fromCodePoint(...m[2].split('.').map(n => parseInt(n, 36))));
  return { rows: +m[1], render: width => table(lines, width) };
}

/* source, a build or a shell script: its comments and strings read like
 * markdown. Fenced blocks are not looked at */
function isCode(plain) {
  const lines = plain.replace(/^\s*```[\s\S]*?^\s*```/gm, '').split('\n').filter(l => l.trim());
  const code = lines.filter(l => /[;{}]\s*(\/\/.*)?$|^\s*\w+\s*\(.*\)?\s*$|^\s*(\/\*|#include\b)|\*\/\s*$|^\s+\*( |$)/.test(l)).length;

  /* a share, so one line of prose that starts like code decides nothing */
  return /^#!/.test(plain) || code > lines.length / 5;
}

/* whether plain text is worth rendering: a table, a fenced block, or three
 * marks of at least two kinds. A diff or source code never is */
export function isMarkdown(text) {
  const all = stripAnsi(String(text));
  if(/^(diff --git |@@ -)/m.test(all) || isCode(all)) return false;

  const lines = String(text).split('\n').filter(l => !l.includes('\x1b'));
  const plain = lines.join('\n');

  if(lines.some((l, i) => isRow(l) && isRule(lines[i + 1] ?? ''))) return true;
  if((plain.match(/^\s*```/gm) ?? []).length >= 2) return true;

  const hits = [/^#{1,6} \S/gm, /\*\*[^*\n]+\*\*/g, /`[^`\n]+`/g, /\[[^\]\n]+\]\([^)\s]+\)/g, /^\s*([-*+]|\d+\.) \S/gm].map(re => (plain.match(re) ?? []).length);
  return hits.filter(n => n).length >= 2 && hits.reduce((a, b) => a + b) >= 3;
}

/* text for the terminal: rendered when it is markdown, else as it is. Lines
 * that carry colors already are left alone */
export function formatOutput(text, width, opts) {
  if(!isMarkdown(text)) return text;

  /* a fence that is never closed (text cut to size) would frame all the rest */
  const lines = String(text).split('\n');
  const fences = lines.flatMap((l, i) => (/^\s*```/.test(l) ? [i] : []));
  if(fences.length % 2) lines[fences.at(-1)] = `\u200b${lines[fences.at(-1)]}`;

  const md = new MarkdownStream(width, opts);
  return (md.push(lines.join('\n')) + md.end()).replace(/\n$/, String(text).endsWith('\n') ? '\n' : '');
}

/* a whole reply rendered, ending in a newline */
export function renderReply(text, width, opts) {
  const md = new MarkdownStream(width, opts);
  return md.push(`${text}\n`) + md.end();
}

export class MarkdownStream {
  #rest = '';
  #table = []; // rows held until the table ends
  #width;
  #reflow;

  /* reflow: each table carries its mark; only for text that goes into Tui#write */
  constructor(width, { reflow = false } = {}) {
    this.#width = width;
    this.#reflow = reflow;
  }
  #code = null; // language of the open fence, '' for none, null outside
  #paint = highlight; // the painter of its lines

  /** complete lines of text so far, rendered, each ending in \n */
  push(text) {
    const lines = (this.#rest + text).split('\n');
    this.#rest = lines.pop();
    return lines.map(l => this.#feed(l)).join('');
  }

  #feed(l) {
    if(this.#code === null && !l.includes('\x1b') && isRow(l)) {
      this.#table.push(l);
      return '';
    }

    return this.#flush() + (l.includes('\x1b') ? l : this.line(l)) + '\n';
  }

  /* the held rows: a box when there is a |---| row, else line by line */
  #flush() {
    const held = this.#table;
    this.#table = [];
    const boxed = held.length > 1 && isRule(held[1]);
    const out = boxed ? table(held, this.#width) : held.map(l => this.line(l));

    if(boxed && this.#reflow) out[0] = tableMark(held, out.length) + out[0];
    return out.map(l => l + '\n').join('');
  }

  /** whatever is left after the last newline, rendered */
  end() {
    const rest = this.#rest;
    this.#rest = '';
    const out = rest ? this.#feed(rest) : '';
    return (out + this.#flush()).replace(/\n$/, rest ? '' : '\n');
  }

  /** one line, with the state of an open code fence */
  line(l) {
    const fence = /^\s*```\s*([\w+-]*)/.exec(l);

    if(fence) {
      if(this.#code === null) {
        this.#code = fence[1];
        this.#paint = isC(fence[1]) ? cPainter() : isShell(fence[1]) ? shPainter() : highlight;
        return `${DIM}╭─${fence[1] ? ` ${fence[1]} ` : ''}${'─'.repeat(Math.max(2, 40 - fence[1].length))}${RESET}`;
      }

      this.#code = null;
      return `${DIM}╰${'─'.repeat(42)}${RESET}`;
    }

    if(this.#code !== null) return `${DIM}│${RESET} ${this.#paint(l)}`;

    let m;
    if((m = /^(#{1,6})\s+(.*)$/.exec(l))) return (m[1].length === 1 ? BOLD + RAW_KEY_SGR : m[1].length === 2 ? BOLD + HIGHLIGHT_SGR : BOLD) + stripAnsi(inline(m[2])) + RESET;
    if(/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) return DIM + '─'.repeat(40) + RESET;
    if((m = /^(\s*)>\s?(.*)$/.exec(l))) return `${m[1]}${RAW_KEY_SGR}▎${RESET} ${DIM}${inline(m[2])}${RESET}`;
    if((m = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(l))) return `${m[1]}${m[2] === ' ' ? '☐' : DIFF_ADD_SGR + '☑' + RESET} ${body(inline(m[3]))}`;
    if((m = /^(\s*)[-*+]\s+(.*)$/.exec(l))) return `${m[1]}${RAW_KEY_SGR}•${RESET} ${body(inline(m[2]))}`;
    if((m = /^(\s*)(\d+)([.)])\s+(.*)$/.exec(l))) return `${m[1]}${RAW_KEY_SGR}${m[2]}${m[3]}${RESET} ${body(inline(m[4]))}`;
    if(/^\s*\|.*\|\s*$/.test(l)) return body(inline(l).replace(/\|/g, DIM + '│' + RESET));

    return body(inline(l));
  }
}
