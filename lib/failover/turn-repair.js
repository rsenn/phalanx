/* turn-repair.js: what a conversation looks like after a turn died half way (an error in a later round of the
   tool loop). Dropping the whole turn is right when nothing happened; once files were written or commands ran,
   the model must still know it, so the finished rounds stay and only a round with unanswered tool calls goes. */

import { assistantMessage, isAssistant, isToolResult, hasToolCalls, toolCallsOf } from '../data/message.js';

/**
 * @param {object[]} messages  the conversation, edited in place
 * @param {object} turnMsg     the user message that began the turn
 * @param {{sideEffects: boolean, reason: string}} o
 * @returns {'gone'|'dropped'|'kept'} gone: the turn was already folded away, dropped: whole turn removed,
 *   kept: finished rounds stay (an unanswered one trimmed) and an assistant note closes the turn
 */
export function repairTurn(messages, turnMsg, { sideEffects, reason }) {
  const start = messages.indexOf(turnMsg);
  if(start < 0) return 'gone';

  /* the first assistant round whose tool calls are not all answered by the tool messages right after it */
  let cut = messages.length;
  for(let i = start + 1; i < messages.length; i++) {
    const m = messages[i];
    if(!isAssistant(m) || !hasToolCalls(m)) continue;
    let answered = 0;
    while(isToolResult(messages[i + 1 + answered])) answered++;
    if(answered < toolCallsOf(m).length) {
      cut = i;
      break;
    }
  }
  messages.length = cut;

  const kept = messages.slice(start + 1).some(m => isToolResult(m));
  if(!sideEffects || !kept) {
    messages.length = start;
    return 'dropped';
  }

  messages.push(assistantMessage(`(the turn was interrupted: ${String(reason).split('\n')[0].slice(0, 200)}. The tool calls above did run and their changes stand.)`));
  return 'kept';
}

/** drops the turn that began with `turnMsg` (an aborted or failed one); a no-op when compaction already folded it away */
export function rollbackTurn(messages, turnMsg) {
  const i = messages.indexOf(turnMsg);
  if(i >= 0) messages.length = i;
}
