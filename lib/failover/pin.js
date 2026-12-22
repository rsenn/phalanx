/* a model chosen by name stays the session's model: failover moves a
 * turn off it, the next turn starts on it again.
 *
 *   pinModel(opts, 'gemini-flash')           // /model gemini-flash
 *   noteDisplaced(opts, 'gemini-flash', 'qwen')  // a round ended on qwen
 *   pinRestore(opts)                         // 'gemini-flash' | null
 */

/** the user chose `name` by name: it is the pin, nothing displaced it yet */
export const pinModel = (opts, name) => {
  opts.pin = { model: name, displacedTo: null };
};

/** a round started on `from` and ended on `to`; only a move off the pin (or off where it went) counts */
export function noteDisplaced(opts, from, to) {
  const p = opts.pin;
  if(!p || !to || to === from) return;
  p.displacedTo = from === p.model || from === p.displacedTo ? to : null;
}

/** the pinned model when failover moved the session off it and the user did not switch since, else null */
export const pinRestore = opts => {
  const p = opts.pin;
  return p?.displacedTo && opts.model === p.displacedTo && opts.model !== p.model ? p.model : null;
};
