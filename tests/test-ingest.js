/* test-ingest.js: the files an ingest reads, the prompt, the folding of the answers */
import { collectIngestFiles, ingestPrompt, isNothing, foldNotes } from '../lib/agent/ingest.js';
import { open } from 'std';
import { getcwd, mkdir } from 'quickjs:os';
import { rmSync } from 'fs';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-ingest: ${what}`);
};

const root = `${getcwd()[0]}/tests/.tmp-ingest`;
rmSync(root, { recursive: true, force: true });
mkdir(root, 0o755);
mkdir(`${root}/docs`, 0o755);
mkdir(`${root}/build`, 0o755);
const put = (name, text) => {
  const f = open(`${root}/${name}`, 'w');
  f.puts(text);
  f.close();
};
put('README.md', 'readme\n');
put('docs/a.md', 'modal synthesis\n');
put('docs/b.md', 'x'.repeat(30000));
put('docs/c.bin', 'ab\0cd');
put('build/gen.md', 'generated');
put('notes.txt', 'plain');

let r = collectIngestFiles(['docs/'], root);
check('a directory: its files, Markdown first, sorted', r.files.map(f => f.path).filter(p => p.endsWith('.md')).join() === 'docs/a.md,docs/b.md');
check('a long file is cut to head and tail', r.files[1].cut && r.files[1].text.length < 12400 && r.files[1].text.includes('(middle cut)'));

r = collectIngestFiles(['README.md', 'docs/*.md', 'README.md', 'nope.md', 'build/gen.md'], root);
check('an image is skipped by name', !collectIngestFiles(['docs/'], root).files.some(f => f.path.endsWith('.png')));
check('files and globs, de-duplicated, generated skipped, missing named', r.files.map(f => f.path).join() === 'README.md,docs/a.md,docs/b.md' && r.skipped.includes('nope.md (not found)'));

r = collectIngestFiles(['docs/', 'README.md', 'notes.txt'], root, 2);
check('at most max files', r.files.length === 2);

mkdir(`${root}/p1`, 0o755);
mkdir(`${root}/p2`, 0o755);
for(const n of ['p1/README.md', 'p1/a.js', 'p1/b.js', 'p2/x.js', 'p2/y.js']) put(n, n);
r = collectIngestFiles(['p1', 'p2'], root, 3);
check('a survey takes one file of each path in turn, README first', r.files.map(f => f.path).join() === 'p1/README.md,p2/x.js,p1/a.js' && r.more === 2);

check('prompt carries task and file', ingestPrompt('which methods?', { path: 'a.md', text: 'T', cut: false }).includes('which methods?') && ingestPrompt('q', { path: 'a.md', text: 'T', cut: true }).includes('head and tail'));
check('NOTHING is nothing', isNothing('NOTHING') && isNothing(' nothing. ') && isNothing('') && !isNothing('- modal'));

const f = foldNotes([{ path: 'a.md', answer: '- modal\n- ks' }, { path: 'b.md', answer: 'NOTHING' }]);
check('fold keeps findings only and counts', f.text === 'a.md: - modal\n  - ks' && f.read === 2 && f.found === 1);
check('fold is bounded', foldNotes([{ path: 'a', answer: 'x'.repeat(500) }, { path: 'b', answer: 'y'.repeat(500) }], 400).text.includes('(cut:'));

rmSync(root, { recursive: true, force: true });
console.log('test-ingest: ok');
