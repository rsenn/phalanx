/* backlog: how many replies of a web chat the harness has handled
 *
 * ```js
 * await chatBacklog('https://chat.deepseek.com/a/chat/s/be7c');
 * // { chat: 'https://…/be7c', processed: 5, unprocessed: 1 }
 * ```
 */
import fs from "fs";

const HOSTS = { "chat.deepseek.com": "deepseek", "chat.qwen.ai": "qwen", "gemini.google.com": "gemini", "kimi.ai": "kimi", "kimi.com": "kimi", "chat.mistral.ai": "mistral", "chatgpt.com": "chatgpt", "grok.com": "grok", "openrouter.ai": "openrouter", "duck.ai": "duck", "deepai.org": "deepai" };

const env = name => globalThis.process?.env?.[name] ?? globalThis.std?.getenv?.(name);

const readJson = (path, read) => {
  try {
    return JSON.parse(read(path)) ?? {};
  } catch {
    return {};
  }
};

/* a chat's address -> { site, id }, null for any other */
export function chatRef(url) {
  try {
    const u = new URL(url),
      site = HOSTS[u.hostname.replace(/^www\./, "")],
      id = u.pathname.replace(/\/+$/, "").split("/").pop();

    return site && id ? { site, id } : null;
  } catch {
    return null;
  }
}

const getJson = async url => {
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });

  return res.ok ? res.json() : null;
};

/* the counts of the chat at `url`.
 *
 *   string  url  the chat's address
 *   object  io   { get, read } in place of fetch and the file system
 *
 *   returns  { chat, processed, unprocessed }, null when there is no kept
 *            cursor or the bridge does not answer
 */
export async function chatBacklog(url, { get = getJson, read = p => fs.readFileSync(p, "utf8") } = {}) {
  const ref = chatRef(url);

  if(!ref) return null;

  const config = `${env("XDG_CONFIG_HOME") || `${env("HOME")}/.config`}/phalanx`,
    kept = /^c_(\d+)$/.exec(readJson(`${config}/planner/cursors.json`, read)[`${ref.site}/${ref.id}`] ?? "");

  if(!kept) return null;

  const port = readJson(`${env("HOME")}/.cache/chat-bridge/serve.json`, read).port ?? 8089,
    bridge = (env("PHALANX_BRIDGE_URL") || `http://127.0.0.1:${port}`).replace(/\/v1\/?$/, ""),
    watch = `${bridge}/v1/conversations/${encodeURIComponent(ref.id)}/watch?model=${ref.site}&wait=0&scroll=0`;
  let cursor = "c_0",
    processed = 0,
    unprocessed = 0;

  try {
    for(;;) {
      const page = await get(`${watch}&after=${cursor}`);

      if(!page) return null;
      for(const t of page.data) if(t.role == "assistant" && t.complete !== false) t.seq <= Number(kept[1]) ? processed++ : unprocessed++;
      if(!page.has_more || page.cursor === cursor) return { chat: url, processed, unprocessed };
      cursor = page.cursor;
    }
  } catch {
    return null;
  }
}
