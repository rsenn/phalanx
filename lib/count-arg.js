/**
 * count-arg: the numbers typed as command arguments, with `k` (1024) and
 * `M` (1024 * 1024) units, either case.
 *
 * ```js
 * parseCount('64k');    // 65536
 * parseCount('1.5M');   // 1572864
 * parseCount('2.5');    // NaN, a count is whole
 * parseAmount('0.2');   // 0.2
 * parseAmount('x');     // NaN
 * ```
 */

const UNIT = { '': 1, k: 1024, m: 1024 * 1024 };

/* a number of zero or more; a fraction of a unit is rounded to whole */
export function parseAmount(text) {
  const m = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(String(text ?? '').trim());

  if(!m) return NaN;

  const n = +m[1] * UNIT[m[2].toLowerCase()];

  return m[2] ? Math.round(n) : n;
}

/* the same, NaN unless the result is whole */
export function parseCount(text) {
  const n = parseAmount(text);

  return Number.isInteger(n) ? n : NaN;
}

/* whether `text` is a count: `40`, `64k` */
export const isCount = text => !Number.isNaN(parseCount(text));
