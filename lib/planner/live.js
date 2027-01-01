/* live: the chat of an agent with `live=on` is looked at between runs, and
 * what asks for something there is queued as a command
 *
 * ```js
 * const live = createLive({ idle, due, queue, sleep });
 * live.set(true);   // looks until live.set(false)
 * ```
 */
export const LIVE_MS = 5000;

/* the watch of one agent.
 *
 *   function  idle   () -> nothing of the session or the agent runs
 *   function  due    () -> the chat's cursor when a reply there asks for
 *                    something, else null
 *   function  queue  () -> queues the command that runs those replies
 *   function  sleep  ms -> resolves after them
 *
 * a cursor is queued once; one that cannot be read is tried again
 */
export function createLive({ idle, due, queue, sleep, every = LIVE_MS }) {
  let on = false,
    loop = 0,
    queued = null;

  async function run(mine) {
    while(on && mine === loop) {
      await sleep(every);
      if(!on || mine !== loop || !idle()) continue;

      try {
        const cursor = await due();

        if(cursor === null || cursor === queued || !on || !idle()) continue;
        queued = cursor;
        queue();
      } catch(e) {
        /* the bridge is away: the next look tries again */
      }
    }
  }

  return {
    get on() {
      return on;
    },
    set(value) {
      if(on === !!value) return;
      on = !!value;
      queued = null;
      if(on) run(++loop);
    },
  };
}
