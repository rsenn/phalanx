/* dashboard-token: the gateway dashboard's session tokens phalanxd may use.
 *
 * ```js
 * dashboardTokens('http://localhost:3001');   // ['<env>', '<cached>']
 * ```
 *
 * a token lasts 30 days, so the one in phalanxd's env/ runs out; the
 * sessions keep a newer one, read from the browser, in
 * providers/freellm.json (lib/session/provider-files.js)
 */
import fs from "fs";

const cached = () => `${process.env.XDG_CACHE_HOME || `${process.env.HOME}/.cache`}/phalanx/providers/freellm.json`;

/* the tokens to try for `origin`, the configured one first */
export function dashboardTokens(origin, { env = process.env.FREELLMAPI_DASHBOARD_TOKEN, file = cached() } = {}) {
  let kept;

  try {
    kept = JSON.parse(fs.readFileSync(file, "utf-8"))[origin]?.token;
  } catch(e) {}

  return [...new Set([env, kept].filter(Boolean))];
}

/* GET `url` with each token until one is not refused; the last answer */
export async function fetchWithTokens(url, tokens, get = fetch) {
  let r;

  for(const t of tokens.length ? tokens : [null]) {
    r = await get(url, { headers: t ? { authorization: `Bearer ${t}` } : {} });
    if(r.status !== 401 && r.status !== 403) break;
  }

  return r;
}
