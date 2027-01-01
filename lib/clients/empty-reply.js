/* replies with no text and no tool call: said why, then asked once more.
 *
 * the finish reason, the token counts and the thinking are all there is to
 * tell why, so they go into the note and into the error
 */
import { emptyReplyNote } from '../session/usage-stats.js';
import { assistantMessage } from '../data/message.js';

const PREFILL = '- ';
const TAIL = 200;
const HIDDEN_TOKENS = 16;

export const isEmptyReply = r => !r?.content?.trim() && !r?.toolCalls?.length;

/* the note for an empty reply, with the end of its thinking when it sent any */
export function describeEmpty(result) {
  const thought = (result?.reasoning ?? '').trim().replace(/\s+/g, ' ');
  const note = emptyReplyNote(result) ?? 'the model returned no text';

  return thought ? `${note}; ${thought.length} chars of thinking, ending: ...${thought.slice(-TAIL)}` : note;
}

export class EmptyReplyError extends Error {
  constructor(result) {
    super(describeEmpty(result));
    this.name = 'EmptyReplyError';
    this.reasoning = result?.reasoning;
    this.finish = result?.meta?.finish;
    this.usage = result?.meta?.usage;
  }
}

export const EMPTY_NUDGE_START = '(your last reply was empty';

/* a call written as text that could not be read: what stays in the history
   instead of it, what the model is told, and how often per turn */
export const BROKEN_CALL_NOTE = '(a tool call that could not be read)';
export const BROKEN_CALL_NUDGE = '(your last tool call could not be read, nothing ran. Write exactly one call and nothing after it: <tool_call>{"name": "TOOL", "arguments": {"ARG": "value"}}</tool_call>)';
export const BROKEN_CALL_ASKS = 2;

/* what a turn sends back to a model that returned nothing */
export function emptyNudge(result) {
  const advice = result?.meta?.finish === 'length' ? 'keep the thinking short, then ' : '';

  return `${EMPTY_NUDGE_START}, finish reason ${result?.meta?.finish ?? 'not given'}: ${advice}answer in text or call a tool)`;
}

/* askForText: a reply that has text or a tool call.
 *
 * ```js
 * const res = await askForText(m => client.chatStream(m, opts, () => {}), messages, { prefill: true, onNote });
 * ```
 *
 *   Function  ask       sends the messages, resolves to the reply
 *   Array     messages  what to send
 *   boolean   prefill   the server continues a last assistant message
 *   Function  onNote    gets the line that says why it asks again
 *
 *   returns  the reply; `content` includes the prefill when one was used
 *   throws   EmptyReplyError when the second reply is empty too
 *
 * a reasoning model that spends tokens on thinking answers when its reply
 * is already begun, so that is the second try where the server allows it
 */
export async function askForText(ask, messages, { prefill = false, onNote = () => {} } = {}) {
  const first = await ask(messages);
  if(!isEmptyReply(first)) return first;

  /* tokens spent with nothing to show is hidden thinking, whatever the finish */
  const spent = first.meta?.usage?.completion > HIDDEN_TOKENS;
  const begun = prefill && (first.meta?.finish === 'length' || !!first.reasoning || spent);
  onNote(`${describeEmpty(first)} - asking again${begun ? ' with the answer begun' : ''}`);

  const next = await ask(begun ? [...messages, assistantMessage(PREFILL)] : messages);
  if(isEmptyReply(next)) throw new EmptyReplyError(next);

  return begun && !next.toolCalls?.length ? { ...next, content: PREFILL + next.content } : next;
}
