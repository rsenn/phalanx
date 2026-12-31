/**
 * rawcolor: colors for the raw content Ctrl-O verbose mode shows - what
 * goes to the model, what it calls, what the tools and the gateway answer.
 * Pure string functions in the palette.js colors (teal keys, lime strings,
 * amber numbers, violet literals); nothing is written here.
 *
 * Except colorArgs() they never change the visible text: stripping the
 * escape sequences gives back the input (test-rawcolor.js checks it).
 *
 * ```js
 * showPanel('tool result', colorContent(output, { code: name === 'read_file' }));
 * ```
 */
import { cPainter, isC } from './highlight-c.js';
import { isShell, shPainter } from './highlight-sh.js';
import { relPaths } from '../rel-path.js';
import { highlight } from './markdown.js';
import * as P from '../palette.js';

/* keep the existing exports */
const CSI = '\x1b[';

export const fg = hex => `${CSI}38;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}m`;
export const bg = hex => `${CSI}48;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}m`;

let RAW_KEY_SGR, RAW_STRING_SGR, HIGHLIGHT_SGR, RAW_LITERAL_SGR, DIFF_ADD_SGR, DIFF_DEL_SGR;
let JSON_KEY_SGR, JSON_STRING_SGR, JSON_NUMBER_SGR, JSON_LITERAL_SGR;

/* derived from the palette, again after every change (the theme editor) */
const derive = () => {
  RAW_KEY_SGR = fg(P.RAW_KEY);
  RAW_STRING_SGR = fg(P.RAW_STRING);
  HIGHLIGHT_SGR = fg(P.HIGHLIGHT);
  RAW_LITERAL_SGR = fg(P.RAW_LITERAL);
  DIFF_ADD_SGR = fg(P.DIFF_ADD);
  DIFF_DEL_SGR = fg(P.DIFF_DEL);
  JSON_KEY_SGR = fg(P.JSON_KEY);
  JSON_STRING_SGR = fg(P.JSON_STRING);
  JSON_NUMBER_SGR = fg(P.JSON_NUMBER);
  JSON_LITERAL_SGR = fg(P.JSON_LITERAL);
};

derive();
P.onThemeChange(derive);
const DIM = `${CSI}2m`;
const BOLD = `${CSI}1m`;
const RESET = `${CSI}0m`;

/* theme colors, defined in palette.js */
export { BORDER, HEADER, HINT, PROSE, INLINE_CODE, CODE_FENCE, CODE_STRING, CODE_BG, THEME } from '../palette.js';

export const paint = (color, s) => (s === '' || !color ? s : `${color}${s}${RESET}`);

/**
 * JSON text, one line at a time: keys lagoon, strings coral, numbers mango,
 * true/false/null hibiscus, punctuation dim. Works on a fragment too.
 */
export function colorJson(text) {
  return String(text).replace(/("(?:[^"\\\n]|\\.)*")(\s*:)?|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|\b(true|false|null)\b|([{}[\],:])/g, (m, str, colon, num, lit, punct) => {
    if(str) return colon ? paint(JSON_KEY_SGR, str) + paint(DIM, colon) : paint(JSON_STRING_SGR, str);
    if(num) return paint(JSON_NUMBER_SGR, num);
    if(lit) return paint(JSON_LITERAL_SGR, lit);
    return paint(DIM, punct);
  });
}

