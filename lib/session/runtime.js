/**
 * runtime: the live objects of the running session, for the slash commands.
 *
 * ```js
 * // repl.js, once, in main (lazy: a name declared later in main is fine):
 * expose({ tui: [() => tui, v => (tui = v)], opts: [() => opts] });
 *
 * // lib/commands/*.js:
 * import { runtime } from '../session/runtime.js';
 * const { opts } = runtime;      // read once
 * runtime.tui = null;            // a name with a setter is assigned through it
 * ```
 *
 *   object  table  name -> [getter] or [getter, setter]
 *
 * Every property is read through its getter, so it always shows the current value of the variable in `repl.js`. The
 * table there shrinks as the things it names move into `lib/` (a command imports them then): an empty table is the goal.
 */
export const runtime = {};

export function expose(table) {
  for(const [name, [get, set]] of Object.entries(table)) Object.defineProperty(runtime, name, { get, ...(set ? { set } : {}), enumerable: true, configurable: true });
}
