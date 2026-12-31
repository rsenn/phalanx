/* test-rawcolor-reasoning.js: colorReasoning (lib/tui/rawcolor.js) only adds colour, in the palette's colours */
import { colorReasoning } from '../lib/tui/rawcolor.js';
import { MarkdownStream } from '../lib/tui/markdown.js';
import { PROSE, INLINE_CODE, CODE_STRING, HEADER, CODE_FENCE } from '../lib/palette.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-rawcolor-reasoning: ${what}`);
};
const rgb = hex => `\x1b[38;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}m`;
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');

const basic = colorReasoning('Hello world');
check('prose colour and a reset', basic.startsWith(rgb(PROSE)) && basic.endsWith('\x1b[0m'));

check('inline code in its colour, prose restored after', colorReasoning('Hello `code` world').includes(`${rgb(INLINE_CODE)}\`code\`${rgb(PROSE)} world`));
check('quoted string in the code colour', colorReasoning('He said "hello"').includes(`${rgb(INLINE_CODE)}"hello"`));
check('bold', colorReasoning('Hello **bold** world').includes('\x1b[1m**bold**'));
check('numbers', colorReasoning('The value is 42 and 3.14').includes(`${rgb(CODE_STRING)}42`) && colorReasoning('x 3.14').includes(`${rgb(CODE_STRING)}3.14`));
check('heading marker in the header colour', colorReasoning('# Title\n## Sub').includes(`${rgb(HEADER)}#`));
check('a fence line in the fence colour', colorReasoning('```\nx = 1\n```').split('\n')[0].includes(rgb(CODE_FENCE)));

/* every line ends with a reset, so the frame around the panel does not inherit a colour */
for(const [i, line] of colorReasoning('line1\nline2\nline3').split('\n').entries()) check(`line ${i} ends with a reset`, line.endsWith('\x1b[0m'));

/* the one rule: with the escapes removed the text is exactly what came in (markers and spacing included) */
for(const t of ['Hello `test` 42 world', '- item 1\n* item 2\n1. item 3', '  - indented', '# Title\n## Subtitle', 'He said "hello"', '```js\nlet a = "x";\n```\nafter', 'a **b** `c` 3.5 "d"', '', 'plain'])
  check(`text kept: ${JSON.stringify(t)}`, strip(colorReasoning(t)) === t);

/* a C fence: the colours of qjs-modules highlight.js, the block's background kept */
const block = ['```c', '#include <x.h>', 'if(n >= sizeof(*p)) return "no"; /* why', 'more */ n = 0x1F; // end', '```', '"after"'];
const c = colorReasoning(block.join('\n')).split('\n');
const span = (color, s) => `\x1b[1;${color}m${s}\x1b[22;39m`;
check('C: text kept', strip(c.join('\n')) === block.join('\n'));
check('C: preprocessor line green', c[1].includes(span(32, '#include <x.h>')));
check('C: keyword, identifier, punct', c[2].includes(span(31, 'if')) && c[2].includes(span(31, 'sizeof')) && c[2].includes(span(33, 'p')) && c[2].includes(span(36, '>=')));
check('C: string', c[2].includes(span(36, '"no"')));
check('C: block comment over two lines', c[2].includes(span(32, '/* why')) && c[3].includes(span(32, 'more */')));
check('C: code after the comment', c[3].includes(span(34, '0x1F')) && c[3].includes(span(32, '// end')));
check('C: no full reset inside a code line', c[2].indexOf('\x1b[0m') > c[2].indexOf('why'));
check('C: prose after the fence', c[5].includes(rgb(INLINE_CODE)));
check('other languages stay flat', !colorReasoning('```js\nif(x) y;\n```').includes('\x1b[1;31m'));
const reply = new MarkdownStream(80);
check('a C fence in a reply', reply.push('```c\nreturn 0;\n```\n').includes(span(31, 'return')));

console.log('test-rawcolor-reasoning: ok');
