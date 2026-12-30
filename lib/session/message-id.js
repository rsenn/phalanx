/**
 * message-id: a stable number and a time on every message of a conversation
 *
 * ```js
 * const msgs = [{ role: 'system', content: '' }, { role: 'user', content: 'hi' }];
 * stampMessages(msgs); // each gets .id (0, 1) and .at (ms)
 * msgs.splice(0, 1); // the other keeps id 1, the next message gets 2
 * ```
 */

/* per list, the next number: a removed message's number is not given again */
const nextIds = new WeakMap();

/* give every message without one an id, and a time when `at` is set; the
 * same list comes back.
 *
 *   object[]     messages  the conversation, changed in place
 *   number|null  at        time of the new ones; null: no time (a loaded
 *                          session, whose times are unknown)
 */
export function stampMessages(messages, { at = Date.now() } = {}) {
  let next = nextIds.get(messages) ?? 0;
  for(const m of messages) if(Number.isInteger(m.id) && m.id >= next) next = m.id + 1;

  const seen = new Set();

  for(const m of messages) {
    /* a copied message carries the number of its original */
    if(!Number.isInteger(m.id) || seen.has(m.id)) {
      m.id = next++;
      if(at !== null) m.at ??= at;
    }

    seen.add(m.id);
  }

  nextIds.set(messages, next);
  return messages;
}