/** whether text is one JSON object or array */
const isJson = text => {
  const t = text.trim();
  if(!/^[{[]/.test(t) || t.length > 200000) return false;

  try {
    JSON.parse(t);
    return true;
  } catch(e) {
    return false;
  }
};

/**
 * Text of a message or a tool result, colored by what each line is: a JSON
 * document, a fenced code block (code highlighted), diff lines (+ green, -
 * red, @@ violet), `File: path` headers, grep style `path:line:text`,
 * error lines (red) and the [handoff]/[compacted] notes. `code` highlights
 * every line as source (a file read by read_file).
 */
export function colorContent(text, { code = false } = {}) {
  const s = String(text ?? '');
  if(isJson(s)) return s.split('\n').map(colorJson).join('\n');

  let fenced = false;

  return s
    .split('\n')
    .map(line => {
      if(/^\s*```/.test(line)) {
        fenced = !fenced;
        return paint(DIM, line);
      }

      if(fenced || code) return highlight(line);

      if(/^(diff --git|index |\+\+\+ |--- )/.test(line)) return paint(BOLD, line);
      if(/^@@/.test(line)) return paint(RAW_LITERAL_SGR, line);
      if(/^\+/.test(line)) return paint(DIFF_ADD_SGR, line);
      if(/^-/.test(line) && !/^-{3,}\s*$/.test(line)) return paint(DIFF_DEL_SGR, line);

      const file = /^(File: )(.+)$/.exec(line);
      if(file) return paint(DIM, file[1]) + paint(`${BOLD}${RAW_KEY_SGR}`, file[2]);

      const grep = /^([^\s:][^\s:]*):(\d+):(.*)$/.exec(line);
      if(grep) return `${paint(RAW_KEY_SGR, grep[1])}${paint(DIM, ':')}${paint(HIGHLIGHT_SGR, grep[2])}${paint(DIM, ':')}${grep[3]}`;

      if(/^\s*(error|Error|FAIL|fatal)\b/.test(line)) return paint(DIFF_DEL_SGR, line);
      if(/^\[(handoff|compacted)\]/.test(line)) return paint(RAW_LITERAL_SGR, line);
      if(/^\(.*\)$/.test(line)) return paint(DIM, line);
      return line;
    })
    .join('\n');
}

/* sub-agent result head in colors and a little unicode art.
 *
 *   `Sub-agent (qwen3:4b, summary, 24s) completed task "x":`
 *   becomes `╭─ ✦ Sub-agent ❬qwen3:4b❭ ◆ summary ◆ ⏱ 24s ─ ✔ completed task "x":`
 *
 * Not a colorContent rule: it adds visible characters. Other lines come
 * back unchanged.
 */
export function subAgentHead(line) {
  const m = /^Sub-agent \((.+), ([^,]+), (\d+)s\) completed task\b(.*)$/.exec(line);
  if(!m) return line;

  const [, model, kind, secs, rest] = m;
  const sep = paint(DIM, ' ◆ ');

  return [
    paint(DIM, '╭─ '),
    paint(`${BOLD}${RAW_LITERAL_SGR}`, '✦ Sub-agent'),
    paint(RAW_KEY_SGR, ` ❬${model}❭`),
    sep,
    paint(RAW_STRING_SGR, kind),
    sep,
    paint(HIGHLIGHT_SGR, `⏱ ${secs}s`),
    paint(DIM, ' ─ '),
    paint(`${BOLD}${DIFF_ADD_SGR}`, '✔ completed task'),
    rest ? paint(DIM, rest) : '',
  ].join('');
}

/* a tool result as colorContent shows it; a spawn_agent result also gets the subAgentHead decoration on its first line */
export function colorResult(name, text, opts) {
  const s = String(text ?? '');
  const head = name === 'spawn_agent' ? subAgentHead(s.split('\n', 1)[0]) : null;
  if(!head || head === s.split('\n', 1)[0]) return colorContent(s, opts);

  const nl = s.indexOf('\n');
  return nl < 0 ? head : `${head}\n${colorContent(s.slice(nl + 1), opts)}`;
}

/**
 * A tool call's arguments: JSON, but a string with line breaks (the text
 * an edit puts in, a file written) is shown as a block of lines below its
 * key, code highlighted, instead of one line of \n escapes.
 */
export function colorArgs(args) {
  const entries = Object.entries(args ?? {}).map(([k, v]) => [k, typeof v == 'string' ? relPaths(v) : v]);
  if(!entries.length) return paint(DIM, '(no arguments)');

  return entries
    .map(([key, value]) => {
      const head = `${paint(RAW_KEY_SGR, key)}${paint(DIM, ':')}`;
      if(typeof value === 'string' && value.includes('\n'))
        return `${head}\n${value
          .split('\n')
          .map(l => `${paint(DIM, '│')} ${highlight(l)}`)
          .join('\n')}`;
      return `${head} ${colorJson(JSON.stringify(value))}`;
    })
    .join('\n');
}

/**
 * The lines of formatMeta() (`key   value`, then `headers` and indented
 * `x-name: value`): keys dim, a status by class (2xx green, 4xx amber,
 * 5xx red), routes and names teal, numbers with units amber.
 */
export function colorMeta(text) {
  let inHeaders = false;

  return String(text ?? '')
    .split('\n')
    .map(line => {
      if(line === 'headers') {
        inHeaders = true;
        return paint(DIM, line);
      }

      if(inHeaders) {
        const h = /^(\s+)([^:]+)(:\s*)(.*)$/.exec(line);
        return h ? `${h[1]}${paint(RAW_LITERAL_SGR, h[2])}${paint(DIM, h[3])}${h[4]}` : line;
      }

      const m = /^(\S[\S ]{0,10}?)(\s+)(.*)$/.exec(line);
      if(!m) return line;

      const [, key, gap, value] = m;
      let v = value;

      if(key.trim() === 'status') {
        const code = parseInt(value, 10);
        v = paint(code >= 500 ? DIFF_DEL_SGR : code >= 400 ? HIGHLIGHT_SGR : DIFF_ADD_SGR, value);
      } else if(/^(requested|model|routed via|platform|provider|trail)/.test(key)) v = paint(RAW_KEY_SGR, value);
      else v = value.replace(/\b\d[\d.,]*(?:ms|s|k|M|%)?\b/g, n => paint(HIGHLIGHT_SGR, n));

      return `${paint(DIM, key)}${gap}${v}`;
    })
    .join('\n');
}

/**
 * Color reasoning text with structure highlights while keeping the
 * sky-blue italic base (\x1b[3;38;2;64;128;255m) and panel border #f472b6.
 *
 * Highlights inside the base prose tone:
 *   - Fenced code blocks (``` ... ```): reuse highlight()
 *   - Inline backtick spans (`...`): lime accent
 *   - List markers at line starts (1., 2., - , * ): teal marker
 *   - Bold emphasis (**text**): restore base SGR after
 *   - Markdown headings (# ##): teal heading marker
 *   - Numbers: amber
 *   - Quoted strings: lime
 *   - File paths / line references: teal bold
 *
 * Rules:
 *   - After every inner highlight span the base SGR is restored
 *     (\x1b[3;38;2;64;128;255m) so the rest of the line keeps the
 *     reasoning italic tone, not plain white.
 *   - Each line ends with \x1b[0m so the #f472b6 panel frame and
 *     trailing lines do not inherit italic or foreground colors.
 *   - stripAnsi(colorReasoning(s)) === s  (only ANSI added, chars intact).
 */
/**
 * the last `max` characters of `text`, from the start of a line (all of it when shorter): the part of a growing
 * reasoning a live panel can show, so colouring it does not cost more with every chunk
 */
export function lastLines(text, max = 6000) {
  if(text.length <= max) return text;
  const cut = text.indexOf('\n', text.length - max);
  return cut < 0 ? text.slice(-max) : text.slice(cut + 1);
}

export function colorReasoning(text) {
  const BASE_SGR = fg(P.PROSE);
  const TOKEN = /`[^`\n]*`?|"[^"\n]*"|\*\*[^*\n]+\*\*|(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g;
  let fenced = false;
  let code = null; /* the C or shell painter of the open fence */

  /* one line: spans are cut from the plain text, so an escape sequence
     is never scanned again; the base tone is restored after each span */
  const colorLine = line => {
    if(/^\s*```/.test(line)) {
      fenced = !fenced;
      const lang = /```\s*([\w+-]*)/.exec(line)[1];
      code = !fenced ? null : isC(lang) ? cPainter() : isShell(lang) ? shPainter() : null;
      return `${fg(P.CODE_FENCE)}\x1b[3m${line}\x1b[23m${RESET}`;
    }
    if(fenced) return `${fg(P.CODE_FENCE)}${bg(P.CODE_BG)}${code ? code(line) : line}\x1b[0m${RESET}`;

    const marker = /^(\s*)([-*+]|\d+\.)/.exec(line);
    const head = /^(#{1,6})/.exec(line);
    let out = BASE_SGR;
    let rest = line;

    if(marker) {
      out += marker[1] + (/^\d/.test(marker[2]) ? fg(P.HEADER) : fg(P.INLINE_CODE)) + marker[2] + BASE_SGR;
      rest = line.slice(marker[0].length);
    } else if(head) {
      out += fg(P.HEADER) + head[1] + BASE_SGR;
      rest = line.slice(head[0].length);
    }

    out += rest.replace(TOKEN, m => {
      const color = m[0] === '`' || m[0] === '"' ? fg(P.INLINE_CODE) : m[0] === '*' ? BOLD : fg(P.CODE_STRING);
      return color + m + BASE_SGR;
    });
    return out + RESET;
  };

  return String(text ?? '')
    .split('\n')
    .map(colorLine)
    .join('\n');
}

/** 38;2;r;g;b text from a #rrggbb color */
export const fgHex = (hex, text) =>
  `\x1b[38;2;${hex
    .slice(1)
    .match(/.{2}/g)
    .map(h => parseInt(h, 16))
    .join(";")}m${text}\x1b[0m`;

/** a tool call's arguments, one "→ key: value" each: a command in ``` ```, a long or multi-line text in a fenced block, else the value */
export function callText(tc) {
  const args = tc.args ?? tc.function?.arguments ?? {};
  const arrow = k => `\x1b[38;2;192;132;252m→ ${k}:\x1b[0m`;
  const lime = s => `\x1b[38;2;163;230;53m${s}\x1b[0m`;
  if(typeof args !== "object" || args === null) return `${arrow("arguments")} ${colorJson(JSON.stringify(args))}`;

  const entries = Object.entries(args);
  if(!entries.length) return `${arrow("(no arguments)")}`;

  return entries
    .map(([k, v]) => {
      if(typeof v !== "string") return `${arrow(k)} ${colorJson(JSON.stringify(v))}`;
      if(k === "command" && !v.includes("\n")) return `${arrow(k)} ${lime(`\`\`\`${v}\`\`\``)}`;
      if(v.includes("\n") || v.length > 120) return `${arrow(k)}\n${lime(`\`\`\`\n${v}\n\`\`\``)}`;
      return `${arrow(k)} ${lime(v)}`;
    })
    .join("\n");
}
