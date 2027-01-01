/* test-context-file-cache.js: fingerprint, contextFiles, unchangedNote, extractFileRefs dedup */
import * as std from 'std';
import { fingerprint, contextFiles, unchangedNote } from '../lib/project/context-files.js';
import { extractFileRefs, attachFiles, attachLimits } from '../lib/project/file-refs.js';

const check = (what, ok) => {
  if(!ok) {
    console.log(`FAIL test-context-file-cache: ${what}`);
    std.exit(1);
  }
};

/* fingerprint tests */
check('fingerprint same text equal', fingerprint('abc') === fingerprint('abc'));
check('fingerprint one char differs', fingerprint('abc') !== fingerprint('abd'));
check('fingerprint same length different text differs', fingerprint('abc') !== fingerprint('xyz'));
check('fingerprint empty string', fingerprint('') === '0:ztntfp');

/* contextFiles tests */
const msg1 = { role: 'user', attachedFiles: [{ path: 'a.js', fp: '3:abc' }] };
const msg2 = { role: 'user', attachedFiles: [{ path: 'a.js', fp: '3:def' }, { path: 'b.js', fp: '4:xyz' }] };
const msg3 = { role: 'assistant', attachedFiles: [{ path: 'c.js', fp: '1:a' }] };
const msg4 = { role: 'user' };

check('contextFiles later fp wins', (() => {
  const m = contextFiles([msg1, msg2]);
  return m.get('a.js') === '3:def' && m.get('b.js') === '4:xyz';
})());
check('contextFiles ignores assistant and no attachedFiles', (() => {
  const m = contextFiles([msg3, msg4]);
  return m.size === 0;
})());
check('contextFiles null is empty map', contextFiles(null).size === 0);

/* /clear case: messages.length = 0 */
check('contextFiles after clear', contextFiles([]).size === 0);

/* compaction case: drop first message */
check('contextFiles after dropping first', (() => {
  const m2 = contextFiles([msg2]);
  return m2.get('a.js') === '3:def' && m2.has('b.js');
})());

/* unchangedNote tests */
check('unchangedNote empty', unchangedNote([]) === '');
check('unchangedNote two paths', unchangedNote(['a.js', 'b.js']) === 'Already in this conversation, unchanged: a.js, b.js');

/* extractFileRefs dedup tests */
const testFile = 'lib/agent/attach-files.js';

/* first call returns file with fp */
let res = extractFileRefs(`see ${testFile}`, '.', attachLimits(1e6));
check('extractFileRefs first call has file', res.files.length === 1 && res.files[0].path === testFile && res.files[0].fp);
const fp = res.files[0].fp;

/* second call with same fp returns unchanged */
res = extractFileRefs(`see ${testFile}`, '.', attachLimits(1e6), new Map([[testFile, fp]]));
check('extractFileRefs unchanged', res.unchanged.length === 1 && res.unchanged[0] === testFile && res.files.length === 0);

/* explicit @path still attaches (D3) */
res = extractFileRefs(`see @${testFile}`, '.', attachLimits(1e6), new Map([[testFile, fp]]));
check('extractFileRefs explicit @ attaches', res.files.length === 1 && res.files[0].path === testFile && res.unchanged.length === 0);

/* wrong fp -> attaches again */
res = extractFileRefs(`see ${testFile}`, '.', attachLimits(1e6), new Map([[testFile, '0:0']]));
check('extractFileRefs wrong fp attaches', res.files.length === 1 && res.files[0].path === testFile && res.unchanged.length === 0);

const ownFp = extractFileRefs('see lib/project/context-files.js', '.', attachLimits(1e6)).files[0].fp;

/* budget (D4): 2 files allowed, 3 named, first unchanged -> other 2 in files */
res = extractFileRefs(`see lib/project/context-files.js lib/agent/attach-files.js lib/project/sent-files.js`, '.', { total: 10000, file: 5000, files: 2, glob: 4 },
  new Map([['lib/project/context-files.js', ownFp]]));
check('budget skips unchanged', res.files.length === 2 && res.unchanged.length === 1 && res.unchanged[0] === 'lib/project/context-files.js');

/* attachFiles with messages returns unchanged note and fingerprints */
const fp2 = ownFp;
const messages = [{ role: 'user', attachedFiles: [{ path: 'lib/project/context-files.js', fp: fp2 }] }];
res = attachFiles('see lib/project/context-files.js lib/project/sent-files.js', '.', { recordSent: () => {} }, 16384, messages);
check('attachFiles unchanged note in text', res.text.includes('Already in this conversation, unchanged: lib/project/context-files.js'));
check('attachFiles attached excludes unchanged', res.attached.length === 1 && res.attached[0] === 'lib/project/sent-files.js');
check('attachFiles fingerprints per attached', res.fingerprints.length === 1 && res.fingerprints[0].path === 'lib/project/sent-files.js');

console.log('ok test-context-file-cache');