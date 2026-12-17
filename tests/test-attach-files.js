/* test-attach-files.js: the files a prompt names are attached whole */
import * as std from 'std';
import { namedFiles, namedSlices } from '../lib/agent/attach-files.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-attach-files: ${what}`);
};
const dir = `${std.getenv('TMPDIR') || '/tmp'}/phalanx-attach-${Date.now()}`;
const sh = cmd => { const p = std.popen(cmd, 'r'); p.readAsString(); p.close(); };
sh(`mkdir -p '${dir}/lib'`);
const write = (name, text) => { const f = std.open(`${dir}/${name}`, 'w'); f.puts(text); f.close(); };
write('lib/a.js', 'export const a = 1;\n');
write('b.md', 'hello\n');
write('big.txt', 'x'.repeat(60 * 1024));

const r = namedFiles('fix lib/a.js, see b.md and big.txt, not ../etc/passwd or nope.js or v1.5', dir);
check('two files attached', r.files.map(f => f.path).join() === 'lib/a.js,b.md');
check('the big one is skipped', r.skipped.join() === 'big.txt');
check('the text is in the block', r.block.includes('=== lib/a.js ===\nexport const a = 1;'));
const wide = namedFiles('big.txt and b.md', dir, { fileBytes: 100 * 1024 });
check('caps: a bigger file allowance attaches the big one', wide.files.map(f => f.path).join() === 'big.txt,b.md');
check('caps: a file count of 1', namedFiles('lib/a.js and b.md', dir, { files: 1 }).skipped.join() === 'b.md');
check('nothing named, nothing added', namedFiles('just words, version 1.5', dir).block === '');

write('c.c', Array.from({ length: 100 }, (_, i) => `line${i + 1}`).join('\n') + '\n');
const sl = namedSlices('edit c.c:20-22 and c.c lines 50-51, also lib/a.js:1, nope.c:3', dir);
check('three slices', sl.slices.map(s => `${s.path}:${s.start}-${s.end}`).join() === 'c.c:20-22,c.c:50-51,lib/a.js:1-1');
check('lines are numbered', sl.block.includes('=== c.c lines 20-22 ===\n20: line20\n21: line21\n22: line22'));
const one = namedSlices('see c.c:40', dir);
check('a single line gets context', one.slices[0].start === 30 && one.slices[0].end === 70);
check('nothing named, nothing added', namedSlices('words only', dir).block === '');

sh(`rm -rf '${dir}'`);
console.log('test-attach-files: ok');
