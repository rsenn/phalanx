/* ask-answer: turn what an operator typed into the reply of an open prompt.
 *
 * ```js
 * resolveAnswer(askOpen, '1')                   // { choice: 1 }
 * resolveAnswer(askOpen, 'yes, this')           // { choice: 0 }
 * resolveAnswer(askOpen, 'maybe')               // { error: 'no option matches ...' }
 * ```
 *
 *   object  ask   an ask_open event ({ kind, options })
 *   string  text  an index (0-based), or an option text: exact, else
 *                 a prefix, case-insensitive, unique
 *
 *   returns  { choice } | { text } (kind 'ask') | { error }
 */
export function resolveAnswer(ask, text) {
  const t = String(text ?? '').trim();

  if(ask.kind === 'ask') return { text: t };

  const options = ask.options ?? [];
  const list = options.map((o, i) => `${i}=${o}`).join(' | ');

  if(/^\d+$/.test(t)) return +t < options.length ? { choice: +t } : { error: `choice must be 0-${options.length - 1} (${list})` };

  const low = t.toLowerCase();
  const exact = options.flatMap((o, i) => (o.toLowerCase() === low ? [i] : []));
  const hits = exact.length ? exact : options.flatMap((o, i) => (low && o.toLowerCase().startsWith(low) ? [i] : []));

  if(hits.length === 1) return { choice: hits[0] };

  return { error: `${hits.length ? 'several options match' : 'no option matches'} "${t}" (${list})` };
}
