/* test-line-diff.js: what an edit changes, line by line */
import { diffHunks, lineDiff } from '../lib/tui/line-diff.js';

const eq = (got, want) => {
  if(JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};
const signs = (a, b) => lineDiff(a, b).map(([s, t]) => s + t);

eq(signs('a\nb\nc', 'a\nB\nc'), [' a', '-b', '+B', ' c']);
eq(signs('a\nc', 'a\nb\nc'), [' a', '+b', ' c']);
eq(signs('a\nb\nc\nd', 'b\nx\nd'), ['-a', ' b', '-c', '+x', ' d']);
eq(signs('a', 'a'), [' a']);

/* changes far apart: two hunks, one null between, none at the ends */
const old = [...'0123456789abc'].join('\n');
const hunks = diffHunks(lineDiff(old, old.replace('2', 'x').replace('9', 'y')), 1);
eq(hunks.map(r => (r ? r[0] + r[1] : null)), [' 1', '-2', '+x', ' 3', null, ' 8', '-9', '+y', ' a']);
eq(diffHunks(lineDiff('a', 'a')), []);

console.log('6 tests succeeded.');
