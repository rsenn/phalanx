/* test-edit-check.js: the pre-write rules of lib/agent/edit-check.js */
import { chdir, mkdir } from 'quickjs:os';
import { rmSync } from 'fs';
import { executeTool, interactiveCommand } from '../lib/agent/tool-requests.js';
import { MAX_INSERT_LINES, editRejection, isBoundedSpec, isCommentLine, isCommentOnly, repeatsChange } from '../lib/agent/edit-check.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-edit-check: ${what}`);
};

check('repeat request', repeatsChange('add a comment to every function in path.h'));
check('many of one file is one target', !repeatsChange('update the README with all the new flags') && !repeatsChange('fix the TypeError in view.js so it works in all cases'));
check('several targets', ['rename it in all 12 places', 'add a header to *.c, all of them', 'update all exported functions', 'fix each of a.js and b.js'].every(repeatsChange));
check('single request', !repeatsChange('add a comment to slugify'));
check('all without a change verb', !repeatsChange('list all functions'));
check('quantifier and verb in two sentences', !repeatsChange('Goal: every task in handoff/ is done\nWork on it. Fix what fails.'));
check('quantifier and verb over a line break', repeatsChange('add to each\nfunction a comment'));
check('comment-only task', isCommentOnly('Add a short comment above {item}'));
check('rename is not comment-only', !isCommentOnly('document and rename foo'));
check('document {item} is comment-only', isCommentOnly('document the function parse_args'));
check('a report job is not', !isCommentOnly('Goal: document this project and mark it done in rust-projects.txt. Write rust-projects-cache/<name>.md'));
check('documentation in a README is not', !isCommentOnly('write the documentation into README.md'));
check('a comment job naming a file still is', isCommentOnly('add a comment above {item}, see notes.md'));
check('comment lines', ['/* a */', ' * b', '// c', '# d', ''].every(isCommentLine) && !isCommentLine('int x;'));

/* isBoundedSpec */
check('isBoundedSpec: TARGET FILE marks bounded spec', isBoundedSpec('TARGET FILE: lib/foo.js\nBOUNDED EDITS'));
check('isBoundedSpec: BOUNDED EDITS marks bounded spec', isBoundedSpec('Some text\nBOUNDED EDITS\nMore text'));
check('isBoundedSpec: EXACT VERIFICATION COMMAND marks bounded spec', isBoundedSpec('EXACT VERIFICATION COMMAND'));
check('isBoundedSpec: [Edit N] marks bounded spec', isBoundedSpec('[Edit 1] something'));
check('isBoundedSpec: plain text is not bounded', !isBoundedSpec('add a comment to every function'));
check('isBoundedSpec: repeatsChange + isBoundedSpec = no nudge', !isBoundedSpec('add a comment to every function') && repeatsChange('add a comment to every function'));

const ins = (text, anchor = 'int foo(int a);') => ({ tool: 'insert_above', args: { path: 'a.h', anchor, text }, canForEach: false, usedForEach: false, nudged: false });

check('reads are never refused', editRejection({ ...ins('x'), tool: 'read_file', request: 'comment every function', canForEach: true }) === null);

/* L1 */
const rep = { request: 'add a comment to every function', canForEach: true };
let r = editRejection({ ...ins('/* c */'), ...rep });
check('first write of a repeated job is refused', r?.nudge === true && /for_each/.test(r.text));
check('once only', editRejection({ ...ins('/* c */'), ...rep, nudged: true }) === null);
check('not after for_each', editRejection({ ...ins('/* c */'), ...rep, usedForEach: true }) === null);
check('not where for_each is not offered', editRejection({ ...ins('/* c */'), ...rep, canForEach: false }) === null);
check('not for a single change', editRejection({ ...ins('/* c */'), request: 'comment slugify', canForEach: true }) === null);
check('edit_file is refused too', editRejection({ tool: 'edit_file', args: {}, ...rep })?.nudge === true);

/* bounded specs skip the for_each nudge */
check('bounded spec: TARGET FILE skips nudge', editRejection({ ...ins('/* c */'), request: 'TARGET FILE: lib/foo.js\nBOUNDED EDITS\n[Edit 1] fix', canForEach: true }) === null);
check('bounded spec: BOUNDED EDITS skips nudge', editRejection({ ...ins('/* c */'), request: 'BOUNDED EDITS\n[Edit 1] fix', canForEach: true }) === null);
check('bounded spec: EXACT VERIFICATION skips nudge', editRejection({ ...ins('/* c */'), request: 'EXACT VERIFICATION COMMAND', canForEach: true }) === null);
check('bounded spec: [Edit N] skips nudge', editRejection({ ...ins('/* c */'), request: '[Edit 1] fix it', canForEach: true }) === null);

/* L2 */
r = editRejection(ins('/* x */\n'.repeat(MAX_INSERT_LINES + 1)));
check('too many lines', /lines, more than/.test(r?.text));
check('the limit itself is fine', editRejection(ins('/* x */\n'.repeat(MAX_INSERT_LINES))) === null);

r = editRejection({ ...ins('int y;'), commentOnly: true });
check('code in a comment-only task', /not a comment: int y;/.test(r?.text));
check('comment in a comment-only task', editRejection({ ...ins('/* y */'), commentOnly: true }) === null);
check('code is fine otherwise', editRejection(ins('int y;')) === null);

