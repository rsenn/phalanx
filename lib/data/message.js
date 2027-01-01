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

export const hasToolCalls = m => (m?.toolCalls?.length ?? 0) > 0;

/* a tool call or its result */
export const isToolMessage = m => isToolResult(m) || hasToolCalls(m);

/* the call a result answers; a provider's copy spells it tool_call_id */
export const toolCallIdOf = m => m?.toolCallId ?? m?.tool_call_id;
