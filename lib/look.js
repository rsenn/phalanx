/**
 * look: the visual style of the phalanx TUI - a teal to amber
 * gradient, rounded panels, meters - built from qjs-modules' terminal
 * widgets. Everything returns strings, nothing is written here.
 *
 * ```js
 * console.log(banner([['model', 'qwen']], ['/help lists commands'], 100));
 * console.log(panel('request #3', formatMeta(meta), tui.width));
 * ```
 */
import { cPainter } from './tui/highlight-c.js';
import { shPainter } from './tui/highlight-sh.js';
import { relPaths } from './rel-path.js';
import { describeContent } from './content-kind.js';
import { colorContent, colorJson } from './tui/rawcolor.js';
import { highlight as highlightCode } from './tui/markdown.js';
import { pad, stringWidth, stripAnsi, wrap } from 'terminal';
import { gradient, style } from 'terminal/style';
import * as widgets from 'terminal/widgets';
import { bigText, keyValue } from 'terminal/widgets';
import { piped } from './ansi.js';
import { expandTabs } from './tui/ansi.js';
import { fmtNum } from './session/usage-stats.js';
import { lineDiff, diffHunks } from './tui/line-diff.js';
import { onThemeChange, panelStyle, ACCENT, ARG_BG, ARROWS, ERROR, FILE, NUMBERS, MODEL, REMOTE, SHELL_OP, SHELL_PATH, SHELL_STRING, SHELL_VAR, SIZES, STOPS, TEXT, TIMES, TOKENS, TOOL_COLORS, WARN } from './palette.js';

/* colors, defined in palette.js */
export let C = { FILE, TOKENS, SIZES, TIMES, NUMBERS, ARROWS, STOPS, ACCENT, WARN, REMOTE, TEXT, ERROR, SHELL_OP, SHELL_PATH, SHELL_STRING, SHELL_VAR };
onThemeChange(() => Object.assign(C, { FILE, TOKENS, SIZES, TIMES, NUMBERS, ARROWS, STOPS, ACCENT, WARN, REMOTE, TEXT, ERROR, SHELL_OP, SHELL_PATH, SHELL_STRING, SHELL_VAR }));

export { FILE, TOKENS, SIZES, TIMES, NUMBERS, ARROWS, STOPS, ACCENT, WARN };

/** the marker in front of a model reply: waves rising into the sun, in the gradient (single-width glyphs only) */
export const replyMark = () => `${gradient('≋≈☼', C.STOPS)} `;

/** the marker in front of a line that arrived over the control socket, instead of a typed one */
export const remoteMark = () => `${style('⇄', { fg: C.ACCENT })} ${style('remote', { fg: C.ACCENT, bold: true })} ${style('❯', { fg: C.STOPS[1] })}`;

/** the text of a remote line: dark grey, so the marker stands out */
export const remoteText = text => style(text, { fg: C.REMOTE });
/* a remote line as a box of its own; styled per line, a border ends a colour */
export const remotePanel = (text, cols) => panel('⇄ remote', String(text).split('\n').map(remoteText).join('\n'), cols, { type: 'remote' });

/** the control socket line: where it listens and how to talk to it, in colour */
export const controlNote = (path, name) =>
  piped
    ? `(control socket: ${path}, session name: ${name} - phalanx-ctl -s ${name} send ...)`
    : `${style('⇄', { fg: C.ACCENT })} ${style('control socket', { fg: C.ACCENT, bold: true })} ${style(path, { fg: C.FILE })} ${style('·', { dim: true })} ${style('session', { fg: C.ACCENT })} ${style(name, { fg: C.STOPS[1], bold: true })} ${style('·', { dim: true })} ${style(`phalanx-ctl -s ${name} send …`, { fg: C.WARN })}`;

const N = String.raw`\d[\d.,]*`;
const HL_RE = new RegExp(
  [
    /* a model id: a known family with a version or a tag */
    String.raw`(?<model>\b(?:[\w-]+\/)?(?:qwen|gemini|gemma|agnes|gpt|claude|llama|deepseek|mistral|codestral|codegeex|lfm|glm|minimax|phi|kimi|nemotron)(?=[\w.:-]*[\d:])[\w.:-]*\w)`,
    String.raw`(?<path>(?:~?\.{0,2}\/)?(?:[\w.@+-]+\/)+[\w.@+-]*|\b[\w-]+\.(?:js|mjs|cjs|ts|json|md|c|h|cc|cpp|hpp|txt|sh|ya?ml|html|css|py|log|cmake)\b)`,
    String.raw`(?<arrow>->|=>|<-)`,
    String.raw`(?<tok>~?\b${N}[kM]?(?:\+${N}[kM]?)?(?= (?:tok|tokens|reasoning|cached|in|out)\b))`,
    String.raw`(?<size>~?\b${N}[kKMG]?B?(?= (?:chars|bytes|[KMG]B)\b)|~?\b${N}[KMG]B\b|~?\b${N}G\b)`,
    String.raw`(?<time>~?\b\d+(?:\.\d+)?(?:ms|min|s|m|h|d)\b)`,
    /* a whole word, so the digits in `qwen3` or `v1.2` are never a number */
    String.raw`(?<word>[A-Za-z_][\w.+-]*)`,
    String.raw`(?<num>~?\b${N}[kMG]?\b(?!-[A-Za-z]))`,
  ].join('|'),
  'g',
);

