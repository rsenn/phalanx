/* test-brief-from.js: /brief from FILE finds the doc files a text names, follows them, skips source code */
import { getenv, setenv } from 'std';
import { mkdir } from 'quickjs:os';
import * as std from 'std';
import { collectRefs, pathTokens } from '../lib/project/brief-from.js';

const base = `${getenv('TMPDIR') || '/tmp'}/test-brief-from-${Date.now()}`;
mkdir(base, 0o755);
mkdir(`${base}/doc`, 0o755);
const put = (p, t) => {
  const f = std.open(`${base}/${p}`, 'w');
  f.puts(t);
  f.close();
};
const ok = (c, what) => {
  if(!c) throw new Error(`test-brief-from: ${what}`);
};

put('doc/a.md', `see ${base}/doc/b.md and ${base}/main.c and doc/gone.md.`);
put('doc/b.md', 'deeper: c.txt');
put('doc/c.txt', 'leaf');
put('main.c', 'int main(){}');
put('list.txt', `- ${base}/doc/a.md has it (line 3)\n- ${base}/main.c\n`);

ok(JSON.stringify(pathTokens('x ~/a/b.md: y doc/c.md#5, z.')) === '["~/a/b.md","doc/c.md"]', `pathTokens ${JSON.stringify(pathTokens('x ~/a/b.md: y doc/c.md#5, z.'))}`);

let r = collectRefs(`${base}/list.txt`, { depth: 1 });
ok(r.paths.length === 1 && r.paths[0].endsWith('doc/a.md'), `depth 1: ${r.paths}`);
r = collectRefs(`${base}/list.txt`, { depth: 3 });
ok(r.paths.map(p => p.slice(base.length + 1)).join() === 'doc/a.md,doc/b.md,doc/c.txt', `depth 3: ${r.paths}`);
ok(!r.paths.some(p => p.endsWith('.c')), 'source code was followed');
ok(r.missing.includes('doc/gone.md'), `missing: ${r.missing}`);

console.log('test-brief-from: ok');
