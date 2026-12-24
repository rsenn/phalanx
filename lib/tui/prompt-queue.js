/**
 * prompt-queue: pure helpers of /queue (list, flush, pick) and their notices.
 *
 * parseQueueArg('pick 2')            // { op: 'pick', n: 2 }
 * pickAt(['a', 'b', 'c'], 2)         // { picked: 'b', rest: ['a', 'c'] }
 * formatQueue(['fix x', 'run tests'])  // 'queued prompts (2):\n  1. fix x\n  2. run tests'
 */

import { isCount, parseCount } from '../count-arg.js';

export const EMPTY = 'queue is empty';

/** the sub-command of `/queue ARG`: { op: 'list'|'clear'|'flush'|'next'|'drop'|'pick'|'usage', n? } */
export function parseQueueArg(arg = '') {
  const a = String(arg).trim();
  if(a === '' || a === 'list') return { op: 'list' };
  if(a === 'clear' || a === 'flush' || a === 'next') return { op: a };
  const m = /^(drop|pick)\s+(\S+)$/.exec(a);
  return m && isCount(m[2]) ? { op: m[1], n: parseCount(m[2]) } : { op: 'usage' };
}

/** item `n` (1-based) and the rest in order; null when n is not an integer in 1..length. Does not change `queue`. */
export function pickAt(queue, n) {
  if(!Number.isInteger(n) || n < 1 || n > queue.length) return null;
  return { picked: queue[n - 1], rest: queue.filter((_, i) => i !== n - 1) };
}

/** the text of `/queue list`; long prompts are cut at `max` characters */
export function formatQueue(queue, max = 100) {
  if(!queue.length) return '(no prompts queued)';
  const cut = t => (t.length > max ? `${t.slice(0, max - 1)}…` : t);
  return [`queued prompts (${queue.length}):`, ...queue.map((t, i) => `  ${i + 1}. ${cut(t)}`)].join('\n');
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const flushNotice = n => `queue flushed: sent ${plural(n, 'prompt')}`;
export const pickNotice = (n, left) => `picked prompt ${n}: sent; ${left} still queued`;
export const chordNotice = n => `sent ${plural(n, 'queued prompt')} (Ctrl-X Ctrl-S)`;