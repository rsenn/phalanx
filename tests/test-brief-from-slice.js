/* test-brief-from-slice.js: S2 — big files are sliced into sequential chunks
   and condensed across their length, not truncated at a hard 40000-char cut.
   Tests the slice helper directly (pure, no network, no real Ollama): the
   briefFrom() loop drives `each` (from size) and feeds each chunk to condense.
 */
import { sliceForCondense } from '../lib/project/brief-from.js';

const check = (what, ok) => {
  if(!ok) throw new Error(`test-brief-from-slice: ${what}`);
};

/* (a) a small file returns one chunk, unchanged (briefFrom keeps `full` whole when <= each*1.3) */
{
  const small = 'a'.repeat(600);
  const chunks = sliceForCondense(small, 600);
  check('(a) one chunk for a small file', chunks.length === 1);
  check('(a) the single chunk is the whole file', chunks[0] === small);
}

/* (b) a file larger than each*1.3 is split into >=2 chunks, each <= each*1.3 */
{
  const each = 1000;
  const size = Math.max(1, Math.round(each * 1.3)); /* 1300 */
  const big = 'x'.repeat(3000); /* > 1300 */
  const chunks = sliceForCondense(big, each);
  check('(b) at least two chunks', chunks.length >= 2);
  check('(b) each chunk is at most each*1.3', chunks.every(c => c.length <= size));
}

/* (c) the joined chunks preserve order and do not drop the tail */
{
  const each = 1000;
  const big = Array.from({ length: 3000 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
  const chunks = sliceForCondense(big, each);
  check('(c) concatenation equals the original', chunks.join('') === big);
  check('(c) the tail (last chunk) is kept', chunks[chunks.length - 1].length > 0);
}

/* (d) the safety cap: briefFrom reads at most READ_CHARS per file; the slice
   helper slices whatever it is given, so a huge source never overruns once the
   loader has capped it. Here we assert the helper handles a string far beyond
   READ_CHARS without error or dropped bytes. */
{
  const big = 'y'.repeat(250000 + 20000); /* beyond READ_CHARS */
  const chunks = sliceForCondense(big, 1000);
  check('(d) huge source still slices without error', chunks.length > 1);
  check('(d) no bytes dropped past the cap', chunks.join('') === big);
}

console.log('test-brief-from-slice: ok');
