/* test-read-root.js: read_file resolves a relative path against the project root, not the process working directory */
import { executeTool } from '../lib/agent/tool-requests.js';
import { open } from 'std';
import { getcwd, mkdir } from 'quickjs:os';
import { rmSync } from 'fs';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-read-root: ${what}`);
};

const cwd = getcwd()[0];
const root = `${cwd}/tests/.tmp-read-root`;
rmSync(root, { recursive: true, force: true });
mkdir(root, 0o755);
mkdir(`${root}/sub`, 0o755);
for(const [name, text] of [['notes.txt', 'name=demo\nversion=1\n'], ['sub/deep.txt', 'deep\n']]) {
  const f = open(`${root}/${name}`, 'w');
  f.puts(text);
  f.close();
}

let out = await executeTool('read_file', { path: 'notes.txt' }, root);
check('a relative path is found under the root', out.includes('version=1') && !/not found/.test(out));

out = await executeTool('read_file', { path: './sub/deep.txt' }, root);
check('./ and a subdirectory', out.includes('deep'));

out = await executeTool('read_file', { path: `${root}/notes.txt` }, root);
check('an absolute path inside the root', out.includes('version=1'));

out = await executeTool('read_file', { path: 'notes.txt', start: 2, end: 2 }, root);
check('a line range', out.includes('version=1') && !out.includes('name=demo'));

out = await executeTool('read_file', { path: 'missing.txt' }, root);
check('a missing file says so, with the joined path', /not found/.test(out) && out.includes(`${root}/missing.txt`));

out = await executeTool('read_file', { path: 'sub' }, root);
check('a directory is not a regular file', /not a regular file/.test(out));

/* the default root "." keeps working */
out = await executeTool('read_file', { path: 'tests/test-read-root.js' }, '.');
check('root "." unchanged', out.includes('test-read-root'));

rmSync(root, { recursive: true, force: true });
console.log('test-read-root: ok');
