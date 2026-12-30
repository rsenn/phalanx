/* site-chat: delete a web chat on its site, through chat-bridge
 *
 * ```js
 * await deleteSiteChat({ bridgeUrl, site: 'gemini', chat: 'be5…' });
 * // { deleted: false, why: 'delete_unsupported: ...' }
 * ```
 *
 * it cannot be undone: the caller asks the user first
 */

/*   string    bridgeUrl  chat-bridge, with or without /v1
 *   string    site       gemini, deepseek, ...
 *   string    chat       the chat's id in its address
 *   function  request    fetch
 *
 *   returns  { deleted, why }; `why` is chat-bridge's refusal
 */
export async function deleteSiteChat({ bridgeUrl, site, chat, request = fetch }) {
  const base = `${bridgeUrl.replace(/\/v1\/?$/, '')}/v1/conversations`;
  const answer = async (url, how) => {
    const r = await request(url, how),
      body = await r.json().catch(() => null);

    if(r.status !== 200) throw new Error(`${body?.error?.code ?? r.status}: ${body?.error?.message ?? ''}`);
    return body;
  };

  try {
    const conv = await answer(`${base}/${encodeURIComponent(chat)}?model=${site}`),
      r = await answer(`${base}/${conv.id}/chat?confirm=${encodeURIComponent(chat)}`, { method: 'DELETE' });

    return { deleted: !!r.deleted, why: r.deleted ? '' : 'not deleted' };
  } catch(e) {
    return { deleted: false, why: e.message };
  }
}
