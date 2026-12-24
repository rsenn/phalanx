/* test-markdown.js: the plain text of a reply has the reply color, never bold or the terminal's foreground */
import { MarkdownStream, formatOutput, isMarkdown, renderReply } from '../lib/tui/markdown.js';
import { REPLY, RAW_KEY, loadTheme } from '../lib/palette.js';
import { stripAnsi } from 'terminal';
import { loadFile } from 'std';

/* the tests colour-check against the default palette: ignore the user's theme.json */
loadTheme({});

const check = (what, ok) => {
  if(!ok) throw new Error(`test-markdown: ${what}`);
};

const sgr = hex => `\x1b[38;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}m`;
const base = sgr(REPLY);
const md = new MarkdownStream();
const out = md.push('Plain text with `code` and **bold** words.\n- item with `x`\n1. first\n\n') + md.end();
const lines = out.split('\n');

check('the text is the same without the escapes', stripAnsi(out) === 'Plain text with code and bold words.\n• item with x\n1. first\n\n');
check('a paragraph starts in the reply color', lines[0].startsWith(base));
check('the color starts again after inline code and bold (every reset)', (lines[0].match(/\x1b\[0m\x1b\[38;2;192;192;192m/g) ?? []).length === 2);
check('a paragraph is never bold on its own', !lines[0].startsWith('\x1b[1m') && !/^\x1b\[1;/.test(lines[0]));
check('list text is in the reply color', lines[1].includes(`${base}item`) && lines[2].includes(`${base}first`));
check('an empty line stays empty', lines[3] === '');
check('a heading keeps its own style', new MarkdownStream().line('# Title').startsWith(`\x1b[1m${sgr(RAW_KEY)}Title`));
check('code in a frame is not recolored', !new MarkdownStream().line('```js').includes(base));


/* tables, detection */
const t = stripAnsi(formatOutput('| name | n |\n|---|--:|\n| `a` | 1 |\n| bee | 20 |\n\nafter', 80));
check('a table is drawn in box lines', t === '┌──────┬────┐\n│ name │  n │\n├──────┼────┤\n│ a    │  1 │\n│ bee  │ 20 │\n└──────┴────┘\n\nafter');
const narrow = stripAnsi(formatOutput('| k | text |\n|---|---|\n| x | one two three four five six |\n', 20));
check('a wide table wraps to the width', narrow.split('\n').every(l => l.length <= 20) && narrow.includes('six'));
const streamed = new MarkdownStream(80);
check('rows wait for the end of the table', streamed.push('| a |\n|---|\n| 1 |\n') === '' && stripAnsi(streamed.end()).includes('┌───┐'));
check('a heading with code is markdown', isMarkdown('## ./README.md\nphalanx: `repl.js`, `lib/`'));
for(const plain of ['# build\n# install\nmake', 'a | b', 'ls *.js', 'diff --git a b\n- `x`\n## y\n- z', 'error: no `x`']) check(`plain: ${plain}`, formatOutput(plain, 80) === plain);
check('colored lines are left alone', formatOutput('## T `a` `b`\n\x1b[2m**x**\x1b[0m', 80).endsWith('\x1b[2m**x**\x1b[0m'));

check('a reply that ends in a table keeps it', stripAnsi(renderReply('text\n| a |\n|---|\n| 1 |', 80)).includes('│ 1 │'));
for(const file of ['lib/tui/markdown.js', 'lib/look.js', 'lib/agent/tool-loop.js', 'CMakeLists.txt', 'smoke.sh']) check(`source is not markdown: ${file}`, !isMarkdown(loadFile(file)));
check('README.md is markdown', isMarkdown(loadFile('README.md')));
check('one odd line decides nothing', isMarkdown('## T\n/* opens a shell.\n- `a`\nb\nc\nd\ne'));
check('a colored diff is left alone', !isMarkdown('\x1b[1mdiff --git a/x.md b/x.md\x1b[0m\n # T\n - `a` `b`'));
check('an unclosed fence frames nothing', !stripAnsi(formatOutput('## T `a` `b`\n```\n- x', 80)).includes('╭'));

console.log('test-markdown: ok');
