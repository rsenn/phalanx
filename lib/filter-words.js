/**
 * filter-words: the parts a "which ones" text has in common, shared by the
 * model selector and the context selector
 *
 * ```js
 * splitAtFilters(['a,', 'b', '-tools'], /^[+-]./); // { body: ['a,', 'b'], filters: ['-tools'] }
 * commaList("a, 'b c',a"); // ['a', 'b c']
 * signed(['code', 'diff'], '-c'); // ['-code']
 * ```
 */

/* "x" or 'x' without its quotes, anything else as it is */
export const unquoted = s => s.replace(/^(["'])(.*)\1$/, '$2');

/* the words up to the first filter word, and the rest */
export function splitAtFilters(words, isFilter) {
  const first = words.findIndex(w => isFilter.test(w));
  return first < 0 ? { body: words, filters: [] } : { body: words.slice(0, first), filters: words.slice(first) };
}

/* the entries of a comma list, unquoted and without duplicates */
export const commaList = s => [...new Set(s.split(',').map(x => unquoted(x.trim()).trim()).filter(Boolean))];

/* completion of a `+name` or `-name` filter: the names with the sign of
 * `word`, narrowed to what it starts; [] for a word with no sign */
export const signed = (names, word) => (/^[+-]/.test(word) ? names.map(n => word[0] + n).filter(w => w.startsWith(word)) : []);
