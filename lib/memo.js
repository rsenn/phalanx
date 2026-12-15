/**
 * memo - remembers the last results of a function for a short time.
 *
 *   const lines = memoTtl(computeLines, (w, h) => [mode, w, h], 300);
 *   lines(80, 24);   // computed
 *   lines(80, 24);   // the same array again, for 300 ms
 *
 * key(...args) returns an array; two calls share a result when the arrays are equal
 * element by element (===) and the result is younger than ttl ms. The last `size`
 * results are kept. memoed.clear() forgets them (the data under it changed).
 *
 * @param {Function} fn   a function without side effects
 * @param {Function} key  (...args) => any[]
 * @param {number} ttl    ms a result stays valid
 * @param {number} size   results kept
 */
export function memoTtl(fn, key, ttl = 1500, size = 4) {
  let kept = []; /* { k: any[], at: number, value } newest last */

  const memoed = (...args) => {
    const k = key(...args);
    const now = Date.now();
    const hit = kept.find(e => now - e.at < ttl && e.k.length === k.length && e.k.every((v, i) => v === k[i]));
    if(hit) return hit.value;

    const value = fn(...args);
    kept = kept.filter(e => now - e.at < ttl);
    kept.push({ k, at: now, value });
    if(kept.length > size) kept.shift();
    return value;
  };

  memoed.clear = () => {
    kept = [];
  };

  return memoed;
}
