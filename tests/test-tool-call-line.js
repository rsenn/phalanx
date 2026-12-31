import { toolCallLine } from '../lib/look.js';
import { extractBlocks } from '../lib/tui/copy-visible.js';
import { stripAnsi, stringWidth } from 'terminal';

const eq = (got, want) => {
  if(got !== want) throw new Error(`got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};
const call = (name, args, width) => stripAnsi(toolCallLine(name, args, width));

eq(call('read_file', { path: 'a/b.js', offset: 3 }, 80), '● read_file path="a/b.js" offset=3');

/* the long argument goes below, the short one after it stays on the first line */
eq(call('grep', { pattern: 'a|b|c|d|e|f|g|h', path: '.' }, 30), '● grep path="."\n  pattern="a|b|c|d|e|f|g|h"');
eq(call('edit_file', { old_string: 'Blah\nmore', new_string: 'Lala' }, 80), '● edit_file new_string="Lala"\n  old_string="Blah\n  more"');

const command = `${'word '.repeat(40)}end`;
const long = call('run_command', { command }, 60).split('\n');
if(long.some(l => stringWidth(l) > 60)) throw new Error('too wide');
eq(long.slice(1).map(l => l.slice(2)).join(''), `command="${command}"`);

const huge = call('write_file', { content: 'x\n'.repeat(100) + 'x' }, 60).split('\n');
eq(huge.at(-1), '  … 81 more lines');

/* copy keeps the rows below the call */
const hist = ['● grep path="."', '  pattern="x"', '  ⎿ 3 lines'];
eq(extractBlocks(hist, [0, 0, 0], [false, false, false], [1, 1, 2], 0, 2)[0].text, '● grep path="."\n  pattern="x"');

console.log('6 tests succeeded.');
