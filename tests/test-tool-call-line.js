import { toolCallLine } from '../lib/look.js';
import { piped } from '../lib/ansi.js';
import { extractBlocks } from '../lib/tui/copy-visible.js';
import { stripAnsi, stringWidth } from 'terminal';

const eq = (got, want) => {
  if(got !== want) throw new Error(`got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};
const call = (name, args, width) => stripAnsi(toolCallLine(name, args, width));

eq(call('read_file', { path: 'a/b.js', offset: 3 }, 80), '● read_file path="a/b.js" offset=3');

/* the long argument goes below, the short one after it stays on the first line */
eq(call('grep', { pattern: 'a|b|c|d|e|f|g|h', path: '.' }, 30), '● grep path="."\n  pattern="a|b|c|d|e|f|g|h"');
/* an edit: its texts end the line, cut to one row, and the diff follows */
const edit = { path: 'a.c', old_string: 'int a;\nint b;\nint c;', new_string: 'int a;\nint B;\nint c;' };
eq(call('edit_file', edit, 80), '● edit_file path="a.c" old_string="int a;…" new_string="int a;…"\n         int a;\n       - int b;\n       + int B;\n         int c;');

/* with the file before the change, the diff has its line numbers */
eq(stripAnsi(toolCallLine('edit_file', edit, 80, `x\n${edit.old_string}`)).split('\n')[2], '     3 - int b;');

const wide = { path: 'a.c', old_string: 'a'.repeat(100), new_string: 'b'.repeat(100) };
if(call('edit_file', wide, 60).split('\n').some(l => stringWidth(l) > 60)) throw new Error('edit too wide');

const command = `${'word '.repeat(40)}end`;
const long = call('run_command', { command }, 60).split('\n');
if(long.some(l => stringWidth(l) > 60)) throw new Error('too wide');
eq(long.slice(1).map(l => l.slice(2)).join('').replace(/ +/g, ' ').trimEnd(), `command="${command}"`);

const huge = call('write_file', { content: 'x\n'.repeat(100) + 'x' }, 60).split('\n');
eq(huge.at(-1), '  … 81 more lines');

/* copy keeps the rows below the call */
const hist = ['● grep path="."', '  pattern="x"', '  ⎿ 3 lines'];
eq(extractBlocks(hist, [0, 0, 0], [false, false, false], [1, 1, 2], 0, 2)[0].text, '● grep path="."\n  pattern="x"');

/* text of a known syntax is coloured, the visible text stays */
const colours = s => new Set(s.match(/\x1b\[[\d;]*m/g)).size;
const patch = { path: 'fix.patch', content: 'diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b' };
const painted = toolCallLine('write_file', patch, 80);
eq(stripAnsi(painted).replace(/ +$/gm, ''), '● write_file path="fix.patch"\n  content="diff --git a/x b/x\n  @@ -1 +1 @@\n  -a\n  +b"');
const rows = painted.split('\n');
/* piped output has no colours to check */
if(!piped && (rows[3] === rows[4].replace('+b', '-a') || colours(painted) < 5)) throw new Error('diff not coloured');

const code = toolCallLine('write_file', { path: 'a.c', content: 'static int x = 1; // one' }, 80);
eq(stripAnsi(code), '● write_file path="a.c" content="static int x = 1; // one"');
if(!piped && colours(code) < 5) throw new Error('code not coloured');

const prose = toolCallLine('write_file', { path: 'a.txt', content: 'just some words here' }, 80);
if(colours(prose) !== colours(toolCallLine('read_file', { path: 'a.txt' }, 80))) throw new Error('prose coloured');

/* a quoted string is on a dark background, its name and other values not */
if(!piped) {
  const BG = '\x1b[48;2;28;28;28m';
  const bare = s => s.replace(/\x1b\[48;2;28;28;28m.*?\x1b\[49m/g, '');
  const out = toolCallLine('run_command', { command: 'git commit -m "x" && ls', timeout: 5 }, 80);

  if(!out.includes(BG)) throw new Error('no background');
  eq(stripAnsi(bare(out)), '● run_command command= timeout=5');
  if(toolCallLine('run_command', { command }, 60).split('\n').slice(1).some(l => !l.includes(BG))) throw new Error('wrapped row without background');
}

/* the background of an argument of several rows reaches the right edge */
if(!piped) {
  const block = toolCallLine('write_file', { path: 'a.c', content: 'int a;\n\nint b;' }, 40).split('\n').slice(1);

  eq(block.map(l => stripAnsi(l).length).join(), '40,40,40');
  eq(toolCallLine('read_file', { path: 'a.c' }, 40).split('\n')[0].includes('  \x1b[49m'), false);
}

console.log('14 tests succeeded.');
