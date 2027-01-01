/* message: one message of a conversation, as data (doc/32_MESSAGE.md).
 *
 * ```js
 * const m = userMessage('hi');        // { role: 'user', content: 'hi' }
 * isUser(m);                          // true
 * toolResultMessage(call, 'out');     // { role: 'tool', name, toolCallId, content }
 * ```
 *
 * a message stays a plain object: it is saved as JSON and copied with `...`.
 * pure: imports nothing
 */

const message = (role, content, extra) => ({ role, content, ...extra });

export const systemMessage = (content, extra) => message('system', content, extra);
export const userMessage = (content, extra) => message('user', content, extra);

/* `extra`: toolCalls, reasoning */
export const assistantMessage = (content, extra) => message('assistant', content, extra);

/* the answer to one tool call, `{ id, name }` */
export const toolResultMessage = (call, content, extra) => ({ role: 'tool', name: call.name, toolCallId: call.id, content, ...extra });

export const isSystem = m => m?.role === 'system';
export const isUser = m => m?.role === 'user';
export const isAssistant = m => m?.role === 'assistant';
export const isToolResult = m => m?.role === 'tool';

export const toolCall = (id, name, args = {}, extra) => ({ id, name, args, ...extra });

/* a provider's `{ id, function: { name, arguments } }` in our shape; `arguments` may be JSON */
const fromWire = c => {
  if(!c?.function) return c;

  let args = c.function.arguments ?? {};

  if(typeof args === 'string')
    try {
      args = JSON.parse(args);
    } catch {}

  return toolCall(c.id, c.function.name, args);
};

/* the calls themselves when the message is in our shape */
export const toolCallsOf = m => m?.toolCalls ?? m?.tool_calls?.map(fromWire) ?? [];

export const hasToolCalls = m => toolCallsOf(m).length > 0;

export const reasoningOf = m => m?.reasoning ?? m?.reasoning_content ?? m?.thinking ?? '';

/* a tool call or its result */
export const isToolMessage = m => isToolResult(m) || hasToolCalls(m);

/* the call a result answers; a provider's copy spells it tool_call_id */
export const toolCallIdOf = m => m?.toolCallId ?? m?.tool_call_id;

/* the call that `result` answers; the latest one, as ids can repeat */
export function callOf(messages, result) {
  const id = toolCallIdOf(result);

  for(let i = messages.length - 1; i >= 0; i--) {
    const call = toolCallsOf(messages[i]).find(c => c.id === id);

    if(call) return call;
  }

  return null;
}
