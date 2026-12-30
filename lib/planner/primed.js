/* primed: whether a web chat already holds the planner's rules
 *
 * ```js
 * await chatPrimed({ bridgeUrl, site: 'qwen', chat: 'https://chat.qwen.ai/c/be5…' });
 * // true: send the goal alone
 * ```
 */

/* the first sentence of primingText() in protocol.js */
export const RULES_START = 'You are the planner for a coding harness.';

export const primedIn = items => items.some(i => i.role === 'user' && (i.content ?? []).some(part => part.text?.includes(RULES_START)));

async function getJson(url) {
  const r = await fetch(url);

  return r.status === 200 ? r.json() : null;
}

/* the site's id of a chat given as its URL or id */
export const chatId = chat => (/^https?:/.test(chat) ? chat.split(/[?#]/)[0].split('/').filter(Boolean).pop() : chat);

/* reads the chat's history through chat-bridge
 *
 *   string    bridgeUrl  chat-bridge, with or without /v1
 *   string    site       qwen, gemini, ...
 *   string    chat       its URL or id
 *   function  get        url -> parsed JSON or null
 *
 *   returns  false also when the history cannot be read
 */
export async function chatPrimed({ bridgeUrl, site, chat, get = getJson }) {
  const base = `${bridgeUrl.replace(/\/v1\/?$/, '')}/v1/conversations`,
    id = chatId(chat);

  try {
    const conv = await get(`${base}/${encodeURIComponent(id)}?model=${site}`);
    if(!conv) return false;

    return primedIn((await get(`${base}/${conv.id}/items`))?.data ?? []);
  } catch(e) {
    return false;
  }
}
