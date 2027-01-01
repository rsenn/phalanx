/* bridge-tabs: the web chats open in the browsers chat-bridge drives, read
 * and activated over each browser's CDP port.
 *
 * ```js
 * await chatTabs()    // [{ id, url, site, tabTitle, chatTitle, requests, responses }]
 * await activate(id)  // true: its tab is shown and its window raised
 * ```
 */
import fs from "fs";

/* host -> the selectors of its messages, as chat-bridge's sites.js has them */
const SITES = {
  "chat.deepseek.com": { name: "deepseek", user: ".ds-message:not(:has(.ds-markdown))", reply: ".ds-markdown" },
  "chat.qwen.ai": { name: "qwen", user: ".chat-user-message .user-message-content", reply: ".qwen-markdown:not([class*=modal], [class*=modal] *)" },
  "gemini.google.com": { name: "gemini", user: "user-query .query-text", reply: "message-content" },
  "kimi.ai": { name: "kimi", user: ".user-content", reply: ".segment-assistant" },
  "kimi.com": { name: "kimi", user: ".user-content", reply: ".segment-assistant" },
  "chat.mistral.ai": { name: "mistral", user: '[data-message-author-role="user"] .ProseMirror', reply: '[data-message-part-type="answer"]' },
  "chatgpt.com": { name: "chatgpt", user: '[data-user-message-bubble="true"]', reply: '[data-message-author-role="assistant"]' },
  "openrouter.ai": { name: "openrouter", reply: '[data-message-bubble="assistant"]' },
  "duck.ai": { name: "duck", reply: "div.space-y-4.whitespace-normal" },
  "deepai.org": { name: "deepai", reply: ".markdownContainer" },
};

/* the title a tab adds after the chat's own, or alone on a new chat */
const SUFFIX = /(^|\s+[-|–]\s+)(DeepSeek( - .*)?|Qwen( Studio)?|Google Gemini|Kimi.*|Mistral|Vibe Work|ChatGPT.*|Duck\.ai.*|DeepAI|OpenRouter)$/;

/* the debugging ports of the running browsers, from their command lines.
 * a port of 0 is in the profile's DevToolsActivePort
 *
 *   function  read  path -> text, throws when unreadable
 *   Array     pids  the process ids to look at
 */
export function debugPorts(read, pids) {
  const ports = new Set();

  for(const pid of pids) {
    try {
      const args = read(`/proc/${pid}/cmdline`),
        /* chrome rewrites its command line, so the words may be split by spaces */
        word = name => args.match(new RegExp(`--${name}=([^\\0 ]+)`))?.[1];
      let port = word("remote-debugging-port");

      if(port === "0") port = read(`${word("user-data-dir")}/DevToolsActivePort`).split("\n")[0];
      if(Number(port) > 0) ports.add(Number(port));
    } catch {}
  }
  return [...ports].sort((a, b) => a - b);
}

const running = () => {
  try {
    return debugPorts(
      p => fs.readFileSync(p, "utf8"),
      fs.readdirSync("/proc").filter(n => /^\d+$/.test(n)),
    );
  } catch {
    return [];
  }
};

/* the DevTools addresses to ask, PHALANX_CDP_URLS=URL,URL overrides */
function bases() {
  const set = globalThis.process?.env?.PHALANX_CDP_URLS ?? globalThis.std?.getenv?.("PHALANX_CDP_URLS");

  return set ? set.split(",") : running().map(p => `http://127.0.0.1:${p}`);
}

const json = async url => {
  const res = await fetch(url, { signal: AbortSignal.timeout(1500) });

  if(!res.ok) throw new Error(`${res.status}`);
  return res.json();
};

/* a page of a known chat as the view shows it, else null */
export function chatTab(t) {
  const host = /^https:\/\/(?:www\.)?([^/?#]+)/.exec(t?.url ?? "")?.[1],
    site = SITES[host];

  if(t?.type != "page" || !site) return null;
  return { id: t.id, url: t.url, site: site.name, tabTitle: t.title ?? "", chatTitle: (t.title ?? "").replace(SUFFIX, ""), sel: site, ws: t.webSocketDebuggerUrl };
}

/* { requests, responses } of the chat in the page at `ws`, {} if it does not
 * answer in time */
async function counts(ws, { user, reply }) {
  const WebSocket = globalThis.WebSocket ?? (await import("websocket.js")).WebSocket;
  const n = sel => (sel ? `document.querySelectorAll(${JSON.stringify(sel)}).length` : "null"),
    expression = `[${n(user)},${n(reply)}]`;

  return new Promise(resolve => {
    const sock = new WebSocket(ws);
    const done = v => {
      clearTimeout(timer);
      sock.close();
      resolve(v);
    };
    const timer = setTimeout(() => done({}), 1500);

    sock.onopen = () => sock.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
    sock.onerror = () => done({});
    sock.onmessage = e => {
      const [requests, responses] = JSON.parse(e.data).result?.result?.value ?? [];

      done({ requests: requests ?? undefined, responses: responses ?? undefined });
    };
  });
}

let owner = new Map(); /* tab id -> the browser it is in */

export async function chatTabs() {
  const found = new Map();
  const lists = await Promise.all(
    bases().map(async base => {
      try {
        return (await json(`${base}/json/list`)).map(chatTab).filter(Boolean).map(t => (found.set(t.id, base), t));
      } catch {
        return [];
      }
    }),
  );

  owner = found;
  return Promise.all(
    lists.flat().map(async ({ sel, ws, ...tab }) => {
      try {
        return { ...tab, ...(ws ? await counts(ws, sel) : {}) };
      } catch {
        return tab;
      }
    }),
  );
}

/* only a tab chatTabs() listed */
export async function activate(id) {
  const base = owner.get(id);

  if(!base) return false;
  try {
    return (await fetch(`${base}/json/activate/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(1500) })).ok;
  } catch {
    return false;
  }
}
