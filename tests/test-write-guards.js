/* test-write-guards.js: edit_file refuses a no-op, write_file refuses an existing file and warns on a near-duplicate name */
import { executeTool } from '../lib/agent/tool-requests.js';
import { nearDuplicates } from '../lib/agent/file-edit.js';
import { getcwd, mkdir } from 'quickjs:os';
import { rmSync } from 'fs';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-write-guards: ${what}`);
};

const root = getcwd()[0];
const dir = `${root}/tests/.tmp-write-guards`;
rmSync(dir, { recursive: true, force: true });
mkdir(dir, 0o755);

let out = await executeTool('write_file', { path: `${dir}/net-pane.js`, content: 'a\n' }, root);
check('a new file is written', /^wrote /.test(out) && !/WARNING/.test(out));

out = await executeTool('write_file', { path: `${dir}/net-pane.js`, content: 'b\n' }, root);
check('an existing file is refused', /already exists/.test(out));

out = await executeTool('write_file', { path: `${dir}/net_pane_new.js`, content: 'c\n' }, root);
check('a near-duplicate is warned about', /^wrote /.test(out) && /WARNING.*net-pane\.js/.test(out));

out = await executeTool('write_file', { path: `${dir}/net-pane.h`, content: 'd\n' }, root);
check('another extension is no duplicate', !/WARNING/.test(out));

out = await executeTool('edit_file', { path: `${dir}/net-pane.js`, old_string: 'a', new_string: 'a' }, root);
check('a no-op edit is refused', /identical/.test(out));

out = await executeTool('edit_file', { path: `${dir}/net-pane.js`, old_string: 'a', new_string: 'z' }, root);
check('a real edit works', /^edited|replaced|ok|^[a-z]/.test(out) && !/^error/.test(out));

check('stems', nearDuplicates(`${dir}/Net-Pane2.js`).length >= 1);
rmSync(dir, { recursive: true, force: true });
console.log('test-write-guards: ok');
