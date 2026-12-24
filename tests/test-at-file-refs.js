/* Test explicit @<file> attachment handling */
import { extractFileRefs, formatFileRefs, attachFiles, attachLimits } from '../lib/project/file-refs.js';
import { namedFiles } from '../lib/agent/attach-files.js';
import { setSetting } from '../lib/config.js';
import { FileExchange } from '../lib/project/file-exchange.js';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import process from 'node:process';

const check = (what, ok, actual) => {
  if(!ok) throw new Error(`FAIL: ${what}\n  got: ${actual}`);
  console.log(`  ok: ${what}`);
};

const root = '/home/roman/Sources/phalanx';

/* Test extractFileRefs */
console.log('Testing extractFileRefs...');

// Test 1: explicit @file.tmp (a big limit, so the test file itself still attaches whole)
let r = extractFileRefs('fix @tests/test-at-file-refs.js', root, attachLimits(1e6));
check('explicit @file', r.files.some(f => f.path === 'tests/test-at-file-refs.js'), r.files);

// Test 2: explicit @sub/dir/file.js
r = extractFileRefs('read @lib/agent/shell-contract.js', root);
check('explicit @sub/dir/file', r.files.some(f => f.path === 'lib/agent/shell-contract.js'), r.files);

// Test 3: punctuation (@file.js) - parens should be stripped
r = extractFileRefs('see (@lib/agent/shell-contract.js) for details', root);
check('punctuation (@file.js)', r.files.some(f => f.path === 'lib/agent/shell-contract.js'), r.files);

// Test 4: missing @missing.js -> should be in missing array
r = extractFileRefs('read @tests/nonexistent-missing.js', root);
check('missing @file in missing array', r.missing.includes('tests/nonexistent-missing.js'), r.missing);

// Test 5: without @ still works
r = extractFileRefs('read lib/agent/shell-contract.js', root);
check('without @ works', r.files.some(f => f.path === 'lib/agent/shell-contract.js'), r.files);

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

/* improve-44: a file name is not prose; an explicit @ attaches even in a search order */
console.log('\nTesting search-order @ attachment and oversized heads...');

// a .tmp name containing "grep" is not a search order; the file attaches
const GREPTMP = 'improve-44-grep-default-path.tmp';
writeFileSync(`${root}/${GREPTMP}`, 'read the instructions and execute them\n');
try {
  r = extractFileRefs(`read the instructions from @${GREPTMP} and execute them`, root);
  check('@tmp with grep in its name attaches', r.files.some(f => f.path === GREPTMP), r.files);

  // a search order attaches only what is named with @; a bare token in the same prompt does not
  r = extractFileRefs('use run_command to grep @lib/paths.js and lib/agent/shell-contract.js', root);
  check('search order attaches @lib/paths.js', r.files.some(f => f.path === 'lib/paths.js'), r.files);
  check('search order skips a bare token', !r.files.some(f => f.path === 'lib/agent/shell-contract.js'), r.files);
} finally {
  rmSync(`${root}/${GREPTMP}`);
}

// an oversized explicit @ file gets a head, not just a name
const BIG = 'big-improve44-test.tmp';
const bigPath = `${root}/${BIG}`;
writeFileSync(bigPath, Array.from({ length: 1200 }, (_, i) => `line ${i} of the big handoff file`).join('\n'));
try {
  const lim = attachLimits();
  r = extractFileRefs(`read @${BIG}`, root, lim);
  const row = r.large[0];
  check('oversized explicit @ lands in large with a head', row?.path === BIG && row.head != null && row.headLines > 0, row);
  check('head within the per-file limit, ends on a line boundary', row.head.length <= lim.file && !row.head.endsWith('\n'), { len: row?.head?.length, lim: lim.file });
  check('oversized file is not attached whole', r.files.length === 0, r.files);
  const out = formatFileRefs(r.large, r.broad);
  check('formatFileRefs has Head of + start= hint', out.includes('Head of') && out.includes('start='), out);
  check('formatFileRefs has no File: block for it', !out.includes(`File: ${BIG}`), out);
  const ex = new FileExchange(root);
  const att = attachFiles(`read @${BIG}`, root, ex, 1e6);
  check('head-only file not recorded for write-back', !att.attached.includes(BIG), att.attached);
} finally {
  rmSync(bigPath);
}

// explicit @ paths must stay inside the root
r = extractFileRefs('read @../../../../etc/hostname now', root);
check('@ with .. refused, not attached', r.files.length === 0 && r.missing.length > 0, r.missing);
r = extractFileRefs('read @/etc/hostname now', root);
check('@ absolute resolves under root only', r.files.length === 0 && r.missing.length > 0, r.missing);

// two @ tokens keep prompt order (small files, default limits)
r = extractFileRefs('compare @lib/clients/timeouts.js with @lib/session/local-ollama-models.js', root);
check('two @ tokens keep order', r.files.map(f => f.path).join(',') === 'lib/clients/timeouts.js,lib/session/local-ollama-models.js', r.files.map(f => f.path));

// a missing @ file is listed; a @./token still attaches (the root join hides the ./)
r = extractFileRefs('read @no-such-file-xyz.tmp', root);
check('missing @ listed, nothing attached', r.missing.length > 0 && r.files.length === 0, r.missing);
r = extractFileRefs('look @./lib/paths.js over', root);
check('@./lib/paths.js still attaches', r.files.some(f => f.path.endsWith('lib/paths.js')), r.files);

console.log('\nAll tests passed!');

/* outside the root: only under a directory of attachRoots, and only with @ */
{
  const dir = `${process.env.TMPDIR ?? '/tmp'}/at-outside-${Date.now()}`;
  const note = `${dir}/other/note.md`;
  for(const d of ['proj', 'other', 'config']) mkdirSync(`${dir}/${d}`, { recursive: true });
  writeFileSync(note, 'outside text\n');
  const saved = [process.env.XDG_CONFIG_HOME, process.env.HOME];
  process.env.XDG_CONFIG_HOME = `${dir}/config`;

  let r = extractFileRefs(`see @${note}`, `${dir}/proj`);
  check('refused without attachRoots, and says how', !r.files.length && /attachRoots/.test(r.missing[0]), r.missing);
  check('attachRoots is a setting', setSetting('attachRoots', `${dir}/nowhere:${dir}/other`) === null);
  r = extractFileRefs(`see @${note}, please`, `${dir}/proj`);
  check('@/abs/file under it is attached', r.files.length === 1 && r.files[0].path === note && r.files[0].content === 'outside text\n' && !r.missing.length, JSON.stringify(r));
  r = extractFileRefs(`the log says ${note} failed`, `${dir}/proj`);
  check('without @ it is not', !r.files.length, JSON.stringify(r.files));
  r = extractFileRefs(`see @${dir}/other/../proj-x/a.md`, `${dir}/proj`);
  check('.. is refused', !r.files.length && r.missing.length === 1, r.missing);
  process.env.HOME = `${dir}/other`;
  r = extractFileRefs('see @~/note.md', `${dir}/proj`);
  check('@~/file', r.files.length === 1 && r.files[0].path === note, JSON.stringify(r));
  writeFileSync(`${dir}/proj/in.md`, 'in\n');
  r = extractFileRefs(`see @${dir}/proj/in.md`, `${dir}/proj`);
  check('an absolute path inside the root is its relative name', r.files.length === 1 && r.files[0].path === 'in.md', JSON.stringify(r));

  [process.env.XDG_CONFIG_HOME, process.env.HOME] = [saved[0] ?? `${saved[1]}/.config`, saved[1]];
  rmSync(dir, { recursive: true, force: true });
}
