/**
 * press-counter: counts presses of one key inside a time window - Esc three times within 2 seconds stops a whole turn
 * (doc/17_ARCHITECTURE.md, "Interrupting").
 *
 * ```js
 * const esc = new PressCounter(3, 2000);
 * esc.press();   // false
 * esc.press();   // false
 * esc.press();   // true: the third press within 2 s; the count starts again
 * ```
 */
export class PressCounter {
  #times = [];

  /** @param {number} [count]  presses that make a hit  @param {number} [windowMs]  how recent they must be */
  constructor(count = 3, windowMs = 2000) {
    this.count = count;
    this.windowMs = windowMs;
  }

  /** @returns {boolean} true when this press is the `count`-th inside the window (the counter then starts over) */
  press(now = Date.now()) {
    this.#times = this.#times.filter(t => now - t < this.windowMs);
    this.#times.push(now);
    if(this.#times.length < this.count) return false;

    this.#times = [];
    return true;
  }

  reset() {
    this.#times = [];
  }
}

/**
 * What a Ctrl-C does while a request runs: the first press aborts the running request or tool, a second press
 * within the window stops everything (queue cleared, loops ended).
 *
 * ```js
 * const c = createInterrupt();
 * c.press();     // 'abort'
 * c.press();     // 'stop': the second press within 2 s
 * ```
 *
 * @param {number} [windowMs]  how recent the first press must be
 */
export function createInterrupt(windowMs = 2000) {
  const presses = new PressCounter(2, windowMs);

  return {
    /** @returns {'abort'|'stop'} */
    press: (now = Date.now()) => (presses.press(now) ? 'stop' : 'abort'),
    reset: () => presses.reset(),
  };
}
