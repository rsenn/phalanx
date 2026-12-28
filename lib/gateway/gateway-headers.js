/* request headers a freellmapi gateway reads.
 *
 *   string   sid      sticky routing id (x-session-id)
 *   boolean  freellm  a real freellmapi, not a chat-bridge
 *   object   env      PHALANX_FREELLM_CACHE=off|0|false turns the cache off
 *
 *   returns  headers object; the cache is on unless the env says off,
 *            compression is off: it cuts lines out of tool results, which
 *            the harness takes as read
 */
export function gatewayHeadersFor(sid, freellm, env = {}) {
  if(!freellm) return { 'x-session-id': sid };
  const off = /^(off|0|false|no)$/i.test(String(env.PHALANX_FREELLM_CACHE ?? ''));
  return { 'x-session-id': sid, 'x-freellm-task-type': 'code', 'x-freellm-compress': 'off', ...(off ? {} : { 'x-freellm-cache': 'on' }) };
}

/* request headers of the main client behind a chat-bridge, which titles
 * the chat after x-session-name; a getter, since /name changes it
 */
export function bridgeHeaders(opts) {
  return {
    'x-session-id': opts.sessionId,
    get 'x-session-name'() {
      return opts.name;
    },
  };
}
