/**
 * prompt-queue: the helpers of /queue and their notices, and PromptQueue.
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
/* PromptQueue: the prompts waiting behind the running one.
 *
 * ```js
 * const q = new PromptQueue({ busy, interrupt, run, changed });
 * q.push('run tests');   // waits
 * q.flush();             // busy() ? interrupt() : run it now
 * ```
 *
 *   function  busy       true while a request runs
 *   function  interrupt  cancels it, so that the queue goes on
 *   function  run        starts a line
 *   function  changed    the queue has another content
 *
 * A watched line's `tell('dropped')` is called when it leaves without being
 * run.
 */
export class PromptQueue {
  #items = [];
  #watched = []; // queued lines whose sender wants to know their fate: { line, tell }
  #host;

  constructor(host) {
    this.#host = host;
  }

  /** the waiting prompts, oldest first */
  get items() {
    return [...this.#items];
  }

  get length() {
    return this.#items.length;
  }

  push(line) {
    this.#items.push(line);
  }

  unshift(line) {
    this.#items.unshift(line);
  }

  shift() {
    return this.#items.shift();
  }

  pop() {
    return this.#items.pop();
  }

  watch(line, tell) {
    this.#watched.push({ line, tell });
  }

  /* the line is run now: its watcher's `tell`, undefined without one */
  take(line) {
    const i = this.#watched.findIndex(w => w.line === line);

    if(i >= 0) return this.#watched.splice(i, 1)[0].tell;
  }

  /** removes the pending prompt number `n` (1-based), returns it or undefined */
  drop(n) {
    const [gone] = this.#items.splice(n - 1, 1);
    if(gone !== undefined) this.changed();
    return gone;
  }

  clear() {
    const n = this.#items.length;
    this.#items.length = 0;
    if(n) this.changed();
    return n;
  }

  /** interrupts the running request; the queue then runs in order. Returns how many prompts will be sent. */
  flush() {
    const n = this.#items.length;
    if(!n) return 0;
    if(this.#host.busy()) this.#host.interrupt();
    else {
      this.#host.run(this.#items.shift());
      this.changed();
    }
    return n;
  }

  /** prompt `n` (1-based) goes first and a running request is interrupted for it; returns it, undefined for a bad n */
  pick(n) {
    const r = pickAt(this.#items, n);
    if(!r) return undefined;
    this.#items = [r.picked, ...r.rest];
    if(this.#host.busy()) this.#host.interrupt();
    else this.#host.run(this.#items.shift());
    this.changed();
    return r.picked;
  }

  /** puts prompts saved with a session back: they run one after the other, the first at once when nothing runs */
  restore(list) {
    for(const line of list) {
      if(this.#host.busy()) this.#items.push(line);
      else this.#host.run(line);
    }

    this.changed();
  }

  changed() {
    if(this.#watched.length) queueMicrotask(() => this.#checkWatched());
    this.#host.changed();
  }

  /* a watched line that left the queue without being run was dropped. A
     microtask later: a line is taken off the queue before it is run */
  #checkWatched() {
    const left = [...this.#items];
    this.#watched = this.#watched.filter(({ line, tell }) => {
      const i = left.indexOf(line);
      if(i < 0) return void tell('dropped');
      left.splice(i, 1);
      return true;
    });
  }
}
