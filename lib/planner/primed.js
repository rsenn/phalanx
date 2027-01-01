/* primed: whether a web chat already holds the planner's rules
 *
 * ```js
 * await chatPrimed({ bridgeUrl, site: 'qwen', chat: 'https://chat.qwen.ai/c/be5…' });
 * // true: send the goal alone
 * ```
 */

/* the first sentence of primingText() in protocol.js */
export const RULES_START = 'You are the planner for a coding harness.';

/* the first lines of the instructions that replace them: a review request
   and a monitor report (review-report.js) */
const OTHER = /^» (Review the changes of this session|What the main model just did)$/m;
const RULES = new RegExp(`^${RULES_START.replaceAll('.', '\\.')}`, 'm');

const textOf = content => (typeof content === 'string' ? content : (content ?? []).map(part => part.text ?? '').join('\n'));

/* whose rules the newest instructions of a chat gave.
 *
 *   object[]  items  turns, oldest first: { role, content }
 *
 *   returns  'planner', 'other', or null when no user turn gave any
 */
export function rulesInForce(items) {
  for(let i = items.length - 1; i >= 0; i--) {
    if(items[i].role !== 'user') continue;

    const text = textOf(items[i].content);

    if(RULES.test(text)) return 'planner';
    if(OTHER.test(text)) return 'other';
  }
  return null;
}

export const primedIn = items => rulesInForce(items) === 'planner';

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
