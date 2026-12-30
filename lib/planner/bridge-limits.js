/* bridge-limits: what chat-bridge knows about a site's limits, GET /v1/limits
 *
 * ```js
 * await siteLimits({ bridgeUrl, site: 'qwen' });
 * // { maxChars: 24000, blocked: null, resetAt: null }
 * ```
 */

async function getJson(url) {
  const r = await fetch(url);

  return r.status === 200 ? r.json() : null;
}

/* the message size and whether a send is held up
 *
 *   string    bridgeUrl  chat-bridge, with or without /v1
 *   string    site       qwen, gemini, ...
 *   function  get        url -> parsed JSON or null
 *
 *   returns  maxChars null unless the bridge learned it or the site states
 *            it: a start value only advises; also when nothing can be read
 */
export async function siteLimits({ bridgeUrl, site, get = getJson }) {
  let entry = null;

  try {
    entry = (await get(`${bridgeUrl.replace(/\/v1\/?$/, '')}/v1/limits?model=${site}`))?.data?.[0];
  } catch(e) {}

  const size = entry?.max_chars;

  return { maxChars: size && size.source !== 'start' ? size.value : null, blocked: entry?.blocked ?? null, resetAt: entry?.reset_at ?? null };
}
