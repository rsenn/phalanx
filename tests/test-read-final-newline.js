/* test-read-final-newline.js: a file that ends with a newline has N lines, not N+1, in the read_file header */
import * as std from 'std';
import { executeTool } from '../lib/agent/tool-requests.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-read-final-newline: ${what}`);
};

const dir = `${std.getenv('TMPDIR') || '/tmp'}/phalanx-final-nl-${Date.now()}`;
const sh = cmd => { const p = std.popen(cmd, 'r'); p.readAsString(); p.close(); };
sh(`mkdir -p '${dir}'`);
const write = (name, text) => { const f = std.open(`${dir}/${name}`, 'w'); f.puts(text); f.close(); };
const read = args => executeTool('read_file', args, dir, async () => true, async () => '', null, async () => true, { scope: [{ role: 'user', content: 'go' }] });

write('nl.txt', 'a\nb\n');
write('nonl.txt', 'a\nb');
write('empty.txt', '');

check('range read of a\\nb\\n says of 2', (await read({ path: 'nl.txt', start: 1, end: 2 })).includes('(lines 1-2 of 2)'));
check('range read without the final newline says of 2', (await read({ path: 'nonl.txt', start: 1, end: 2 })).includes('(lines 1-2 of 2)'));
check('the whole file is still returned', (await read({ path: 'nl.txt' })).includes('a\nb'));
check('an empty file does not throw', typeof (await read({ path: 'empty.txt' })) === 'string');

/* a slice past the end says how long the file is instead of failing ("cannot read property 'text' of undefined") */
const past = await read({ path: 'nl.txt', start: 50, end: 60 });
check('a slice past the end is explained', /has only 2 lines/.test(past) && !/^error/.test(past));
check('a backwards slice is explained', /is empty/.test(await read({ path: 'nl.txt', start: 2, end: 1 })));

sh(`rm -rf '${dir}'`);
console.log('test-read-final-newline: ok');
