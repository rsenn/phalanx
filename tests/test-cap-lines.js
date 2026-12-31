/* test-cap-lines.js: a sub-agent's tool results are cut to the first N lines of the tools that have a cap */
import { capLines } from '../lib/agent/command-output.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-cap-lines: ${what}`);
};
const caps = { list_directory: 100, run_command: 50 };
const lines = n => Array.from({ length: n }, (_, i) => `l${i + 1}`).join('\n');

check('short results are unchanged', capLines('list_directory', lines(100), caps) === lines(100) && capLines('run_command', lines(50), caps) === lines(50));

let out = capLines('list_directory', lines(1042), caps);
check('list_directory is cut at 100 lines with the hint', out.split('\n').length === 101 && out.startsWith('l1\n') && out.includes('l100\n') && !out.includes('l101') && out.endsWith('(output truncated to save context. Please narrow your search.)'));

out = capLines('run_command', lines(51), caps);
check('run_command is cut at 50 lines', out.split('\n').length === 51 && !out.includes('l51'));

check('a tool without a cap, no caps at all, or no output: unchanged', capLines('read_file', lines(500), caps) === lines(500) && capLines('grep', lines(500), undefined) === lines(500) && capLines('grep', undefined, caps) === undefined);

console.log('test-cap-lines: ok');
