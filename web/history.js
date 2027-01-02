/* history: the saved conversation of a session (the session cache, lib/session/session-cache.js), for the web console.
 * Pure file reading, so tests can import it (tests/test-web-history.js). */
import fs from "fs";

export const HISTORY_KEEP = 200; // messages sent on attach; the page says how many are older
export const LOG_KEEP = 400; // panel and note lines of transcript.jsonl (lib/session/transcript.js)
export const TEXT_MAX = 20000; // characters of one message or log text sent, the rest is cut
export const FRAME_MAX = 1500000; // bytes of the history frame; the ws transport drops a frame over 2 MiB, and every one after it
const cacheDirs = () => ["phalanx", "ollama-repl"].map(n => `${process.env.XDG_CACHE_HOME || `${process.env.HOME}/.cache`}/${n}`);
const readJson = file => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

const real = p => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

/* a session.json with a conversation in it (a fresh session holds only its system message) */
const hasChat = d => readJson(`${d}/session.json`)?.messages?.some(m => m.role != "system");

/*
 * the cache directory of a session: the one named like it (--name), else the project's own (key <basename>-<hash>,
 * its state.json holds the real root), newest first. A session called by its model or a git branch name has no
 * directory of that name.
 */
export function historyDir(info) {
  const key = String(info.name).replace(/[^\w.@+-]/g, "_"); // sessionKey({ name })
  const named = cacheDirs()
    .map(c => `${c}/sessions/${key}`)
    .find(hasChat);
  if(named) return named;

  const dir = info.root && info.cwd && !info.root.startsWith("/") ? `${info.cwd}/${info.root}` : (info.root ?? info.cwd ?? ""); // root is often '.'
  const root = dir ? real(dir) : "";
  const base = root
    .replace(/\/+$/, "")
    .split("/")
    .pop()
    .replace(/[^\w.@+-]/g, "_");
  if(!root || !base) return "";

  const found = [];
  for(const c of cacheDirs()) {
    let names = [];
    try {
      names = fs.readdirSync(`${c}/sessions`);
    } catch {}
    for(const n of names) {
      const d = `${c}/sessions/${n}`;
      if(!n.startsWith(`${base}-`) || !hasChat(d)) continue;
      if(readJson(`${d}/state.json`)?.root !== root) continue;
      found.push({ d, at: fs.statSync(`${d}/session.json`).mtimeMs });
    }
  }

  return found.sort((a, b) => b.at - a.at)[0]?.d ?? "";
}

/* the TUI log besides the conversation (panels, notes, reasoning): the last LOG_KEEP lines of transcript.jsonl, a later line with the same id replaces the earlier one */
export function loadLog(d) {
  let text = "";
  try {
    text = fs.readFileSync(`${d}/transcript.jsonl`, "utf8");
  } catch {
    return [];
  }

  const byId = new Map();
  const out = [];
  const evs = [];

  for(const line of text.split("\n").slice(-LOG_KEEP * 3)) {
    try {
      const ev = JSON.parse(line);

      /* the replies are in the conversation already */
      if(!ev.reply) evs.push(ev);
    } catch {}
  }

  /* `n` only grows while the conversation does: a fall to under half of the one before (/clear, /reset, compaction)
     starts a new conversation, and the older lines belong to messages that are gone; sorted by n they would land after
     the new messages */
  let from = 0;
  for(let i = 1; i < evs.length; i++) if((evs[i].n ?? 0) < (evs[i - 1].n ?? 0) / 2) from = i;

  for(const ev of evs.slice(from)) {
    if(ev.id && byId.has(ev.id)) out[byId.get(ev.id)] = ev;
    else {
      if(ev.id) byId.set(ev.id, out.length);
      out.push(ev);
    }
  }

  return out.slice(-LOG_KEEP);
}

/* `s` cut to TEXT_MAX characters, with a note of what was left out */
const clip = s => (typeof s == "string" && s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX)}\n… ${s.length - TEXT_MAX} more characters not shown` : s);
const clipContent = c => (Array.isArray(c) ? c.map(p => (typeof p?.text == "string" ? { ...p, text: clip(p.text) } : p)) : clip(c));

/*
 * `h` made to fit one websocket frame: long texts cut, then the oldest log lines and messages dropped until
 * it is under FRAME_MAX bytes (`total` still counts the dropped messages, so the page says how many are missing)
 */
export function fitFrame(h) {
  h.data = h.data.map(m => ({ ...m, content: clipContent(m.content) }));
  h.log = h.log.map(e => (typeof e.text == "string" ? { ...e, text: clip(e.text) } : e));

  while(JSON.stringify(h).length > FRAME_MAX && (h.log.length || h.data.length > 1)) {
    if(h.log.length > 20) h.log = h.log.slice(Math.ceil(h.log.length / 4));
    else if(h.data.length > 1) h.data = h.data.slice(Math.ceil(h.data.length / 4));
    else h.log = [];
  }

  return h;
}

/*
 * the saved conversation (system messages and full prompts included, `i` = its index), the TUI log lines (`n` = the
 * message count when printed: it belongs before message n) and the saved verbose setting of a session, or null
 */
export function loadHistory(info, { limit = 50, before } = {}) {
  const d = historyDir(info);
  const conv = d && readJson(`${d}/session.json`);

  if(!conv?.messages) return null;

  const all = conv.messages.map(({ role, content, name, toolCalls }, i) => ({ i, role, content, name, toolCalls }));
  
  let data;
  let from;
  
  if (before !== undefined) {
    // Load messages before the given index (exclusive)
    const idx = all.findIndex(m => m.i === before);
    if (idx === -1) {
      // before index not found, return empty
      data = [];
      from = before;
    } else {
      // Get messages before the index
      const endIdx = idx;
      const startIdx = Math.max(0, endIdx - limit);
      data = all.slice(startIdx, endIdx);
      from = data[0]?.i ?? 0;
    }
  } else {
    // Load newest messages (last N)
    data = all.slice(-limit);
    from = data[0]?.i ?? 0;
  }

  const hasMore = before !== undefined ? (data[0]?.i ?? before) > 0 : all.length > data.length;

  return fitFrame({
    total: all.length,
    data,
    log: loadLog(d).filter(e => (e.n ?? 0) >= from && (e.n ?? 0) < (data[data.length - 1]?.i ?? Infinity)),
    verbose: readJson(`${d}/state.json`)?.settings?.verbose ?? null,
    hasMore,
    from,
  });
}