r = editRejection({ ...ins('/* c */', 'int bar(int a);'), item: 'foo' });
check('anchor on a neighbour', /anchor does not contain it/.test(r?.text));
check('anchor on the item', editRejection({ ...ins('/* c */'), item: 'foo' }) === null);
check('a word, not a substring', editRejection({ ...ins('/* c */', 'int foobar(void);'), item: 'foo' }) !== null);
check('a path item is not checked', editRejection({ ...ins('/* c */', 'int bar(void);'), item: 'lib/path.h' }) === null);

/* tool hardening: write_file only creates, edit_file warns on lost lines, overlapping reads get a note,
   interactive commands are refused (a scratch directory is the root) */
const dir = `${process.env.TMPDIR ?? '/tmp'}/test-edit-check-${Date.now()}`;
mkdir(dir);
const cwd = process.cwd();
chdir(dir);

try {
  const run = (name, args) => executeTool(name, args, '.');

  r = await run('write_file', { path: 'a.txt', content: '1\n2\n3\n4\n5\n6\n' });
  check('write_file creates a new file', /^wrote a\.txt/.test(r));
  r = await run('write_file', { path: 'a.txt', content: 'x' });
  check('write_file refuses an existing file', /^error: File a\.txt already exists\. You MUST use edit_file or insert_above/.test(r) || /^error: File a\.txt already exists\. You MUST use edit_file or insert_above to modify existing files\. write_file creates NEW files only\./.test(r));
  check('the refused write changed nothing', /1\n2\n3\n4\n5\n6/.test(await run('read_file', { path: 'a.txt' })));

  r = await run('edit_file', { path: 'a.txt', old_string: '1\n2\n3\n4\n5\n', new_string: '1\n' });
  check('edit_file warns when it drops lines', /WARNING: this edit REMOVED|WARNING: You removed/.test(r));
  await run('write_file', { path: 'b.txt', content: 'a\nb\nc\nd\n' });
  r = await run('edit_file', { path: 'b.txt', old_string: 'a\nb\nc\nd', new_string: 'a' });
  check('a 3-line shrink is flagged', /dropped|WARNING/.test(r));
  await run('write_file', { path: 'c.txt', content: 'p\nq\nr\n' });
  r = await run('edit_file', { path: 'c.txt', old_string: 'p\nq\nr', new_string: 'p\nq' });
  check('a 1-line shrink is not a count warning', !/You removed/.test(r));

  /* the count rule on its own: the dropped lines are all kept elsewhere in new_string */
  await run('write_file', { path: 'd.txt', content: 'k\nk\nk\nk\nk\n' });
  r = await run('edit_file', { path: 'd.txt', old_string: 'k\nk\nk\nk\nk\n', new_string: 'k\n' });
  check('count warning names the number', /WARNING: You removed 4 lines\. If this was not intended, run read_file to verify the current state\./.test(r));

  await run('write_file', { path: 'e.txt', content: '1\n2\n3\n4\n5\n6\n' });
  r = await run('read_file', { path: 'e.txt', start: 1, end: 3 });
  check('first read has no note', !/overlaps/.test(r));
  r = await run('read_file', { path: 'e.txt', start: 2, end: 4 });
  check('overlapping read keeps the lines and gets the note', /^\[Note: This range overlaps a previous read\./.test(r) && /\(lines 2-4 of 6\)\n2\n3\n4$/.test(r));
  r = await run('read_file', { path: 'e.txt', start: 5, end: 6 });
  check('a disjoint read has no note', !/overlaps/.test(r));
  await run('edit_file', { path: 'e.txt', old_string: '1\n', new_string: 'one\n' });
  check('a changed file forgets its reads', !/overlaps/.test(await run('read_file', { path: 'e.txt', start: 2, end: 4 })));

  await run('write_file', { path: 'f.txt', content: 'x\nfoo\ny\nfoo\n' });
  r = await run('insert_above', { path: 'f.txt', anchor: 'foo', text: '// c' });
  check('an ambiguous anchor lists its lines', /occurs at:\n2: foo\n4: foo/.test(r));
  r = await run('write_file', { path: 'g.txt', content: '' });
  check('write_file refuses empty content', /^error: content is required/.test(r));
  r = await run('grep', { pattern: '--version', path: '.' });
  check('grep refuses a flag as the pattern', /^error: pattern "--version" looks like a command-line flag/.test(r));

  r = await run('run_command', { command: 'echo hi | less' });
  check('interactive command refused', /^error: Do not run interactive commands\./.test(r));
} finally {
  chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
}

check('arguments are not commands', interactiveCommand('grep -n vim a.txt') === null && interactiveCommand('echo "top"') === null);
check('timeout wrapper passes', interactiveCommand('timeout 5 nc -l 80') === null);
check('heredoc body is skipped', interactiveCommand('cat <<EOF\nmore text\nEOF') === null);
check('every blocked name', ['nc', 'netcat', 'top', 'htop', 'vim', 'nano', 'less', 'more'].every(n => interactiveCommand(`${n} x`) === n));

console.log('test-edit-check: ok');
