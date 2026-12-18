/* request headers a freellmapi gateway reads.
 *
 *   string   sid      sticky routing id (x-session-id)
 *   boolean  freellm  a real freellmapi, not a chat-bridge
 *   object   env      PHALANX_FREELLM_CACHE=off|0|false turns the cache off
 *
 *   returns  headers object; the cache is on unless the env says off
 */
export function gatewayHeadersFor(sid, freellm, env = {}) {
  if(!freellm) return { 'x-session-id': sid };
  const off = /^(off|0|false|no)$/i.test(String(env.PHALANX_FREELLM_CACHE ?? ''));
  return { 'x-session-id': sid, 'x-freellm-task-type': 'code', ...(off ? {} : { 'x-freellm-cache': 'on' }) };
}
