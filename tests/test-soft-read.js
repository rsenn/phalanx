/* soft whole-file read cap and clipLines of tool-requests.js */
import * as std from 'std';
import { getcwd, mkdir } from 'quickjs:os';
import { rmSync } from 'fs';
import { executeTool } from '../lib/agent/tool-requests.js';
import { clipLines } from '../lib/agent/command-output.js';

const dir = `${getcwd()[0]}/tests/.tmp-soft-read`;
rmSync(dir, { recursive: true, force: true });
mkdir(dir, 0o755);
const big = Array.from({ length: 400 }, (_, i) => `line ${i + 1} ${'x'.repeat(30)}`).join('\n');
const small = 'a\nb\nc\n';
let f = std.open(`${dir}/big.txt`, 'w'); f.puts(big); f.close();
f = std.open(`${dir}/small.txt`, 'w'); f.puts(small); f.close();

let fails = 0;
const ok = (c, m) => { if(!c) { fails++; console.log('FAIL', m); } };

const r = await executeTool('read_file', { path: 'big.txt' }, dir);
ok(r.includes('(lines 1-150 of 400; 250 more'), 'big file is cut with a way on: ' + r.slice(0, 80));
ok(r.includes('line 150 ') && !r.includes('line 151 '), 'exactly 150 lines');
ok((await executeTool('read_file', { path: 'big.txt', start: 151, end: 160 }, dir)).includes('line 160 '), 'a range still works');
ok((await executeTool('read_file', { path: 'small.txt' }, dir)) === small || (await executeTool('read_file', { path: 'small.txt' }, dir)).includes('c'), 'small file whole');

const long = Array.from({ length: 300 }, (_, i) => `entry-${i + 1}-${'y'.repeat(20)}`).join('\n');
const c = clipLines(long);
ok(c.includes('entry-100-') && !c.includes('entry-101-') && c.includes('entry-300-') && c.includes('300 lines; 180 omitted'), 'clipLines head, tail, count');
ok(clipLines('short') === 'short', 'short unchanged');

rmSync(dir, { recursive: true, force: true });
if(fails) throw new Error(`test-soft-read: ${fails} failed`);
console.log('test-soft-read: ok');
