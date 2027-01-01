/* test-tool-batching.js: read_file ranges, grep context, and the changed lines in the result of an edit */
import * as std from 'std';
import { TOOLS } from '../lib/agent/tool-schemas.js';
import { executeTool } from '../lib/agent/tool-requests.js';
import { snippet } from '../lib/agent/file-edit.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-tool-batching: ${what}`);
};

const dir = `${std.getenv('TMPDIR') || '/tmp'}/phalanx-batch-${Date.now()}`;
const sh = cmd => { const p = std.popen(cmd, 'r'); p.readAsString(); p.close(); };
sh(`mkdir -p '${dir}'`);
const put = (name, text) => { const f = std.open(`${dir}/${name}`, 'w'); f.puts(text); f.close(); };
const run = (name, args) => executeTool(name, args, dir, async () => true, async () => '', null, async () => true, {});
const body = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

put('a.txt', body(60));

/* read_file ranges */
const r = await run('read_file', { path: 'a.txt', ranges: [[2, 4], [50, 52]] });
check('both slices come back', /\(lines 2-4 of \d+\)/.test(r) && r.includes('line 3') && /\(lines 50-52 of \d+\)/.test(r) && r.includes('line 51'));
check('objects work too', (await run('read_file', { path: 'a.txt', ranges: [{ start: 7, end: 8 }] })).includes('line 8'));
check('at most 6 slices', (await run('read_file', { path: 'a.txt', ranges: Array.from({ length: 9 }, (_, i) => [i + 1, i + 1]) })).split('(lines ').length - 1 === 6);

/* grep context */
const g0 = await run('grep', { pattern: 'line 30$', path: 'a.txt' });
const g2 = await run('grep', { pattern: 'line 30$', path: 'a.txt', context: 2 });
check('no context: one line', g0.trim().split('\n').length === 1);
check('context 2: five lines', g2.trim().split('\n').length === 5 && g2.includes('line 28') && g2.includes('line 32'));

/* the result of an edit shows the changed lines */
const e = await run('edit_file', { path: 'a.txt', old_string: 'line 30\n', new_string: 'THIRTY\nand a second line\n' });
check('edit: says what it did', e.startsWith('edited a.txt: 2 line(s) replaced by 3'));
check('edit: shows the new lines numbered with context', e.includes('now (lines 27-34 of 61)') && /  30  THIRTY/.test(e) && /  31  and a second line/.test(e) && /  29  line 29/.test(e));

const i = await run('insert_above', { path: 'a.txt', anchor: 'line 5\nline 6', text: '// five' });
check('insert: shows the inserted line', i.includes('inserted 1 line(s)') && /   5  \/\/ five/.test(i) && /   6  line 5$/m.test(i));

/* snippet: a long text is shortened */
const long = Array.from({ length: 40 }, (_, k) => `n${k + 1}`).join('\n');
const sn = snippet(long, 1, 40);
check('a long change shows its start and its end', sn.includes('n1') && sn.includes('n40') && sn.includes('more lines') && sn.split('\n').length < 20);
check('snippet at the start of a file', snippet('a\nb\nc', 1, 1, 3).startsWith('now (lines 1-3 of 3):'));

/* the schemas know the new arguments */
const schema = n => TOOLS.find(t => t.name === n).parameters.properties;
check('read_file has ranges, grep has context', !!schema('read_file').ranges && !!schema('grep').context);

sh(`rm -rf '${dir}'`);
console.log('test-tool-batching: ok');
