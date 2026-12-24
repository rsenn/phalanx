/* match-args: which completion candidates fit the typed argument.
 *
 * ```js
 * matchArgs(['kilo/qwen3', 'groq/llama'], 'qwen');    // ['kilo/qwen3']
 * matchArgs(['worker=kilo/qwen3'], 'worker=QWE');     // ['worker=kilo/qwen3']
 * ```
 *
 *   string[]  names  whole words, a `worker=` or `a,b,` head included
 *   string    word   the typed word
 *
 *   returns  the first non-empty of: names that start with the word; then,
 *            ignoring case, with the text after the last `=` or `,` at the
 *            start of the name, after its `/`, anywhere in it
 */
export function matchArgs(names, word) {
  const exact = names.filter(n => n.startsWith(word));
  if(exact.length) return exact;

  const head = word.slice(0, Math.max(word.lastIndexOf('='), word.lastIndexOf(',')) + 1);
  const tail = word.slice(head.length).toLowerCase();
  if(!tail) return [];

  const rest = names.filter(n => n.startsWith(head)).map(n => [n, n.slice(head.length).toLowerCase()]);
  for(const fits of [r => r.startsWith(tail), r => r.slice(r.indexOf('/') + 1).startsWith(tail), r => r.includes(tail)]) {
    const hit = rest.filter(([, r]) => fits(r)).map(([n]) => n);
    if(hit.length) return hit;
  }

  return [];
}
