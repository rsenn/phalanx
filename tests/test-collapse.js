/* test-collapse.js: what a message holds is guessed, a folded panel is one line and opens again */
import { open } from 'std';
import { Tui } from '../lib/tui/tui.js';
import { collapsed, collapsedLine, toggleCollapsed } from '../lib/tui/collapse.js';
import { describeContent, contentSummary } from '../lib/content-kind.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-collapse: ${what}`);
};
const plain = s => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

const md = describeContent('# Plan\n\n- **one**\n\n```js\nconst a = 1;\n```\n```bash\nls\npwd\n```');
check('markdown with fences', md.markdown && md.code.js === 1 && md.code.shell === 2);

const review = describeContent('WORKER THINKS: look.\n\nCALL read_file {"path":"src/parse/tok.c"}\n  -> (lines 1-4 of 4)\n\n#include "../parse.h"\n#include "../tree.h"\nstatic stralloc comment;');
check('tool call, file, C', review.toolCalls === 1 && review.files[0] === 'src/parse/tok.c' && review.code.c >= 3 && review.reasoning === 1);

check('json', describeContent('{"a": [1, 2]}').json);
check('diff', describeContent('diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b').code.diff === 4);

const prose = describeContent('We should look at the file first.\nThen decide what to do with it.');
check('prose is nothing special', !prose.markdown && !Object.keys(prose.code).length && /· text$/.test(contentSummary('just words')));

const line = plain(collapsedLine('◌ reasoning', 'a\nb', 200, { n: 7 }));
check('the line', line === '▸ ◌ reasoning · 3B · 2 lines · ~1 tok · text · /view 7');
check('the line is clipped', plain(collapsedLine('t'.repeat(100), 'a', 40)).length <= 39);

const out = open('/tmp/phalanx-test-collapse.out', 'w');
const tui = new Tui({ status: () => 'status', out, mouse: false });
tui.start();

const render = () => (collapsed.reasoning ? collapsedLine('think', 'x\ny\nz', tui.width) : '╭ think\n│ x\n│ y\n│ z\n╰');
tui.onPanelWidth(tui.openPanel(render()), render);
tui.write('after\n');
const lines = () => tui.transcript.map(plain);

toggleCollapsed('reasoning', tui);
check('folded to one line', lines()[0].startsWith('▸ think ·') && lines()[1] === 'after');
toggleCollapsed('reasoning', tui);
check('open again', lines().join('|').startsWith('╭ think|│ x|│ y|│ z|╰|after'));

tui.close();
console.log('test-collapse: ok');
