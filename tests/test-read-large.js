/* test-read-large.js: a whole read of a file over the limit says "too large", a slice still reads; plainModel drops "ollama/" */
import { executeTool } from '../lib/agent/tool-requests.js';
import { plainModel } from '../lib/agent/delegates.js';
import { open } from 'std';
import { getcwd, mkdir } from 'quickjs:os';
import { rmSync } from 'fs';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-read-large: ${what}`);
};

const dir = `${getcwd()[0]}/tests/.tmp-read-large`;
mkdir(dir, 0o755);
const f = open(`${dir}/big.txt`, 'w');
for(let i = 0; i < 3000; i++) f.puts(`line ${i} ${'x'.repeat(30)}\n`);
f.close();

let out = await executeTool('read_file', { path: `${dir}/big.txt` }, getcwd()[0]);
check('too large', /^Error: File .*big\.txt is too large \(\d+\.\d MB\)\. The read_file limit is 64KB\. You MUST use run_command/.test(out));
check('not "not found"', !/not found/.test(out));

out = await executeTool('read_file', { path: `${dir}/big.txt`, start: 1, end: 3 }, getcwd()[0]);
check('a slice reads', out.includes('line 2 '));

rmSync(dir, { recursive: true, force: true });

check('plainModel', plainModel('ollama/qwen3:4b-instruct') === 'qwen3:4b-instruct' && plainModel('qwen3:4b') === 'qwen3:4b');
console.log('test-read-large: ok');
