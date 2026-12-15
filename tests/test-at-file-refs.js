/* Test explicit @<file> attachment handling */
import { extractFileRefs } from '../lib/project/file-refs.js';
import { namedFiles } from '../lib/agent/attach-files.js';

const check = (what, ok, actual) => {
  if(!ok) throw new Error(`FAIL: ${what}\n  got: ${actual}`);
  console.log(`  ok: ${what}`);
};

const root = '/home/roman/Sources/phalanx';

/* Test extractFileRefs */
console.log('Testing extractFileRefs...');

// Test 1: explicit @file.tmp
let r = extractFileRefs('fix @tests/test-at-file-refs.js', root);
check('explicit @file', r.files.some(f => f.path === 'tests/test-at-file-refs.js'), r.files);

// Test 2: explicit @sub/dir/file.js
r = extractFileRefs('read @lib/agent/attach-files.js', root);
check('explicit @sub/dir/file', r.files.some(f => f.path === 'lib/agent/attach-files.js'), r.files);

// Test 3: punctuation (@file.js) - parens should be stripped
r = extractFileRefs('see (@lib/agent/attach-files.js) for details', root);
check('punctuation (@file.js)', r.files.some(f => f.path === 'lib/agent/attach-files.js'), r.files);

// Test 4: missing @missing.js -> should be in missing array
r = extractFileRefs('read @tests/nonexistent-missing.js', root);
check('missing @file in missing array', r.missing.includes('tests/nonexistent-missing.js'), r.missing);

// Test 5: without @ still works
r = extractFileRefs('read lib/agent/attach-files.js', root);
check('without @ works', r.files.some(f => f.path === 'lib/agent/attach-files.js'), r.files);

// Test 6: @~/bar.txt - tilde expansion (should work if file exists)
r = extractFileRefs('read @~/bar.txt', root);
check('@~/bar.txt - handled gracefully', !r.files.some(f => f.path === '~/bar.txt'), r.files);

/* Test namedFiles */
console.log('Testing namedFiles...');

// Test 7: namedFiles with @file.tmp
r = namedFiles('fix @lib/agent/attach-files.js', root);
check('namedFiles @file', r.files.some(f => f.path === 'lib/agent/attach-files.js'), r.files);

// Test 8: namedFiles @sub/dir/file.js
r = namedFiles('read @lib/project/file-refs.js', root);
check('namedFiles @sub/dir/file', r.files.some(f => f.path === 'lib/project/file-refs.js'), r.files);

// Test 9: namedFiles punctuation (@file.js)
r = namedFiles('see (@lib/project/file-refs.js) for details', root);
check('namedFiles punctuation (@file.js)', r.files.some(f => f.path === 'lib/project/file-refs.js'), r.files);

// Test 10: without @ still works
r = namedFiles('read lib/project/file-refs.js', root);
check('namedFiles without @ works', r.files.some(f => f.path === 'lib/project/file-refs.js'), r.files);

// Test 11: missing file without @ -> silently ignored (no skipped, since it's not explicit)
// This is the current behavior - namedFiles only tracks oversized files in skipped
r = namedFiles('read tests/nonexistent-missing.js', root);
check('namedFiles missing file without @ is silently ignored', r.skipped.length === 0, r.skipped);

// Test 12: missing @ file with explicit @ should be skipped by extractFileRefs but not by namedFiles
// (namedFiles doesn't currently track missing @ files)
r = namedFiles('read @tests/nonexistent-missing.js', root);
check('namedFiles missing @ file silently ignored', r.skipped.length === 0, r.skipped);

console.log('\nAll tests passed!');