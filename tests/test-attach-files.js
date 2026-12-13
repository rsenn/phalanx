/* test-attach-files.js: the files a prompt names are attached whole */
import * as std from 'std';
import { namedFiles } from '../lib/agent/attach-files.js';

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
check('nothing named, nothing added', namedFiles('just words, version 1.5', dir).block === '');

sh(`rm -rf '${dir}'`);
console.log('test-attach-files: ok');
