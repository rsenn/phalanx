/* test-apply-reply.js: blocks of a chat reply applied by hand */
import { planReply, lastBlockReply } from '../lib/planner/apply-reply.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-apply-reply: ${what}`);
};

const write = path => `WRITE_FILE: ${path}\n\`\`\`js\nlet a;\n\`\`\`\nEND_FILE`;
const patch = (path, was, is) => `PATCH_FILE: ${path}\n\`\`\`diff\n@@\n-${was}\n+${is}\n\`\`\`\nEND_FILE`;
const files = { 'b.js': 'one\ntwo\n' };
const read = path => files[path] ?? null;

let r = planReply(`${write('new/a.js')}\n${patch('b.js', 'two', 'three')}`, read);
check('writes and patches', !r.errors.length && r.files.get('new/a.js') === 'let a;\n' && r.files.get('b.js') === 'one\nthree\n');

for(const [what, reply] of [
  ['an existing file is not overwritten', write('b.js')],
  ['a patch that does not match', patch('b.js', 'nine', 'ten')],
  ['a path outside', write('../x.js')],
  ['an absolute path', write('/tmp/x.js')],
  ['a cut block', 'WRITE_FILE: c.js\n```js\nlet'],
  ['no block', 'hello'],
])
  check(what, planReply(reply, read).errors.length);

r = planReply(`${write('new/a.js')}\n${patch('b.js', 'two', 'three')}\n${patch('b.js', 'nine', 'ten')}`, read);
check('a file with a failed edit is left out, the others stay', [...r.files.keys()].join() === 'new/a.js' && r.errors.length === 1);

const item = (role, text, more = {}) => ({ role, content: [{ text }], ...more });
check('newest reply with a block', lastBlockReply([item('assistant', 'ok'), item('user', write('u.js')), item('assistant', write('n.js')), item('assistant', write('o.js'))]) === write('n.js'));
check('a cut reply is skipped', lastBlockReply([item('assistant', write('n.js'), { complete: false })]) === null);

console.log('test-apply-reply: ok');
