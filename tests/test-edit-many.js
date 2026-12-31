/* test-edit-many.js: several edits of one file in one edit_file call, all or none */
import * as std from 'std';
import { executeTool } from '../lib/agent/tool-requests.js';
import { writeProblem } from '../lib/agent/file-edit.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-edit-many: ${what}`);
};
const dir = `${std.getenv('TMPDIR') || '/tmp'}/phalanx-edit-many-${Date.now()}`;
const sh = cmd => { const p = std.popen(cmd, 'r'); p.readAsString(); p.close(); };
sh(`mkdir -p '${dir}'`);
const write = (name, text) => { const f = std.open(`${dir}/${name}`, 'w'); f.puts(text); f.close(); };
const edit = args => executeTool('edit_file', args, dir, async () => true, async () => '', null, async () => true, { scope: [{ role: 'user', content: 'go' }] });

write('a.txt', 'one\ntwo\nthree\n');
let r = await edit({ path: 'a.txt', edits: [{ old_string: 'one', new_string: 'ONE' }, { old_string: 'three', new_string: 'THREE' }] });
check('two edits applied', /2 edits/.test(r) && std.loadFile(`${dir}/a.txt`) === 'ONE\ntwo\nTHREE\n');

r = await edit({ path: 'a.txt', edits: [{ old_string: 'two', new_string: '2' }, { old_string: 'missing', new_string: 'x' }] });
check('a failing edit changes nothing and names itself', /edit 2 of 2/.test(r) && /nothing was changed/.test(r) && std.loadFile(`${dir}/a.txt`) === 'ONE\ntwo\nTHREE\n');

r = await edit({ path: 'a.txt', edits: [{ old_string: 'two', new_string: 'x' }, { old_string: 'x', new_string: 'y' }] });
check('an edit sees the result of the one before', std.loadFile(`${dir}/a.txt`) === 'ONE\ny\nTHREE\n');

r = await edit({ path: 'a.txt', old_string: 'y', new_string: 'z' });
check('the single form still works', /edited a.txt: 1 line/.test(r));

const problem = args => writeProblem('edit_file', args, dir);
check('a call without new_string is a problem', /new_string is required \(to delete/.test(problem({ path: 'a.txt', old_string: 'z' })));
check('so is an old_string that is not there', /not found/.test(problem({ path: 'a.txt', old_string: 'nope', new_string: '' })));
check('and a failing edit of a list', /edit 1 of 1/.test(problem({ path: 'a.txt', edits: [{ old_string: 'nope', new_string: '' }] })));
check('a good edit is none, and nothing is written', problem({ path: 'a.txt', old_string: 'z', new_string: '' }) === null && std.loadFile(`${dir}/a.txt`) === 'ONE\nz\nTHREE\n');

sh(`rm -rf '${dir}'`);
console.log('test-edit-many: ok');