const ARROW = { '->': '→', '=>': '⇒', '<-': '←' };
/* read per call: the theme editor changes the colours while the REPL runs */
const hlColors = () => ({ path: FILE, tok: TOKENS, size: SIZES, time: TIMES, num: NUMBERS, arrow: ARROWS, model: MODEL });

/**
 * Generic highlighter: file names in the file colour, token counts, sizes, times and other numbers each in
 * their own, arrows drawn as → ⇒ ←; everything else in `base` (a style, may be empty).
 *
 * @param {string} text
 * @param {object} [base]  style of the remaining text
 */
export function highlight(text, base = {}) {
  if(piped) return String(text);
  let out = '';
  let at = 0;
  const HL = hlColors();

  for(const m of String(text).matchAll(HL_RE)) {
    const kind = Object.keys(m.groups).find(k => m.groups[k] !== undefined);
    if(m.index > at) out += style(text.slice(at, m.index), base);
    out += style(kind === 'arrow' ? ARROW[m[0]] : m[0], kind === 'arrow' ? { fg: C.ARROWS, bold: true } : kind === 'word' ? base : { fg: HL[kind] });
    at = m.index + m[0].length;
  }

  return out + (at < text.length ? style(text.slice(at), base) : '');
}

/** kept for the callers that name it so: the highlighter with a base style */
export function paintText(text, base = {}) {
  if(!/\x1b\[/.test(text)) return highlight(text, base);

  /* text that carries its own colours (a model name in its strength colour): the escapes pass through and the
     text between a colour and its reset is left as it is, only the rest is highlighted */
  let open = false;
  return text
    .split(/(\x1b\[[0-9;]*m)/)
    .map((part, i) => {
      if(i % 2) {
        open = !/^\x1b\[0?m$/.test(part);
        return part;
      }
      return open || !part ? part : highlight(part, base);
    })
    .join('');
}

/** a file name or path in the file colour */
export const file = text => style(text, { fg: C.FILE });

/** "label: rest": the label bold in `color`, the rest painted (file names, numbers) */
function labelled(text, color) {
  const m = /^([A-Za-z][\w ]{1,24}):( [^]*)?$/.exec(text);
  if(!m) return paintText(text, { fg: C.TEXT }, true);
  return `${style(m[1] + ':', { fg: color, bold: true })}${m[2] ? paintText(m[2], { fg: C.TEXT }, true) : ''}`;
}

/** icon and colour of each kind of note() */
const NOTES = {
  info: ['ⓘ', () => C.ACCENT],
  ok: ['✓', () => C.ARROWS],
  warn: ['⚠', () => C.WARN],
  skip: ['⤼', () => C.STOPS[1]],
  attach: ['📎', () => C.ACCENT],
  link: ['⇄', () => C.ACCENT],
  wait: ['◌', () => C.ACCENT],
  resume: ['↻', () => C.STOPS[1]],
  quit: ['⏻', () => C.WARN],
  explore: ['⌕', () => C.ACCENT],
};

/* where every note, card and wave note is copied as plain text (repl.js: the control socket, so the web Monitor shows it) */
let noteSink = null;
export const setNoteSink = fn => (noteSink = fn);
export const mirror = (text, kind) => { try { noteSink?.(String(text), kind); } catch {} };

/** a one-line message: an icon in the accent colour, then the text dimmed; piped, the old `(text)` */
export const note = (text, kind = 'info') => {
  const [icon, colorFn] = NOTES[kind] ?? NOTES.info;
  const colour = typeof colorFn === 'function' ? colorFn() : colorFn;
  const out = piped ? `(${text})` : `${style(icon, { fg: colour })} ${labelled(text, colour)}`;

  mirror(piped ? text : out, kind);   // the web paints the line as the TUI does
  return out;
};

/**
 * a note with a list under it: an emoji and a bold coloured title, then one indented bullet per item
 *
 *   🚀 takeover: claude-sonnet-4-5 replaces auto
 *      • why  stronger (tier 1, running tier 4)
 *      • auto pauses at its next step
 *
 * an item may carry its own colours; piped, plain `title` and `  - item` lines
 */
export function card(emoji, title, items = [], colour = ACCENT) {
  if(piped) mirror([title, ...items.map(i => `  - ${i}`)].join('\n'), 'card');
  if(piped) return [`${title}`, ...items.map(i => `  - ${String(i).replace(/\x1b\[[0-9;]*m/g, '')}`)].join('\n');
  const m = /^([A-Za-z][\w ]{1,24}):( [^]*)?$/.exec(title);
  const head = m ? `${style(m[1] + ':', { fg: colour, bold: true })}${m[2] ?? ''}` : style(title, { fg: colour, bold: true });
  const out = [`${emoji} ${head}`, ...items.map(i => `   ${style('•', { fg: colour })} ${i}`)].join('\n');

  mirror(out, 'card');
  return out;
}

/** a status note: a wave in the accent colour, then the text dimmed */
export const waveNote = text => {
  const out = `${style('≋', { fg: ACCENT })} ${labelled(text, ACCENT)}`;

  mirror(piped ? text : out, 'wave');
  return out;
};

/* a horizontal line in the gradient, with an optional label; cached per cols and label (the label changes) -
   the cache is emptied when the theme changes, the colours come from STOPS */
const ruleCache = new Map();
onThemeChange(() => ruleCache.clear());
export let gradientRuleComputes = 0;
export const gradientRule = (cols, label = '') => {
  const key = `${cols}|${label}`;
  let out = ruleCache.get(key);
  if(out === undefined) {
    out = widgets.gradientRule(cols, label, STOPS);
    if(ruleCache.size >= 8) ruleCache.delete(ruleCache.keys().next().value);
    ruleCache.set(key, out);
    gradientRuleComputes++;
  }
  return out;
};

/** text in a rounded box with a bold title, at most cols - 1 wide. `type` names what the panel is (palette.js
    PANEL_TYPES, 'info' when none): its mode and colour come from the theme, a box with a border or a borderless panel on a
    background. An explicit `border`, `background` or `kind` in opts wins and the type is not used. TABs are expanded,
    as they count as one cell when measured and would push the right border out */
export const panel = (title, text, cols, { type, ...opts } = {}) =>
  widgets.panel(title, expandTabs(String(text)), cols, opts.border || opts.background || opts.kind ? opts : { ...panelStyle(type ?? 'info'), ...opts });

/** fraction as a bar of width cells, green, amber from 60 %, red from 85 % */
export const meter = (fraction, width) => widgets.meter(fraction, width, { ok: ARROWS, warn: WARN, bad: ERROR });

/** a share as a meter in one calm color (teal): how much of something, not how close to a limit */
export const shareBar = (fraction, width) => widgets.meter(fraction, width, { color: STOPS[0] });

/** lines of left and right next to each other; path with the home directory as ~, cut at the left (terminal/widgets) */
export const { sideBySide, shortPath } = widgets;

/**
 * the startup screen and /about: the name in block letters, the facts
 * of the session in a panel beside it (below it on a narrow terminal),
 * a green status line and numbered tips
 */
export function banner(rows, tips, cols) {
  const name = cols >= 66 ? gradient(bigText('phalanx', { half: true }), STOPS) : [gradient(style('phalanx', { bold: true }), STOPS)];
  const nameWidth = Math.max(...name.map(stringWidth));
  const beside = cols - nameWidth - 3 >= 44;
  const info = keyValue(rows, { keyStyle: { fg: ACCENT, bold: true }, width: (beside ? cols - nameWidth - 3 : cols) - 8 });
  const box = panel('about', info.join('\n'), beside ? cols - nameWidth - 3 : cols).split('\n');
  const top = beside ? sideBySide(['', ...name], box) : [...name, '', ...box];
  const tip = (t, k) => `${style(`${k + 1}.`, { fg: ACCENT })} ${t.replace(/\/[a-z-]+/g, c => style(c, { fg: WARN, bold: true }))}`;

  return [...top, '', `${style('●', { fg: ARROWS })} ${style('session initialized', { fg: ARROWS })}`, '', style('Tips for getting started:', { bold: true }), ...tips.map(tip), ''].join('\n');
}

/** text that already is a panel (starts with a rounded corner) */
const isPanel = text => /^(\x1b\[[\d;]*m)*╭/.test(text);

/**
 * the output of a /command as a panel titled with the command line.
 * red border for errors, "key: value" lines get colored keys, a single
 * "(note)" line loses its parentheses.
 */
export function reportPanel(title, text, cols, opts = {}) {
  text = text.replace(/\n+$/, '');
  if(isPanel(text)) return text;

  const plain = stripAnsi(text);
  const error = /^error\b/m.test(plain) || text.includes('\x1b[31m');
  if(!plain.includes('\n') && /^\(.*\)$/.test(plain)) text = plain.slice(1, -1);

  text = text.replace(/^([a-z][a-z /-]{0,18}):( +|$)/gm, (m, k, sp) => style(k + ':', { fg: ACCENT }) + sp);
  return panel(title, text, cols, { ...opts, type: error ? 'error' : 'info' });
}

/* the phases of the moon for the windows: a minute, an hour, a day */
const WINDOW_GLYPH = { minute: '◔', hour: '◑', day: '●' };

const grouped = v => String(Math.trunc(+v)).replace(/\B(?=(\d{3})+$)/g, ',');

/**
 * /quota as a panel: a meter per window and kind (requests, tokens) showing how much is left (full = all of it), the
 * figures, a `?` where the endpoint reports more than its limit, a moon phase per window. A meter, its figures and the
 * border are green, amber from 60 % used, red from 85 %. `data` is quotaData(); at most cols - 1 wide.
 */
export function quotaPanel(data, cols) {
  const wide = cols >= 72;
  const barW = Math.max(8, Math.min(24, cols - (wide ? 62 : 44)));
  let worst = 0;
  const lines = [];

  for(const w of data.windows) {
    for(const kind of ['requests', 'tokens']) {
      const q = w[kind];
      const rem = +q.remaining;
      const lim = +q.limit;
      if(!Number.isFinite(rem) || !Number.isFinite(lim) || lim <= 0) continue;

      const odd = rem > lim;
      const used = odd ? 0 : 1 - rem / lim;
      if(!odd) worst = Math.max(worst, used);

      const tone = odd ? WARN : used >= 0.85 ? ERROR : used >= 0.6 ? WARN : ARROWS;
      const name = kind === 'requests' ? 'req' : 'tok';
      const head = `${style(WINDOW_GLYPH[w.window] ?? '○', { fg: ACCENT })} ${style(pad(w.window || 'now', 6), { fg: ACCENT, bold: true })} ${style(name, { dim: true })} `;
      const figures = `${style(grouped(rem), { fg: tone, bold: true })}${style(` / ${grouped(lim)}`, { dim: true })}`;
      const left = odd ? style(' ?', { fg: WARN, bold: true }) : wide ? style(` ${Math.round((1 - used) * 100)}% left`, { dim: true }) : '';
      const reset = q.reset ? style(` ↻ ${q.reset}`, { dim: true }) : '';
      lines.push(`${head}${widgets.meter(odd ? 1 : rem / lim, barW, { color: tone })} ${figures}${left}${reset}`);
    }
  }

  const when = data.at ? new Date(data.at).toISOString().slice(11, 19) : '';
  const top = `${style('◇', { fg: ACCENT })} ${style(data.route ?? '', { fg: ACCENT })}${when ? style(` · as of ${when}Z`, { dim: true }) : ''}`;
  const foot = style('x-ratelimit-* · ? = above its limit', { dim: true });
  const border = worst >= 0.85 ? ERROR : worst >= 0.6 ? WARN : ACCENT;
  return panel(`◈ quota`, [top, '', ...(lines.length ? lines : [style('(no limits with figures in the headers)', { dim: true })]), '', foot].join('\n'), cols, { border });
}

const HELP_KEY = 24;

/** one command of /help: the command in a fixed column, its text wrapped beside it, a long command on its own line */
function helpEntry(cmd, text, width) {
  const key = style(cmd, { fg: ACCENT, bold: true });
  const body = wrap(text, Math.max(20, width - HELP_KEY - 4));
  const indent = ' '.repeat(HELP_KEY + 4);

  if(stringWidth(cmd) > HELP_KEY) return ['  ' + key, ...body.map(l => indent + l)];
  return body.map((l, k) => (k ? indent : '  ' + pad(key, HELP_KEY) + '  ') + l);
}

/**
 * HELP_TEXT ("/cmd ARGS - what it does" per line) as a panel with
 * sections, each command highlighted and its text wrapped beside it
 */
export function helpPanel(helpText, sections, cols) {
  const entries = helpText.split('\n').map(l => {
    const k = l.indexOf(' - ');
    return k > 0 && l.startsWith('/') ? [l.slice(0, k).trim(), l.slice(k + 3)] : [null, l];
  });
  const width = cols - 6;
  const used = new Set();
  const out = [];

  for(const [title, names] of sections) {
    const rows = entries.filter(([c]) => c && names.some(n => c === n || c.startsWith(n + ' ') || c.startsWith(n + ',')));
    if(!rows.length) continue;

    rows.forEach(r => used.add(r));
    out.push(style(title, { bold: true, fg: WARN }), ...rows.flatMap(([c, t]) => helpEntry(c, t, width)), '');
  }

  const rest = entries.filter(r => r[0] && !used.has(r));
  if(rest.length) out.push(style('more', { bold: true, fg: WARN }), ...rest.flatMap(([c, t]) => helpEntry(c, t, width)), '');
  out.push(...entries.filter(([c, t]) => !c && t).map(([, t]) => style(t, { dim: true })));

  return panel('help', out.join('\n'), cols);
}

const num = n => style(String(n ?? '').padStart(4), { dim: true });

/**
 * a write tool's change, colored, with the file's line numbers
 *
 *     12 - old line
 *     12 + new line
 *
 * content is the file as it is now, before the change (after false) or
 * after it, to find the line. write_file shows the new content. With a
 * width, each row is cut to it.
 */
export function numberedDiff(name, args, content, after, width) {
  /* 7 columns: the line number and the sign */
  const fit = text => (width ? cutRow(text.replace(/\t/g, '  '), width - 7) : text);
  const lineOf = s => {
    const k = s && content ? content.indexOf(s) : -1;
    return k < 0 ? null : content.slice(0, k).split('\n').length;
  };
  const rows = (text, sign, from) =>
    String(text ?? '')
      .split('\n')
      .map((l, k) => style(`${num(from == null ? null : from + k)} ${sign} ${fit(l)}`, { fg: sign === '+' ? ARROWS : ERROR }));

  if(name === 'edit_file') {
    const gap = style(`${num(null)} …`, { dim: true });
    const one = ({ old_string, new_string }) => {
      const at = lineOf(after ? new_string : old_string);

      return diffHunks(lineDiff(old_string, new_string)).map(row => {
        if(!row) return gap;
        const [sign, text, i, j] = row;
        const line = `${num(at == null ? null : at + (j ?? i))} ${sign} ${fit(text)}`;
        return style(line, sign === ' ' ? { dim: true } : { fg: sign === '+' ? ARROWS : ERROR });
      });
    };

    return (args.edits?.length ? args.edits : [args]).flatMap((e, i) => [...(i ? [gap] : []), ...one(e)]).join('\n');
  }

  if(name === 'insert_above')
    return [style(`${num(lineOf(args.anchor))}   above: ${fit(String(args.anchor ?? '?').split('\n')[0])}`, { dim: true }), ...rows(args.text, '+', after ? lineOf(args.text) : lineOf(args.anchor))].join('\n');
  if(name === 'replace_declaration') return [style(`${num(null)}   ${args.name ?? '?'}:`, { dim: true }), ...rows(args.text, '+', null)].join('\n');
  if(name === 'write_file') return rows(args.content, '+', 1).join('\n');
  return '';
}

/* the files of a unified diff as numbered diffs, like numberedDiff's
 *
 *   returns  [{ path, diff }]; a file without hunks (rename, binary) is left out
 */
export function patchDiff(text) {
  const files = [];
  let from, path, rows, a, b;
  let old = 0,
    now = 0;

  for(const line of String(text).split('\n')) {
    let m;

    /* inside a hunk the counts say what a line is: "--- x" is a removed "-- x" */
    if(old > 0 || now > 0) {
      const sign = line[0] ?? ' ';
      if(sign === '\\') continue;

      const row = `${num(sign === '-' ? a : b)} ${sign} ${line.slice(1)}`;
      rows.push(style(row, sign === '+' ? { fg: ARROWS } : sign === '-' ? { fg: ERROR } : { dim: true }));
      if(sign !== '+') a++, old--;
      if(sign !== '-') b++, now--;
    } else if((m = /^--- (?:a\/)?([^\t]*)/.exec(line))) from = m[1];
    else if((m = /^\+\+\+ (?:b\/)?([^\t]*)/.exec(line))) {
      path = m[1] === '/dev/null' ? from : m[1];
      rows = null;
    } else if((m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line))) {
      if(rows) rows.push(style(`${num(null)} …`, { dim: true }));
      else files.push({ path, rows: (rows = []) });
      (a = +m[1]), (old = +(m[2] ?? 1)), (b = +m[3]), (now = +(m[4] ?? 1));
    }
  }

  return files.map(f => ({ path: f.path, diff: f.rows.join('\n') }));
}

/* the grey of an argument's name, and the 8 colours as they are mixed
   with it */
const ARG_GREY = [0x6b, 0x72, 0x80];
const BASIC = [[0, 0, 0], [255, 85, 85], [85, 255, 85], [255, 255, 85], [85, 85, 255], [255, 85, 255], [85, 255, 255], [255, 255, 255]];

/* painted argument text, paler and darker: every foreground colour, 8-colour
 * or 24-bit, becomes a 24-bit one halfway to ARG_GREY, never bold; unpainted
 * text is that grey
 */
function mute(text) {
  const sgr = c => `38;2;${c.map((v, i) => (v + ARG_GREY[i]) >> 1).join(';')}`;
  const grey = `38;2;${ARG_GREY.join(';')}`;
  const body = text.replace(/\x1b\[([\d;]*)m/g, (m, params) => {
    const p = params.split(';').map(Number);
    const out = [];

    for(let i = 0; i < p.length; i++) {
      const n = p[i];

      if(n === 38 && p[i + 1] === 2) {
        out.push(sgr(p.slice(i + 2, i + 5)));
        i += 4;
      } else if(n === 48) {
        const len = p[i + 1] === 2 ? 5 : 3;
        out.push(...p.slice(i, i + len));
        i += len - 1;
      } else if((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) out.push(sgr(BASIC[n % 10]));
      else if(n === 39) out.push(grey);
      else if(n === 0) out.push(0, grey);
      else if(n !== 1) out.push(n);
    }

    return out.length ? `\x1b[${out.join(';')}m` : '';
  });

  return `\x1b[${grey}m${body}\x1b[39m`;
}

/** what a tool call works on, for its one-line summary */
export function toolTarget(name, args = {}) {
  if(name === 'run_command') return `$ ${args.command ?? ''}`;
  if(name === 'grep') return `${args.pattern ?? ''}${args.path ? ` in ${args.path}` : ''}`;
  if(name === 'ask_user') return args.question ?? '';
  if(name === 'for_each') return `${(args.items ?? []).length} items: ${args.task ?? ''}`;
  return args.path ?? args.file ?? Object.values(args).filter(v => typeof v == 'string')[0] ?? '';
}

/** a shell command in the colours of the shell highlighter */
export function paintShell(cmd) {
  return String(cmd ?? '')
    .split('\n')
    .map(shPainter())
    .join('\n');
}

/** the string arguments with paths under the session directory made relative (display only) */
const relArgs = args => (args && typeof args == 'object' ? Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v == 'string' ? relPaths(v) : v])) : args);

/** ● tool target, the line shown when the model calls a tool */
export const toolLine = (name, args) => {
  args = relArgs(args);
  const target =
    name === 'run_command' ? `${style('$', { bold: true, fg: SHELL_OP })} ${mute(paintShell(args?.command))}` : name === 'ask_user' ? toolTarget(name, args) : paintText(toolTarget(name, args));
  return `${style('●', { fg: ACCENT })} ${style(name, { bold: true, fg: TOOL_COLORS[name] ?? ACCENT })} ${target}`;
};

/* rows one argument takes at most; a longer one (a whole file) ends in a count, the box has it all */
const ARG_ROWS = 20;

/* one row of text cut into rows of at most `width` columns, at a blank where there is one */
function wrapRow(row, width) {
  const out = [];
  let rest = row;

  while(stringWidth(rest) > width) {
    let end = 0,
      used = 0;
    for(const c of rest) {
      used += stringWidth(c);
      if(used > width && end) break;
      end += c.length;
    }

    const blank = rest.lastIndexOf(' ', end - 1);
    if(blank > width / 2) end = blank + 1;
    out.push(rest.slice(0, end));
    rest = rest.slice(end);
  }

  return [...out, rest];
}

/* `text` on the background of a quoted argument, set again after each reset
 * the text holds; `fill` blank columns follow on the same background
 */
function onArgBg(text, fill = 0) {
  if(piped) return text;

  const bg = `\x1b[48;2;${ARG_BG.slice(1).match(/../g).map(h => parseInt(h, 16)).join(';')}m`;
  return `${bg}${text.replace(/\x1b\[(?:0(?:;[\d;]*)?)?m/g, m => m + bg)}${' '.repeat(fill)}\x1b[49m`;
}

/* arguments that carry text of a file or a script */
const TEXT_ARGS = new Set(['content', 'old_string', 'new_string', 'text', 'anchor', 'command', 'script']);
const SH_PATH = /\.(sh|bash|zsh|ksh)$/i;
const C_PATH = /\.(c|h|cc|cpp|cxx|hh|hpp)$/i;
const SOURCE_PATH = /\.(c|h|cc|cpp|cxx|hh|hpp|js|mjs|cjs|jsx|ts|tsx|py|sh|bash|rs|go|java|rb|lua|pl|php|css|sql|toml|ya?ml|conf|mk|cmake)$|(^|\/)(CMakeLists\.txt|Makefile)$/i;

/* how to colour one line of the argument `key`, or undefined: its syntax is
 * not known
 *
 *   'diff --git ...', path 'x.patch'  diff lines
 *   'command', 'script', path 'a.sh'  shell
 *   '{"a":1}'                         JSON
 *   path 'a.c', or code by its lines  source
 */
function argSyntax(key, value, path = '') {
  if(piped || typeof value != 'string' || !TEXT_ARGS.has(key)) return;
  if(/\.(patch|diff)$/i.test(path) || /^(diff --git |@@ -\d|--- \S.*\n\+\+\+ )/.test(value)) return line => colorContent(line);
  if(key === 'command' || key === 'script' || SH_PATH.test(path)) return shPainter();
  if(/\.json$/i.test(path) || /^\s*[[{]\s*"/.test(value)) return colorJson;
  if(C_PATH.test(path)) return cPainter();
  if(SOURCE_PATH.test(path) || Object.keys(describeContent(value).code).length) return highlightCode;
}

/* the text arguments of an edit; the diff under the call shows them */
const EDIT_ARGS = { edit_file: ['old_string', 'new_string', 'edits'], insert_above: ['anchor', 'text'], replace_declaration: ['text'] };
const DIFF_ROWS = 30;

/* `text` in at most `width` columns, '…' where it was cut */
function cutRow(text, width) {
  if(stringWidth(text) <= width) return text;

  let out = '',
    used = 1;
  for(const c of text) {
    if((used += stringWidth(c)) > width) break;
    out += c;
  }

  return `${out}…`;
}

/* the diff rows under an edit's call, DIFF_ROWS at most */
function editRows(name, args, width, content) {
  if(!(args.edits?.length || typeof (name == 'edit_file' ? args.old_string : args.text) == 'string')) return [];

  const rows = numberedDiff(name, args, content, false, width).split('\n');
  return rows.length > DIFF_ROWS ? [...rows.slice(0, DIFF_ROWS), style(`… ${rows.length - DIFF_ROWS} more lines`, { fg: '#6b7280' })] : rows;
}

/* the compact view's lines of a tool call, no argument cut to the width;
 * an edit's text arguments are cut to one row and its diff follows
 *
 *   string  name   the tool
 *   object  args   its arguments
 *   number  width    columns
 *   string  content  an edit's file before the change, for line numbers
 *
 *   returns  '● grep path="."' while all fits, else the arguments that do not fit below, indented:
 *            '● grep path="."\n  pattern="(README|TODO)"'
 */
export function toolCallLine(name, args, width = 80, content) {
  const val = v => (typeof v == 'string' ? `"${v.replace(/\t/g, '  ').replace(/\n+$/, '').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '')}"` : JSON.stringify(v));
  const grey = text => style(text, { fg: '#6b7280' });
  const rel = relArgs(args) ?? {};
  const head = [],
    below = [];
  let used = 2 + stringWidth(name);

  /* a row of `k="..."`: the name stays grey; a quoted string is on a dark
     background, the text between its quotes in the colours of its syntax.
     `name` is the length of `k=` in this row, 0 on a continuation row;
     `columns` is how far the background reaches, 0 to end with the text */
  const paintRow = (row, ink, open, close, name, quoted, columns = 0) => {
    const end = row.length - close.length;
    const value = ink ? `${grey(open.slice(name))}${mute(ink(row.slice(open.length, end)))}${close ? grey(close) : ''}` : grey(row.slice(name));

    return `${name ? grey(row.slice(0, name)) : ''}${quoted ? onArgBg(value, Math.max(0, columns - stringWidth(row))) : value}`;
  };

  const cut = EDIT_ARGS[name] ?? [];

  for(const [k, v] of Object.entries(rel)) {
    if(cut.includes(k)) continue;

    const text = `${k}=${val(v)}`;
    const ink = argSyntax(k, v, rel.path);
    const quoted = typeof v == 'string';

    if(!text.includes('\n') && used + 1 + stringWidth(text) <= width) {
      head.push(paintRow(text, ink, `${k}="`, '"', k.length + 1, quoted));
      used += 1 + stringWidth(text);
    } else below.push({ k, text, ink, quoted });
  }

  const rows = below.flatMap(({ k, text, ink, quoted }) => {
    const lines = text.split('\n');
    /* an argument of several rows is one block, as wide as the card */
    const columns = lines.length > 1 || stringWidth(text) > width - 2 ? width - 2 : 0;
    const all = lines.flatMap((line, i) => {
      const parts = wrapRow(line, Math.max(8, width - 2));
      return parts.map((row, j) => {
        const first = i === 0 && j === 0;
        const close = ink && i === lines.length - 1 && j === parts.length - 1 && row.endsWith('"') ? '"' : '';

        return paintRow(row, ink, first ? row.slice(0, k.length + 2) : '', close, first ? k.length + 1 : 0, quoted, columns);
      });
    });
    return all.length > ARG_ROWS ? [...all.slice(0, ARG_ROWS), grey(`… ${all.length - ARG_ROWS} more lines`)] : all;
  });
  /* an edit's texts end the first line, which they share */
  const texts = Object.entries(rel).filter(([k]) => cut.includes(k));

  texts.forEach(([k, v], i) => {
    const room = Math.max(k.length + 8, Math.floor((width - used) / (texts.length - i)) - 1);
    let text;

    if(typeof v == 'string') {
      const [line, ...more] = val(v).slice(1, -1).split('\n');
      const inner = cutRow(more.length ? `${line}…` : line, room - k.length - 3);
      text = `${k}="${inner}"`;
    } else text = `${k}=[${v?.length ?? 0}]`;

    head.push(paintRow(text, undefined, `${k}="`, '"', k.length + 1, typeof v == 'string'));
    used += 1 + stringWidth(text);
  });

  if(cut.length) rows.push(...editRows(name, args, width - 2, content));

  const first = `${style('●', { fg: ACCENT })} ${style(name, { bold: true, fg: TOOL_COLORS[name] ?? ACCENT })}${head.length ? ` ${head.join(' ')}` : ''}`;

  return [first, ...rows.map(r => `  ${r}`)].join('\n');
}

/* a line of a pane or a log (doc/17_ARCHITECTURE.md, "Output highlighting"):
 * `label: grep {json} -> 12 chars`, or any text. The JSON stays one grey */
export function logLine(text) {
  if(piped) return String(text);

  const [, label = '', rest] = /^([a-z][\w-]*: )?([\s\S]*)$/.exec(String(text));
  const tool = name => style(name, { bold: true, fg: TOOL_COLORS[name] ?? ACCENT });
  const prose = t =>
    t
      .split(new RegExp(`\\b(${Object.keys(TOOL_COLORS).join('|')})\\b(?![\\w./-])`))
      .map((part, i) => (i % 2 ? tool(part) : highlight(part, { dim: true })))
      .join('');
  const call = /^([a-z_]+) (\{.*\})( -> .*)?$/.exec(rest);
  /* the call in the bracket ran long ago: dim, so it does not read as one running now */
  const old = /^(summarising old result \d+\/\d+ )(\(.*\))$/s.exec(rest);
  const body = old
    ? prose(old[1]) + style(old[2], { dim: true })
    : call && TOOL_COLORS[call[1]]
      ? `${tool(call[1])} ${style(call[2], { fg: '#6b7280' })}${prose(call[3] ?? '')}`
      : prose(rest);

  return (label ? style(label, { fg: ACCENT }) : '') + body;
}

/** ⎿ what came back: the first line if short, else its size; errors red */
export function toolResult(output) {
  const text = relPaths(output);
  const lines = text.split('\n');
  const error = /^error\b/.test(text);
  const shown = lines.length === 1 && text.length <= 100 ? text : `${lines.length} lines, ${text.length} chars`;

  return `  ${style('⎿', { dim: true })} ${error ? style(shown, { fg: ERROR }) : highlight(shown, { dim: true })}`;
}

/** text in a color, plain when piped */
export const paint = (text, fg, bold = false) => (piped ? String(text) : style(String(text), { fg, bold }));

/** a status word colored by what it says: ok green, trouble red, anything else amber */
export function statusWord(s) {
  const t = String(s);
  return paint(t, /^(ok|ready|active|healthy|enabled|up)$/i.test(t) ? ARROWS : /^(down|error|failed|disabled|exhausted|invalid|dead|unavailable)/i.test(t) ? ERROR : STOPS[2]);
}

/** a fraction (0..1) as a meter and percent: `███··· 40%`; no meter when piped or width 0 */
export function pctCell(f, width = 6) {
  const pct = `${Math.round(100 * f)}%`.padStart(4);
  return `${piped || !width ? '' : `${meter(f, width)} `}${pct}`;
}

/** a quota as a meter, the percent and used/limit: `███··· 40%  4/10` (no meter when piped); no limit: just `used` */
export function quotaCell(used, limit, width = 6) {
  /* width 0: no meter */
  if(!(limit > 0)) return fmtNum(used);

  const f = used / limit;
  const pct = `${Math.round(100 * f)}%`.padStart(4);

  return `${piped || !width ? '' : `${meter(f, width)} `}${pct} ${fmtNum(used)}/${fmtNum(limit)}`;
}

/** the mode as a colored badge, code is an SGR color (MODE_COLOR) */
export const modeBadge = (mode, code) => `\x1b[1;7;${code}m ${mode} \x1b[0m`;

/* 0..50 green, then yellow, orange, red at 100 */
export const quotaColor = pct => (pct <= 50 ? 34 : pct < 75 ? 33 : pct < 100 ? '38;5;208' : 31);

/** "(45% rpd)" coloured by how full it is, '' when unknown; `brief` leaves the window name out: "(45%)" */
export function quotaMark(q, brief = false) {
  if(!q) return '';

  return `\x1b[${quotaColor(q.pct)}m(${Math.min(q.pct, 100)}%${brief ? '' : ` ${q.what}`})\x1b[0m`;
}

/**
 * two meters in one line of cells: the upper half of each cell is `a`, the lower half `b` (a half block, the upper
 * half in the foreground colour, the lower one in the background colour), each in its own colour; unfilled is dark.
 *
 *   dualMeter(0.27, 0.05, 8, [167, 139, 250], [251, 146, 60])   // the top row 2 of 8 cells, the bottom row 0 of 8
 *
 *   number  a, b    fractions 0..1 (the top and the bottom row)
 *   number  width   cells
 *   array   ca, cb  [r, g, b] of the top and the bottom row
 */
export function dualMeter(a, b, width, ca, cb) {
  const dark = [58, 62, 74];
  const dim = [28, 30, 38];
  let out = '';

  for(let i = 0; i < width; i++) {
    const at = (i + 0.5) / width;
    const top = at <= a ? ca : dark;
    const bot = at <= b ? cb : dim;

    out += `\x1b[38;2;${top.join(';')};48;2;${bot.join(';')}m\u2580`;
  }

  return `${out}\x1b[0m`;
}
