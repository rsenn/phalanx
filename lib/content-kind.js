/**
 * content-kind: guesses what a message is made of, from its text alone.
 *
 * ```js
 * contentSummary('# Plan\n\n```js\nconst a = 1;\n```');
 * // '32B · 5 lines · ~9 tok · markdown, js 1 line'
 * ```
 */
import { stripAnsi } from 'terminal';

const ALIAS = { sh: 'shell', bash: 'shell', zsh: 'shell', console: 'shell', javascript: 'js', mjs: 'js', typescript: 'ts', py: 'python', h: 'c', 'c++': 'cpp', patch: 'diff' };

/* per language: what a line of it looks like; the first match wins */
const LINE = [
  ['c', /^\s*#\s*(include|define|ifn?def|endif|if\s|else\b)|^\s*(static|unsigned|void|int|char|struct|typedef|extern)\b.*[;({,]\s*$|\b\w+->\w+|^\s*case\s+[^:]+:\s*$/],
  ['js', /^\s*(export|import)\b.*\bfrom\b|^\s*(const|let)\s+[\w{[]|^\s*(export\s+)?(async\s+)?function\b|=>\s*[{(]?\s*$|===|^\s*(export\s+)?class\s+\w+/],
  ['python', /^\s*(def\s+\w+\s*\(.*:\s*$|class\s+\w+.*:\s*$|elif\b.*:\s*$|from\s+[\w.]+\s+import\b|import\s+[\w.]+\s*$)/],
  ['shell', /^\s*(\$\s+\S|#!\/.*sh\b|(sudo|cd|git|make|cmake|ls|grep|curl|apt|npm|export)\s+\S)|\s&&\s\S.*(\s\||\s&&)|^\s*(then|fi|done|esac)\s*$/],
];

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const bytesOf = s => {
  let n = 0;
  for(let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    n += c < 0x80 ? 1 : c < 0x800 || (c >= 0xd800 && c < 0xe000) ? 2 : 3;
  }
  return n;
};

const size = n => (n < 1024 ? `${n}B` : n < 1048576 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`);

/* size only; cheap enough for a text that is still streaming */
export function contentSize(text) {
  const s = stripAnsi(String(text)).replace(/\n+$/, ''),
    bytes = bytesOf(s),
    tokens = Math.ceil(s.length / 3.5);

  return `${size(bytes)} · ${plural(s ? s.split('\n').length : 0, 'line')} · ~${tokens < 1000 ? tokens : `${(tokens / 1000).toFixed(1)}k`} tok`;
}

/* what `text` holds.
 *
 *   string  text  a message, colours allowed
 *
 *   returns  { markdown, json: boolean, code: {lang: lines}, files: [path],
 *              toolCalls, reasoning: number }
 */
export function describeContent(text) {
  const s = stripAnsi(String(text));
  const out = { markdown: false, json: false, code: {}, files: [], toolCalls: 0, reasoning: 0 };
  const add = (lang, n) => n && (out.code[lang] = (out.code[lang] ?? 0) + n);
  const file = path => path && !out.files.includes(path) && out.files.push(path);

  if(/^\s*[[{]/.test(s)) {
    try {
      JSON.parse(s);
      out.json = true;
      return out;
    } catch(e) {}
  }

  let fence = null,
    block = [],
    marks = 0;

  /* a run of unfenced lines up to a blank one: a language when enough of them look like it */
  const flush = () => {
    const hits = {};

    for(const l of block) {
      const found = LINE.find(([, re]) => re.test(l));
      if(found) hits[found[0]] = (hits[found[0]] ?? 0) + 1;
    }

    const [lang, n] = Object.entries(hits).sort((a, b) => b[1] - a[1])[0] ?? [];
    if(n >= 2 && n * 4 >= block.length) add(lang, block.length);
    block = [];
  };

  let diff = 0;

  for(const line of s.split('\n')) {
    let m;

    if(fence) {
      if(line.trim().startsWith(fence.mark)) {
        add(fence.lang, fence.lines);
        fence = null;
      } else fence.lines++;
      continue;
    }

    if((m = /^\s*(```+|~~~+)\s*([\w+-]*)/.exec(line))) {
      flush();
      const lang = m[2].toLowerCase();
      fence = { mark: m[1], lang: ALIAS[lang] ?? (lang || 'code'), lines: 0 };
      marks += 2;
      continue;
    }

    if(diff || /^(diff --git |@@ -\d)/.test(line)) {
      if(/^([-+ @]|diff |index )/.test(line)) {
        diff++;
        continue;
      }
      add('diff', diff), (diff = 0);
    }

    if((m = /^\s*CALL \w+\s*(\{.*)?/.exec(line))) {
      out.toolCalls++;
      file(/"path"\s*:\s*"([^"]+)"/.exec(m[1] ?? '')?.[1]);
    }
    if(/^\s*(WORKER THINKS|THINKING):/.test(line)) out.reasoning++;
    if((m = /^\s*(?:\(lines \d+-\d+ of \d+ of (\S+?)[):]|<file (?:path|name)="([^"]+)"|FILES?:\s*(\S+))/.exec(line))) file(m[1] ?? m[2] ?? m[3]);

    if(/^#{1,6} \S/.test(line) && !LINE[0][1].test(line)) marks += 2;
    else if(/^\s*([-*] |\d+\. )\S|\*\*[^*\s][^*]*\*\*|\[[^\]]+\]\([^)]+\)|(^|\s)`[^`]+`/.test(line)) marks++;

    if(line.trim()) block.push(line);
    else flush();
  }

  if(fence) add(fence.lang, fence.lines);
  if(diff) add('diff', diff);
  flush();
  out.markdown = marks >= 2;

  return out;
}

/* one line: size, then what the text holds */
export function contentSummary(text) {
  const d = describeContent(text);
  const parts = [
    ...(d.json ? ['json'] : []),
    ...(d.markdown ? ['markdown'] : []),
    ...Object.entries(d.code).map(([lang, n]) => `${lang} ${plural(n, 'line')}`),
    ...(d.toolCalls ? [plural(d.toolCalls, 'tool call')] : []),
    ...(d.files.length ? [d.files.length > 2 ? plural(d.files.length, 'file') : `file ${d.files.map(f => f.split('/').pop()).join(', ')}`] : []),
    ...(d.reasoning ? ['quoted reasoning'] : []),
  ];

  return `${contentSize(text)} · ${parts.join(', ') || 'text'}`;
}
