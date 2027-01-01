/* rolling: a reviewer that follows the main model lap by lap; what a lap
 * tells it, how its verdict is read and what may follow without asking
 *
 * ```js
 * const text = lapMessage(3, report);                  // '» Lap 3\n\n…'
 * const v = parseLap('LAP 3: stop\nsame grep again');  // { lap: 3, verb: 'stop', … }
 * decide(v, { sent: 3, pending: 0 });                  // { do: 'stop', text: … }
 * ```
 */
export const VERBS = ['ok', 'note', 'nudge', 'stop', 'clear', 'takeover'];

/* told with the first lap */
export const ROLLING_RULES = `You follow this work lap by lap. Start each answer with one line:
LAP <number>: ok|note|nudge|stop|clear|takeover
and put what you have to say below it.

- ok: on track. note: for the user only.
- nudge: one short instruction, sent to the agent.
- stop: the work is hopeless, wastes tokens or is useless.
- clear: its context must go. takeover: you plan it instead. The user decides
  on both; say what is done, what is wrong and what stays in the working tree.`;

/* one lap's report; the rules go with the first */
export const lapMessage = (lap, report, { first = lap === 1 } = {}) => [`» Lap ${lap}`, first && ROLLING_RULES, report].filter(Boolean).join('\n\n');

const VERDICT = /^[\s>*#`-]*LAP\s+(\d+)\s*:\**\s*(ok|note|nudge|stop|clear|takeover)\b[*.:` \t—-]*(.*)$/gim;

/* the newest verdict line of a reply and what stands below it.
 *
 *   returns  { lap, verb, text }, null without a verdict line
 */
export function parseLap(reply) {
  const text = String(reply ?? ''),
    m = [...text.matchAll(VERDICT)].at(-1);

  if(!m) return null;

  const below = text.slice(m.index + m[0].length).replace(/^```\s*$/gm, '');

  return { lap: Number(m[1]), verb: m[2].toLowerCase(), text: [m[3], below].map(s => s.trim()).filter(Boolean).join('\n') };
}

/* what follows a verdict.
 *
 *   object  verdict  parseLap(), or null
 *   number  sent     the newest lap sent
 *   number  pending  reports waiting to be sent
 *
 *   returns  { do: 'none'|'show'|'nudge'|'stop'|'ask-clear'|'ask-takeover',
 *            text, why }; why says what held an action back
 */
export function decide(verdict, { sent, pending = 0 }) {
  if(!verdict) return { do: 'show' };

  const { lap, verb, text } = verdict,
    only = why => ({ do: 'show', text, why });

  if(verb === 'ok') return { do: 'none' };
  if(verb === 'note') return { do: 'show', text };
  if(verb === 'nudge') return text ? { do: 'nudge', text } : only('a nudge without an instruction');

  /* the model went on meanwhile: the reviewer judges the newer laps first */
  if(lap !== sent || pending) return only(`${verb} judged lap ${lap}, newer work is there`);
  if(verb === 'stop') return { do: 'stop', text };

  return text ? { do: `ask-${verb}`, text } : only(`${verb} without a handoff`);
}

/* the prompt a cleared main model starts again with */
export const reprompt = (task, handoff) => `${task.trim()}\n\nA first attempt was cleared. The reviewer's handoff:\n${handoff.trim()}`;
