/* line-diff: what an edit changes, line by line
 *
 *   lineDiff('a\nb\nc', 'a\nB\nc')
 *   // [[' ', 'a', 0, 0], ['-', 'b', 1], ['+', 'B', , 1], [' ', 'c', 2, 2]]
 *
 *   string  a, b  the text before and after
 *
 *   returns  [sign, line, index in a, index in b] per line
 */

/* past this many line pairs, the changed middle is all removed, then added */
const MAX_PAIRS = 1e6;

export function lineDiff(a, b) {
  const x = String(a ?? '').split('\n'),
    y = String(b ?? '').split('\n');
  let head = 0,
    tail = 0;

  while(head < x.length && head < y.length && x[head] === y[head]) head++;
  while(tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;

  const n = x.length - head - tail,
    m = y.length - head - tail;
  /* len[i][j]: lines in common from x[head + i] and y[head + j] on */
  const len = n * m <= MAX_PAIRS ? Array.from({ length: n + 1 }, () => new Int32Array(m + 1)) : null;

  if(len) for(let i = n - 1; i >= 0; i--) for(let j = m - 1; j >= 0; j--) len[i][j] = x[head + i] === y[head + j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);

  const rows = [];
  const same = (i, j) => rows.push([' ', x[i], i, j]);

  for(let i = 0; i < head; i++) same(i, i);

  let i = 0,
    j = 0;
  while(i < n || j < m) {
    if(len && i < n && j < m && x[head + i] === y[head + j]) same(head + i++, head + j++);
    else if(i < n && (j >= m || !len || len[i + 1][j] >= len[i][j + 1])) rows.push(['-', x[head + i], head + i++, undefined]);
    else rows.push(['+', y[head + j], undefined, head + j++]);
  }

  for(let k = tail; k > 0; k--) same(x.length - k, y.length - k);

  return rows;
}

/* the rows within `context` of a change; a run left out between two is a null */
export function diffHunks(rows, context = 2) {
  const keep = rows.map((_, i) => rows.slice(Math.max(0, i - context), i + context + 1).some(r => r[0] !== ' '));
  const first = keep.indexOf(true),
    last = keep.lastIndexOf(true);

  return rows.flatMap((row, i) => (keep[i] ? [row] : i > first && i < last && keep[i - 1] ? [null] : []));
}
