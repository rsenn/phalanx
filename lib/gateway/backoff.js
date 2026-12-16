/* retry back-off: the delay doubles per failure up to a cap, a success
 * clears it, a repeated reason is reported once.
 *
 * ```js
 * const b = createBackoff({ base: 120000, max: 600000 });
 * if(!b.ready(now)) return;               // too early
 * try { ...; b.ok(); } catch(e) { const r = b.fail(now, reason); if(r.report) say(r.text); }
 * ```
 */
export function createBackoff({ base = 120000, max = 600000 } = {}) {
  let tries = 0;
  let until = 0;
  let since = 0;
  let said = null;
  return {
    /* true when a new try is allowed */
    ready: now => now >= until,
    /* records a failure; returns { delay, report, tries } */
    fail(now, reason = '') {
      if(!tries) since = now;
      tries++;
      const delay = Math.min(max, base * 2 ** (tries - 1));
      until = now + delay;
      const report = reason !== said;
      said = reason;
      return { delay, report, tries };
    },
    /* a success: everything starts again */
    ok() { tries = 0; until = 0; since = 0; said = null; },
    /* null when nothing is failing, else { since, tries, until } */
    state: () => (tries ? { since, tries, until } : null),
  };
}