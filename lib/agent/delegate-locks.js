/**
 * DelegateLocks: which files a running sub-agent has written, so two
 * delegated tasks never edit the same file. Reading takes no lock.
 *
 * ```js
 * const locks = new DelegateLocks();
 * locks.take('a1', 'lib/x.js');     // null, a1 owns it
 * locks.take('a2', './lib//x.js');  // { id: 'a1', path: 'lib/x.js' }
 * locks.release('a1');
 * ```
 */

/** `./lib//a.js` -> `lib/a.js`; `lib/../x` -> `x` */
export function lockPath(p) {
  const parts = [];
  for(const s of String(p ?? '').split('/')) {
    if(s === '..') parts.pop();
    else if(s && s !== '.') parts.push(s);
  }

  return parts.join('/');
}

export class DelegateLocks {
  #held = new Map(); /* id -> [path] */

  /**
   * Takes one file for `id`, which is about to write it.
   *
   *   returns  null when it is id's now, else { id, path } of the holder
   */
  take(id, path) {
    const mine = lockPath(path);

    for(const [other, held] of this.#held) if(other !== id && held.includes(mine)) return { id: other, path: mine };

    const held = this.#held.get(id) ?? [];
    if(!held.includes(mine)) this.#held.set(id, [...held, mine]);
    return null;
  }

  release(id) {
    this.#held.delete(id);
  }

  /** the lock holders, for a list of running agents */
  list() {
    return [...this.#held].map(([id, paths]) => ({ id, paths }));
  }
}
