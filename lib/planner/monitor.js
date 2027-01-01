/* createMonitor: what a monitoring planner is sent, and what becomes of its
 * answer.
 *
 * ```js
 * const m = createMonitor({ id: 'agent-1', collect, confirm, send, act, every, ui });
 * await m.report();          // a turn ended: queue it, send in the background
 * const steer = await m.round(); // a tool round ended: advice for it, or ''
 * await m.drain();           // until nothing is in flight
 * ```
 *
 *   function  collect  () -> { text, typed }: the unsent turns, '' for none;
 *                      typed: they hold a prompt the user wrote
 *   function  confirm  async text -> send it?
 *   function  send     async text -> the planner's answer, null on failure
 *   function  act      () -> 'show' | 'ask' | 'auto'
 *   function  every    () -> tool rounds between reports, 0: turns only
 *   function  judge    (answer, { pending }) -> the line for the agent or '',
 *                      in place of the "ok" rule (lib/planner/rolling.js)
 *   object    ui       ok(n), advice(text), propose(line), submit(line),
 *                      turnRuns(), capped(), failed(error)
 */
export const MAX_AUTO = 3;

const fine = answer => /^\W*ok(ay)?\W*$/i.test(answer);

export function createMonitor({ id, collect, confirm, send, act, every, judge, ui }) {
  const pending = [];
  let inflight = null,
    count = 0, /* reports sent */
    rounds = 0,
    auto = 0, /* advice sent since the user typed */
    steer = '';

  /* the line an answer has for the agent, '' for none */
  function advised(answer) {
    if(judge) return judge(answer, { pending: pending.length });
    if(fine(answer)) return ui.ok(count), '';
    ui.advice(answer);
    return `[monitor ${id}] ${answer.replace(/\s*\n\s*/g, ' ').trim()}`;
  }

  function deliver(answer) {
    const line = advised(answer);

    if(!line || act() === 'show') return;
    if(act() === 'auto') {
      if(auto < MAX_AUTO) {
        auto++;
        if(ui.turnRuns()) steer = line;
        else ui.submit(line);
        return;
      }
      ui.capped();
    }
    ui.propose(line);
  }

  async function pump() {
    while(pending.length) {
      try {
        const answer = await send(pending.splice(0).join('\n\n'));

        count++;
        if(answer?.trim()) deliver(answer.trim());
      } catch(e) {
        ui.failed(e);
      }
    }
    inflight = null;
  }

  async function report() {
    rounds = 0;

    const { text, typed } = await collect();

    if(typed) auto = 0;
    if(!text || !(await confirm(text))) return;
    pending.push(text);
    inflight ??= pump();
  }

  return {
    report,
    async round() {
      const n = every();

      if(n && ++rounds >= n) await report();

      const out = steer;

      steer = '';
      return out;
    },
    /* a report made by the caller: what was missed */
    async recap(text) {
      if(!text || !(await confirm(text))) return false;
      pending.push(text);
      inflight ??= pump();
      return true;
    },
    /* advice the turn ended without: it becomes the next prompt */
    flush() {
      if(steer) ui.submit(steer);
      steer = '';
    },
    get busy() {
      return !!inflight;
    },
    async drain() {
      await inflight;
    },
    drop() {
      pending.length = 0;
      steer = '';
    },
  };
}
