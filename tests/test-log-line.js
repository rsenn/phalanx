/* test-log-line.js: pane lines: tool names, one grey for JSON, numbers but no digits inside words, models.
 * needs a terminal: script -qec "qjsm tests/test-log-line.js" /dev/null */
import { logLine, highlight } from '../lib/look.js';
import { MODEL, NUMBERS, TOOL_COLORS, loadTheme } from '../lib/palette.js';
import { stripAnsi } from 'terminal';
import { piped } from '../lib/ansi.js';
import { exit } from 'std';

loadTheme({});

if(piped) {
  console.log('test-log-line: skipped, needs a terminal');
  exit(0);
}

const check = (what, ok) => {
  if(!ok) throw new Error(`test-log-line: ${what}`);
};

const rgb = hex => `38;2;${[1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16)).join(';')}`;
/* the text of every run painted in `hex` */
const painted = (s, hex) => [...s.matchAll(/\x1b\[([\d;]*)m([^\x1b]*)/g)].filter(m => m[1].includes(rgb(hex))).map(m => m[2]);

const call = logLine('explore: read_file {"path":"README.md","end":200} -> 4000 chars');
check('the text stays', stripAnsi(call) === 'explore: read_file {"path":"README.md","end":200} → 4000 chars');
check('tool name in its colour', painted(call, TOOL_COLORS.read_file).join() === 'read_file');
check('the JSON is one run', painted(call, '#6b7280').join() === '{"path":"README.md","end":200}');
const status = logLine('explore: qwen3:4b-instruct can call tools; offered: list_directory, grep, none in round 6');
check('model colour', painted(status, MODEL).join() === 'qwen3:4b-instruct');
check('tools in prose', painted(status, TOOL_COLORS.grep).join() === 'grep' && painted(status, TOOL_COLORS.list_directory).length === 1);
check('only whole numbers', painted(status, NUMBERS).join() === '6');
check('no digits inside words', painted(highlight('v1.2 x86_64 utf-8 i3 wasm3 1.5 7'), NUMBERS).join() === '1.5,7');
check('a model with a provider', painted(highlight('via agnes/agnes-2.5-flash, ok'), MODEL).join() === 'agnes/agnes-2.5-flash');
const old = logLine('handoff: summarising old result 277/304 (edit_file tests/fixed.sh, 743 chars)');
check('an old call is not painted as a call', painted(old, TOOL_COLORS.edit_file).length === 0 && stripAnsi(old).includes('(edit_file tests/fixed.sh, 743 chars)'));
console.log('test-log-line: ok');
