/* test-scratchpad.js: scratchBaseDir, encodeProjectRoot, sanitizeSessionId, scratchDir, ensureScratchDir, isInScratch */
import {
  scratchBaseDir,
  encodeProjectRoot,
  sanitizeSessionId,
  scratchDir,
  ensureScratchDir,
  isInScratch,
  bareTmpWrite,
} from '../lib/session/scratchpad.js';
import { executeTool } from '../lib/agent/tool-requests.js';
import { journalPaths } from '../lib/agent/file-edit.js';
import { runtime } from '../lib/session/runtime.js';
import { mkdir, remove, realpath, stat } from 'quickjs:os';
import { exit, loadFile } from 'std';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-scratchpad: ${what}`);
};

/* scratchBaseDir */
check('scratchBaseDir uses fixed phalanx prefix and uid 1000', scratchBaseDir({ uid: 1000 }) === '/tmp/phalanx-1000');
check('scratchBaseDir uses fixed phalanx prefix and uid 1001', scratchBaseDir({ uid: 1001 }) === '/tmp/phalanx-1001');
const base = scratchBaseDir({});
check('scratchBaseDir default uid fallback starts with /tmp/phalanx-', base.startsWith('/tmp/phalanx-'));

/* encodeProjectRoot */
check('encodeProjectRoot simple path', encodeProjectRoot('/home/roman/Sources/qjs-ort') === '-home-roman-Sources-qjs-ort');
check('encodeProjectRoot short path', encodeProjectRoot('/a/b/c') === '-a-b-c');
check('encodeProjectRoot root only', encodeProjectRoot('/') === '-');
check('encodeProjectRoot spaces', encodeProjectRoot('/home/user/project with spaces') === '-home-user-project-with-spaces');
check('encodeProjectRoot special chars', encodeProjectRoot('/home/user/project@special#chars') === '-home-user-project-special-chars');
check('encodeProjectRoot multiple slashes', encodeProjectRoot('/home///multiple///slashes') === '-home-multiple-slashes');
check('encodeProjectRoot trailing slash', encodeProjectRoot('/trailing/slash/') === '-trailing-slash');
check('encodeProjectRoot preserves leading dash', encodeProjectRoot('/home/user').startsWith('-'));

/* sanitizeSessionId */
check('sanitizeSessionId allows alphanumeric', sanitizeSessionId('abc123') === 'abc123');
check('sanitizeSessionId allows dash underscore dot', sanitizeSessionId('abc-123_def.ghi') === 'abc-123_def.ghi');
check('sanitizeSessionId replaces @', sanitizeSessionId('abc@def') === 'abc_def');
check('sanitizeSessionId replaces slash', sanitizeSessionId('abc/def') === 'abc_def');
check('sanitizeSessionId replaces space', sanitizeSessionId('abc def') === 'abc_def');
check('sanitizeSessionId empty gets hash fallback', sanitizeSessionId('').startsWith('sess-'));
check('sanitizeSessionId underscores only gets hash fallback', sanitizeSessionId('___').startsWith('sess-'));
check('sanitizeSessionId special only gets hash fallback', sanitizeSessionId('!!!').startsWith('sess-'));
check('sanitizeSessionId deterministic hash', sanitizeSessionId('!!!') === sanitizeSessionId('!!!'));

/* scratchDir */
const testScratchDir = scratchDir({ root: '/home/roman/Sources/qjs-ort', sessionId: 'bac4c3b1-b0ee-4dd1-98d0-2971137ed718', uid: 1000 });
check('scratchDir constructs correct path', testScratchDir === '/tmp/phalanx-1000/-home-roman-Sources-qjs-ort/bac4c3b1-b0ee-4dd1-98d0-2971137ed718/scratchpad');

/* ensureScratchDir */
const testRoot = `/tmp/test-scratchpad-root-${Date.now()}`;
const testSessionId = `test-session-${Date.now()}`;
const result = await ensureScratchDir({ root: testRoot, sessionId: testSessionId, uid: 1000 });
check('ensureScratchDir returns ok', result.ok === true);
check('ensureScratchDir path includes scratchpad', result.path.includes('/scratchpad'));

// cleanup test directory
const cleanupParts = result.path.split('/').filter(Boolean);
let current = '/';
for(let i = cleanupParts.length - 1; i >= 0; i--) {
  current += cleanupParts[i] + '/';
  try { remove(current); } catch {}
}
const rootParts = testRoot.split('/').filter(Boolean);
current = '/';
for(let i = rootParts.length - 1; i >= 0; i--) {
  current += rootParts[i] + '/';
  try { remove(current); } catch {}
}

/* isInScratch */
const scratch = '/tmp/phalanx-1000/-home-user-project/abc123/scratchpad';
check('isInScratch allows scratch dir itself', isInScratch(scratch, scratch) === true);
check('isInScratch allows file in scratch', isInScratch(scratch + '/file.txt', scratch) === true);
check('isInScratch allows nested file', isInScratch(scratch + '/subdir/file.txt', scratch) === true);
check('isInScratch allows deep nested file', isInScratch(scratch + '/deep/nested/path.txt', scratch) === true);
check('isInScratch rejects /tmp/other', isInScratch('/tmp/other/file.txt', scratch) === false);
check('isInScratch rejects other session', isInScratch('/tmp/phalanx-1000/-home-user-project/other/scratchpad/file.txt', scratch) === false);
check('isInScratch rejects project root', isInScratch('/home/user/project/file.txt', scratch) === false);
check('isInScratch rejects /etc/passwd', isInScratch('/etc/passwd', scratch) === false);
check('isInScratch rejects .. escape', isInScratch(scratch + '/../../etc/passwd', scratch) === false);
check('isInScratch rejects nested .. escape', isInScratch(scratch + '/subdir/../../../etc/passwd', scratch) === false);

/* different roots give different paths */
const dir1 = scratchDir({ root: '/home/user/project1', sessionId: 'same-id', uid: 1000 });
const dir2 = scratchDir({ root: '/home/user/project2', sessionId: 'same-id', uid: 1000 });
check('different roots give different paths', dir1 !== dir2);
check('different roots encoded differently', dir1.includes('project1') && dir2.includes('project2'));

/* different sessionIds give different paths */
const dir3 = scratchDir({ root: '/home/user/project', sessionId: 'id1', uid: 1000 });
const dir4 = scratchDir({ root: '/home/user/project', sessionId: 'id2', uid: 1000 });
check('different sessionIds give different paths', dir3 !== dir4);
check('different sessionIds encoded differently', dir3.includes('id1') && dir4.includes('id2'));

/* encoded root collapses dashes */
check('encodeProjectRoot collapses multiple slashes', encodeProjectRoot('/a//b///c') === '-a-b-c');
check('encodeProjectRoot trailing slash stripped', encodeProjectRoot('/home/user/') === '-home-user');

/* what a model may write: the session's scratchpad, never bare /tmp */
const dir = scratchDir({ root: '/home/user/project', sessionId: 'write-test' });
await ensureScratchDir({ root: '/home/user/project', sessionId: 'write-test' });
runtime.scratchPadDir = dir;

check('redirect to bare /tmp is found', bareTmpWrite("cat << 'EOF' > /tmp/phalanx-N19.entry\ntext\nEOF", dir) === '/tmp/phalanx-N19.entry');
check('tee and append are found', bareTmpWrite('ls | tee -a /tmp/a', dir) === '/tmp/a' && bareTmpWrite('echo 1 >>"/tmp/b"', dir) === '/tmp/b');
check('dir, reading /tmp and heredoc text pass', [`echo 1 > ${dir}/x`, 'cat /tmp/a 2>/dev/null', "cat << E > doc.md\nrun x > /tmp/a\nE"].every(c => bareTmpWrite(c, dir) === null));

const call = (name, args) => executeTool(name, args, '.', null);
const file = `${dir}/entry-${Date.now()}`;
const wrote = await call('write_file', { path: file, content: 'x\n' });
check(`write_file into the scratchpad: ${wrote}`, wrote.startsWith('wrote ') && loadFile(file) === 'x\n');
check('a scratch write is not journalled', !journalPaths().includes(file));
remove(file);

const refused = await call('write_file', { path: '/tmp/phalanx-N19.entry', content: 'x\n' });
check(`bare /tmp is refused with the path to use: ${refused}`, refused.includes(`${dir}/phalanx-N19.entry`));
const shell = await call('run_command', { command: 'echo 1 > /tmp/phalanx-N19.entry' });
check(`run_command writing bare /tmp is refused: ${shell}`, shell.includes('nothing was run') && shell.includes(`${dir}/phalanx-N19.entry`));
runtime.scratchPadDir = '';

console.log('test-scratchpad: ok');
exit(0);