/* test-read-hint.js: a bare file name missing at the root names the subdirectories that have it */
import * as std from 'std';
import { executeTool } from '../lib/agent/tool-requests.js';
import { inSubdirs } from '../lib/agent/tool-read.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-read-hint: ${what}`);
};

const dir = `${std.getenv('TMPDIR') || '/tmp'}/phalanx-hint-${Date.now()}`;
const sh = cmd => { const p = std.popen(cmd, 'r'); p.readAsString(); p.close(); };
sh(`mkdir -p '${dir}/a' '${dir}/b' '${dir}/c' '${dir}/d' '${dir}/e' '${dir}/.hid' && for x in a b c d e .hid; do echo hi > '${dir}'/$x/README.md; done`);

const got = inSubdirs('README.md', dir);
check('3 named, 2 more', got.found.length === 3 && got.more === 2);
check('hidden skipped', !got.found.some(f => f.startsWith('.')));

const out = await executeTool('read_file', { path: 'README.md' }, dir, async () => true, async () => '', null, async () => true, {});
check('hint', /not found: .*exists in subdirectories: a\/README.md, b\/README.md, c\/README.md \(\+2 more\)/.test(out));

const nested = await executeTool('read_file', { path: 'a/nope.md' }, dir, async () => true, async () => '', null, async () => true, {});
check('no hint for a path with a slash', !/subdirectories/.test(nested));

sh(`rm -rf '${dir}'`);
console.log('test-read-hint: ok');
