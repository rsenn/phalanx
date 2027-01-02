/* web client: live view of phalanx sessions over the /ws proxy.
 * `?demo` (explicit only) shows the mock confirm payload without a server.
 *
 * every attached session keeps its own buffers (monitor blocks, raw text,
 * pending stream tail, verbose state); the select and the left list only
 * choose which one is shown, the others keep filling in the background.
 */
const DEMO = {
  harness: "confirm",
  ast: [{ type: "pipeline", children: [{ type: "command", argv: ["rm", "-rf", "/"] }] }],
  blocked: [{ command: "rm -rf /", reason: "root filesystem destruction" }],
  script: "echo hello; :",
};
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const RS = "\x1e";
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\r/g;

/* ANSI escape sequence to HTML span converter */
function formatAnsi(text) {
  let out = esc(text);

  // TrueColor: \x1b[38;2;R;G;Bm
  out = out.replace(/\x1b\[38;2;(\d+);(\d+);(\d+)m/g, '<span style="color: rgb($1,$2,$3)">');

  // Standard colors 30-37 (foreground)
  const fgColors = [
    "#000000", // 30 black
    "#cd3131", // 31 red
    "#0dbc0d", // 32 green
    "#e5e510", // 33 yellow
    "#2472c8", // 34 blue
    "#bc3fbc", // 35 magenta
    "#11a8cd", // 36 cyan
    "#e5e5e5", // 37 white
  ];
  for(let i = 0; i < 8; i++) {
    out = out.replace(new RegExp(`\\x1b\\[${30 + i}m`, "g"), `<span style="color: ${fgColors[i]}">`);
  }

  // Bright colors 90-97 (foreground)
  const brightFgColors = [
    "#666666", // 90 bright black (gray)
    "#f14c4c", // 91 bright red
    "#23d18b", // 92 bright green
    "#f5f543", // 93 bright yellow
    "#3b8eea", // 94 bright blue
    "#d670d6", // 95 bright magenta
    "#29b8db", // 96 bright cyan
    "#ffffff", // 97 bright white
  ];
  for(let i = 0; i < 8; i++) {
    out = out.replace(new RegExp(`\\x1b\\[${90 + i}m`, "g"), `<span style="color: ${brightFgColors[i]}">`);
  }

  // Bold: \x1b[1m
  out = out.replace(/\x1b\[1m/g, '<span style="font-weight: bold">');

  // Reset: \x1b[0m - close all spans
  out = out.replace(/\x1b\[0m/g, "</span>");

  return out;
}

let ws = null;
let reconnectTimer = null;
let stale = []; // ids to attach anew: attached on a WebSocket that closed
let sessions = []; // last sessions_list
let listed = false; // a sessions_list came over the open socket
let shown = null; // id of the displayed session
/* the page's own verbose switch (Ctrl-O in the TUI is the session's, the two are independent); kept in this browser */
let webVerbose = false;

let bridgeEntries = [];
let bridgePage = "";

function normalizeBridgeUrl(raw) {
  if(!raw) return "";
  try {
    const u = new URL(raw);
    return u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/+$/, "");
  } catch {
    return String(raw).trim();
  }
}

function syncBridgeStatus() {
  if(typeof window.phalanxBridgeStatus !== "function") return;

  const targetKey = normalizeBridgeUrl(bridgePage);
  const match = targetKey ? bridgeEntries.find(e => normalizeBridgeUrl(e.url) === targetKey) : null;

  window.phalanxBridgeStatus(match || { url: bridgePage });
}

window.phalanxBridgeFocus = tab => sendMsg({ type: "bridge_focus", tab });

window.phalanxBridgePage = url => {
  bridgePage = url || "";
  syncBridgeStatus();
  askBacklog();
};

/* unprocessed replies of the page's chat, while it is looked at */
const askBacklog = () => {
  if(bridgePage && !document.hidden && ws?.readyState == 1) sendMsg({ type: "backlog", chat: bridgePage });
};

setInterval(askBacklog, 15000);

try {
  webVerbose = localStorage.getItem("phalanx-web-verbose") == "1";
} catch {}
document.body.classList.toggle("web-verbose", webVerbose);

const views = new Map(); // id -> { transcript, raw, cur, pending, verbose, block, busy, attn, insp, net, quota }

/* ---- per-session view state ---- */

function view(id) {
  let v = views.get(id);

  if(!v) {
    const raw = document.createElement("div");
    const transcript = document.createElement("div");
    raw.hidden = true;
    transcript.hidden = true;
    $("term").appendChild(raw);
    $("transcript").appendChild(transcript);
    v = {
      id,
      transcript,
      raw,
      cur: null,
      pending: "",
      verbose: webVerbose,
      panels: new Map(),
      block: null,
      busy: false,
      attn: false,
      insp: {},
      net: null,
      quota: null,
      load: null,
      q: Promise.resolve(),
      history: { cursor: null, hasMore: true, loading: false, firstLoad: true },
    };
    views.set(id, v);
  }

  return v;
}

const isShown = v => v.id == shown;

/* a restart gives a session a new pid (its id) under the same name: the view of the old id is dropped and, if it
   was the one shown, the new id is selected, which attaches and replays the saved history */
function moveView(from, to) {
  const v = views.get(from);

  if(!v || from == to) return;

  const wasShown = shown == from;

  dropView(from);
  if(wasShown) select(to);
}

/* removes the view of `id` and its panes */
function dropView(id) {
  const v = views.get(id);

  clearTimeout(v.loadTimer);
  v.raw.remove();
  v.transcript.remove();
  views.delete(id);
}

/* `was` is the previous session list: an attached view whose id is gone moves to the new id of the same name */
function followRestarts(was) {
  for(const [id, v] of [...views]) {
    if(!v.attached || sessions.some(s => s.id == id)) continue;

    const name = was.find(s => s.id == id)?.name;
    const next = name && sessions.find(s => s.name == name && !views.get(s.id)?.attached);

    if(next) moveView(id, next.id);
  }
}

/* the server's session sockets end with the WebSocket: attaches the views
 * of `ids` anew, dropping each first as attach replays the history.
 */
function reattach(ids) {
  for(const id of ids) {
    if(!views.has(id) || !sessions.some(s => s.id == id)) continue;

    dropView(id);

    if(id == shown) {
      select(id);
    } else {
      view(id).attached = true;
      sendMsg({ type: "attach", session_id: id });
    }
  }
}

/* ---- load bar: the overall progress of what a session is loading, the input is locked until 100% ---- */

/* runs `fn` after everything queued before it for this session; a throw does not stop the queue */
const queue = (v, fn) => (v.q = v.q.then(fn).catch(err => console.error(err)));
const nextFrame = () => new Promise(r => setTimeout(r, 0));

function paintLoad(v) {
  const on = !!v?.load;
  const bar = $("loadbar");

  bar.hidden = !on;
  $("viewtabs").classList.toggle("loading", on);
  $("inputbar").classList.toggle("loading", on);
  $("input").disabled = on;
  if(!on) return;

  bar.querySelector("i").style.width = `${v.load.pct}%`;
  bar.querySelector("span").textContent = `${v.load.label ? `${v.load.label}\u2026 ` : ""}${Math.floor(v.load.pct)}%`;
  bar.setAttribute("aria-valuenow", String(Math.floor(v.load.pct)));
}

/* progress of session `v` to `pct`; 100 ends it. Never goes backwards; a load without an end unlocks after 30 s */
function setLoad(v, pct, label) {
  if(pct >= 100) {
    clearTimeout(v.loadTimer);
    v.load = null;
  } else {
    v.load = { pct: Math.max(pct, v.load?.pct ?? 0), label: label ?? v.load?.label ?? "" };
    clearTimeout(v.loadTimer);
    v.loadTimer = setTimeout(() => setLoad(v, 100), 30000);
  }

  if(isShown(v)) paintLoad(v);
}

/* the page follows new output only while the reader is at the bottom (data-away on #middle) */
$("middle").addEventListener("scroll", e => {
  const m = e.currentTarget;
  if(m.scrollHeight - m.scrollTop - m.clientHeight > 24) m.dataset.away = "1";
  else delete m.dataset.away;
});

/* transcript scrolls and follows its newest line; scrolling up holds it */
$("transcript").addEventListener("scroll", () => {
  const c = $("transcript");
  if(c.scrollHeight - c.scrollTop - c.clientHeight > 24) c.dataset.away = "1";
  else delete c.dataset.away;

  /* Lazy-load older messages when scrolling near the bottom (older end) */
  const v = views.get(shown);
  if(v && v.history.hasMore && !v.history.loading && c.scrollTop + c.clientHeight >= c.scrollHeight - c.clientHeight * 1.5) {
    v.history.loading = true;
    const before = v.history.cursor;
    if(before != null && before > 0) {
      sendMsg({ type: "history_more", session_id: shown, limit: 50, before });
    } else {
      v.history.loading = false;
      v.history.hasMore = false;
    }
  }
});

/* while the log scrolls (a swipe, a fling) the panes inside it ignore touches, so a pane passing under the finger does not
   grab the gesture; 250 ms after the last scroll event they react again. scroll() below is the page's own autoscroll
   and does not count */
let selfScrollAt = 0,
  scrollRest;
/* the page itself never scrolls (the panes do): whatever moved it (a selection, focus, a long line) is put back */
document.addEventListener(
  "scroll",
  e => {
    const t = e.target;

    if(t === document) {
      if(window.scrollX || window.scrollY) window.scrollTo(0, 0);
    } else if(t.scrollLeft && (t.classList?.contains("pane") || ["transcript", "middle", "term", "grid"].includes(t.id))) t.scrollLeft = 0;
  },
  true,
);
document.addEventListener(
  "scroll",
  e => {
    if(!["transcript", "middle", "term"].includes(e.target.id) || Date.now() - selfScrollAt < 60) return;
    document.body.classList.add("scrolling");
    clearTimeout(scrollRest);
    scrollRest = setTimeout(() => document.body.classList.remove("scrolling"), 250);
  },
  true,
);

function scroll() {
  selfScrollAt = Date.now();
  const c = $("transcript");
  if(!c.dataset.away) c.scrollTop = c.scrollHeight;

  const m = $("middle");
  if(!m.dataset.away) m.scrollTop = m.scrollHeight;
  $("term").scrollTop = $("term").scrollHeight;
}

/* ---- spinner and quips (lib/tui/quips.js, the same lines as the TUI) ---- */

const SPIN_FRAMES = ["\u2598", "\u259d", "\u2597", "\u2596"];
const SPIN_PHASE = { request: "waiting", reasoning: "reasoning", answer: "streaming", toolcall: "tool", toolresult: "thinking" };
/* the net records' phases are quip phases already, except this one */
const JOB_PHASE = { "tool-call": "tool", idle: "thinking" };
let quips = null; // the module of lib/tui/quips.js, null until loaded (the spinner then shows plain "working")

import("./quips.js").then( m => { quips = m;
  },
  () => {},
);

/* what the shown session does now, as [state, text] for the line above the
 * input: run, wait, idle or gone
 */
function runState(v) {
  if(ws?.readyState != 1) return ["gone", "\u2715 no connection to the web server, reconnecting\u2026"];
  if(v.gone) return ["gone", "\u2715 session closed"];
  if(v.waiting) return ["wait", "\u2016 waiting for you at the terminal"];

  /* a turn, else a request of local-model work (/brief, exploration) from the network pane's records */
  const job = v.busy && v.t0 ? null : v.netReq?.find(r => !r.done);

  if(!job && !v.busy) return ["idle", "\u25a0 stopped \u00b7 idle"];

  const elapsed = Math.max(0, Date.now() - (job ? job.t0 : (v.t0 ?? Date.now())));
  const phase = job ? (JOB_PHASE[job.phase] ?? job.phase) : SPIN_PHASE[v.phase];

  v.nextQuip ??= quips?.slotQuip();

  return [
    "run",
    `${SPIN_FRAMES[Math.floor(elapsed / 120) % SPIN_FRAMES.length]} ${v.nextQuip?.(phase ?? "thinking", elapsed) ?? "working"}\u2026${job ? ` ${job.label}` : ""} ${(elapsed / 1000).toFixed(0)}s`,
  ];
}

/* one 120 ms ticker draws that line; the quip holds for 4 s per phase */
function spin() {
  const v = views.get(shown);
  const el = $("runstate");

  el.hidden = !v;
  if(!v) return;

  const [state, text] = runState(v);

  if(el.dataset.state !== state) el.dataset.state = state;
  if(el.textContent !== text) el.textContent = text;
}

setInterval(spin, 120);

/* ---- raw stream ---- */

function term(v, text) {
  v.raw.textContent += text;
  if(isShown(v)) scroll();
}

/* stream text goes to the raw pane and, as one growing answer block, to the monitor pane */
function stream(v, text) {
  term(v, text);

  if(!v.mirror || (!v.out && !text.trim())) return;
  if(!v.out) {
    v.out = mon(v, "answer", "");
    v.outRaw = "";
  }
  v.outRaw += text;
  v.out.innerHTML = answerHtml(v.outRaw);
  if(isShown(v)) scroll();
}

/* appends stream text; a \x1e line is a payload: {"harness":"confirm",...} up to the newline */
function feed(v, chunk) {
  v.pending += chunk;

  for(;;) {
    const at = v.pending.indexOf(RS);

    if(at == -1) {
      stream(v, v.pending.replace(ANSI, ""));
      v.pending = "";
      return;
    }

    stream(v, v.pending.slice(0, at).replace(ANSI, ""));

    const nl = v.pending.indexOf("\n", at);

    if(nl == -1) {
      v.pending = v.pending.slice(at); // wait for the rest of the line
      return;
    }

    const body = v.pending.slice(at + 1, nl);
    v.pending = v.pending.slice(nl + 1);

    try {
      const p = JSON.parse(body);
      if(p.harness == "confirm") block(v, p);
      else term(v, `[payload ${p.harness}]\n`);
    } catch {
      term(v, `[bad payload] ${body}\n`);
    }
  }
}

/* unicode art (box drawing, block elements, braille) gets a fixed-width font of its own, per paragraph: the paragraph
   is wrapped in sentinels, ansiHtml and artHtml turn them into <span class="art"> */
const ART_ON = "\uE000",
  ART_OFF = "\uE001";
const ART = /[\u2500-\u259F\u2800-\u28FF]/g;
const isArt = t => (t.match(ART) ?? []).length >= 3;
const markArt = text =>
  String(text)
    .split(/(\n[ \t]*\n)/)
    .map(p => (isArt(p) ? `${ART_ON}${p}${ART_OFF}` : p))
    .join("");
const artHtml = html => html.replace(/\uE000/g, '<span class="art">').replace(/\uE001/g, "</span>");

/* ---- monitor: activity events as coloured blocks (the TUI's palette) ---- */

/* `code` spans and numbers in escaped text */
const inline = (s, md = false) => {
  let h = esc(s)
    .replace(/`([^`\n]+)`/g, '<span class="code">$1</span>')
    .replace(/(^|\n)(\d+\.)(?=\s)/g, '$1<span class="num">$2</span>');

  /* a model answer: **bold** and "# heading" lines as the TUI draws them */
  if(md) h = h.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>").replace(/(^|\n)#{1,6} ([^\n]+)/g, '$1<span class="hd">$2</span>');
  return h;
};

/* a fenced line: quoted strings green, a whole-line # comment dim */
const codeLine = l => (/^\s*#/.test(l) ? `<span class="cmt">${esc(l)}</span>` : esc(l).replace(/("[^"\n]*"|'[^'\n]*')/g, '<span class="str">$1</span>'));

/* text with ```lang fences: prose through inline(), a fence as a bordered block (an open one while streaming) */
function hl(text, md = false) {
  let out = "",
    prose = [],
    code = null;

  const flush = () => {
    if(prose.length) out += artHtml(inline(markArt(prose.join("\n")), md));
    prose = [];
  };

  for(const l of text.split("\n")) {
    const f = /^\s*```(\S*)\s*$/.exec(l);

    if(code) {
      if(f) {
        out += `<div class="fence"><span class="label">${esc(code.lang || "code")}</span><pre${isArt(code.lines.join("\n")) ? ' class="art"' : ""}>${code.lines.map(codeLine).join("\n")}</pre></div>`;
        code = null;
      } else code.lines.push(l);
    } else if(f) {
      flush();
      code = { lang: f[1], lines: [] };
    } else prose.push(l);
  }

  flush();
  if(code)
    out += `<div class="fence open"><span class="label">${esc(code.lang || "code")}</span><pre${isArt(code.lines.join("\n")) ? ' class="art"' : ""}>${code.lines.map(codeLine).join("\n")}</pre></div>`;
  return out;
}

/* copies the text of a block (not the copy button) to the clipboard; works without a secure context too */
function copyBlock(btn) {
  const d = btn.parentNode;
  const text = [...d.childNodes]
    .filter(n => n !== btn)
    .map(n => n.innerText ?? n.textContent)
    .join("");
  const ok = () => {
    btn.classList.add("done");
    setTimeout(() => btn.classList.remove("done"), 1200);
  };

  if(navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).then(ok, () => {});
  const t = document.createElement("textarea");

  t.value = text;
  document.body.appendChild(t);
  t.select();
  try {
    document.execCommand("copy");
    ok();
  } catch(e) {}
  t.remove();
}

document.addEventListener("click", e => {
  if(e.target.classList?.contains("cp")) copyBlock(e.target);
});

/* "openrouter/qwen/qwen3-27b" -> "qwen3-27b": the model alone, no provider or path */
function shortModel(m) {
  return String(m ?? "")
    .split("/")
    .pop();
}

/* a note of the TUI log in the TUI's colours (older log lines have none and stay plain) */
function noteHtml(text) {
  const t = String(text ?? "");

  return /\x1b\[/.test(t) ? ansiHtml(t) : plainNoteHtml(t);
}

/* the tier of every model name seen in a model list, for colouring a model named in a note */
const modelTiers = new Map();

/* a note without colour codes: paths, numbers, model names and the leading "word:" get the TUI's roles; a path may break
   after each slash. A model name (hyphenated with a digit, or name:tag) is one word in its strength colour; digits
   inside a word are not numbers */
function plainNoteHtml(t) {
  const re =
    /(~?\/[\w.@%+-]+(?:\/[\w.@%+-]+)*|\b[\w-]+(?:\.[\w-]+)*\.(?:txt|json|js|mjs|md|c|h|cpp|cmake|sh|yaml|yml)\b)|([A-Za-z][\w.]*(?:-[\w.]+)+(?::[\w.-]+)?|[A-Za-z][\w.]*:\d+(?:\.\d+)?b[\w-]*)|((?<![\w.-])~?\d[\d.,]*(?:k|M|ms|s|%)?(?![\w-]))|^([a-z][\w -]{0,24}?):/g;

  return esc(t).replace(re, (m, path, model, num, key) => {
    if(path) return `<span class="n-path">${path.replace(/\//g, "/<wbr>")}</span>`;
    if(model) {
      if(!/\d/.test(model)) return m;
      const tier = modelTiers.get(model) ?? modelTiers.get(model.split(":")[0]);

      return `<span class="n-model"${tier == null ? "" : ` style="color:${strengthHex(tier)}"`}>${model}</span>`;
    }
    return num ? `<span class="n-num">${num}</span>` : `<span class="n-key">${key}</span>:`;
  });
}

function mon(v, cls, html) {
  v.out = null; // a new block ends the growing stream block
  const d = document.createElement("div");
  d.className = "transcript-entry " + cls;
  d.setAttribute("data-label", cls.split(" ")[0]);
  d.innerHTML = html;
  if(!/\b(tool|idle|timing)\b/.test(cls)) d.insertAdjacentHTML("beforeend", '<button class="cp" title="copy this block">\u29c9</button>');
  v.transcript.appendChild(d);
  if(isShown(v)) scroll();
  return d;
}

/* grep-style result "file:12:text" -> {file, text}: one file gives the pane title and rows "12:text"; several
   files give a header row per run of lines; null when a line does not have the shape */
function grepResult(text) {
  const lines = String(text ?? "")
    .split("\n")
    .filter(l => l != "");
  const rows = lines.map(l => /^([^\s:][^:]*):(\d+):(.*)$/.exec(l));

  if(!rows.length || rows.some(r => !r)) return null;

  const files = [...new Set(rows.map(r => r[1]))];

  if(files.length == 1) return { file: files[0], text: rows.map(r => `${r[2]}:${r[3]}`).join("\n") };

  let last = "";
  return { file: null, text: rows.map(r => (r[1] == last ? "" : `${(last = r[1])}\n`) + `${r[2]}:${r[3]}`).join("\n") };
}

/* a tool result as a block: a grep result gets its file as the pane title and only line numbers inside */
function monResult(v, prefix, text, ansi) {
  const g = ansi ? null : grepResult(text);
  const n = String(text ?? "")
    .replace(/\n+$/, "")
    .split("\n").length;
  const sum = `<div class="rsum"><span class="rg">\u23bf</span> <span class="n-num">${n}</span> line${n == 1 ? "" : "s"}, <span class="n-num">${String(text ?? "").length}</span> chars</div>`; // Verbose off: this line only, as in the TUI
  const d = mon(v, "result", `${sum}<div class="hs">${prefix}${resultText(v, g ? g.text : text, ansi)}</div>`);

  if(g?.file) d.setAttribute("data-label", g.file);
  return d;
}

/* a tool result in both sizes; CSS shows the short one (3 lines and a count) or the long one (12 lines), so the
   Verbose switch works on what is already printed */
function resultText(v, text, ansi) {
  const lines = (text ?? "").split("\n");
  const fmt = (n, note) => (ansi ? ansiHtml(ansi.split("\n").slice(0, n).join("\n")) : artHtml(esc(markArt(lines.slice(0, n).join("\n"))).replace(/\b\d+\b/g, '<span class="num">$&</span>'))) + note;
  const more = lines.length > 3 ? `\n\u2026 ${lines.length - 3} more lines (Verbose shows them)` : "";

  return lines.length <= 3 ? fmt(3, "") : `<span class="vshort">${fmt(3, more)}</span><span class="vlong">${fmt(12, "")}</span>`;
}

const WRITE_TOOLS = new Set(["edit_file", "insert_above", "write_file"]);

/* what a write tool changes, as [sign, line] rows: edit_file -> old lines '-', new lines '+' */
function diffRows(name, a = {}) {
  const rows = (t, sign) =>
    String(t ?? "")
      .split("\n")
      .map(l => [sign, l]);

  if(name == "edit_file") return [...rows(a.old_string, "-"), ...rows(a.new_string, "+")];
  if(name == "insert_above") return [[" ", `above: ${a.anchor ?? "?"}`], ...rows(a.text, "+")];
  return rows(a.content, "+");
}

/* a write tool call as a bordered card with a red/green diff; toolresult closes it with the check or cross */
function writeCard(v, ev) {
  const rows = diffRows(ev.name, ev.args);
  const cls = { "-": "del", "+": "add", " ": "ctx" };
  const part = n =>
    rows
      .slice(0, n)
      .map(([s, l]) => `<div class="${cls[s]}">${s} ${esc(l)}</div>`)
      .join("");
  const body =
    rows.length <= 20
      ? part(20)
      : `<span class="vshort">${part(20)}<div class="idle">\u2026 ${rows.length - 20} more lines (Verbose shows them)</div></span>` +
        `<span class="vlong">${part(200)}${rows.length > 200 ? `<div class="idle">\u2026 ${rows.length - 200} more lines</div>` : ""}</span>`;

  return { name: ev.name, el: mon(v, "card", `<span class="label"><b>\u2026</b> ${esc(ev.name)} ${esc(ev.args?.path ?? "")}</span>${body}`) };
}

/* the text of a panel: the table stays as it is (fixed font, scrolls sideways); the text under its last row, such as a
   legend, becomes wrapped proportional text that stays in view while the table scrolls. A legend "✔ a · ◌ b · · c" is
   split into one entry per line */
function panelBody(body) {
  const one = t => (/\x1b\[/.test(t) ? ansiHtml(t) : hl(t));
  const strip = l => l.replace(/\x1b\[[0-9;]*m/g, "");
  const lines = body.split("\n");
  const gap = l => /\S {2,}\S/.test(strip(l));
  const gaps = lines.map((l, i) => (gap(l) ? i : -1)).filter(i => i >= 0);
  const last = gaps[gaps.length - 1];
  const foot =
    gaps.length < 2
      ? []
      : lines
          .slice(last + 1)
          .map(strip)
          .map(l => l.trim())
          .filter(Boolean);
  const text = foot.join(" ");

  if(text.length <= 40) return one(body);

  /* "a · b · · c": an empty part means the next entry starts with the dot itself */
  const parts = [];
  let dot = false;

  for(const x of text.split(" \u00b7 ")) {
    if(x === "") {
      dot = true;
      continue;
    }
    parts.push((dot ? "\u00b7 " : "") + x);
    dot = false;
  }
  const entries = parts.length >= 3 ? parts : [text];
  const sym = { "\u2714": "ok", "\u25cc": "wait" };
  const row = e => `<div>${esc(e).replace(/^(\S)(?= )/, (m, c) => (sym[c] ? `<span class="lg-${sym[c]}">${c}</span>` : m))}</div>`;
  /* the entries that start with a symbol are the legend (tinted box); the rest are hints under it */
  const nleg = entries.findIndex(e => !/^[\u2714\u25cc\u00b7] /.test(e));
  const key = nleg < 0 ? entries.length : nleg;
  const box = key ? `<span class="legend-box">${entries.slice(0, key).map(row).join("")}</span>` : "";

  return `${one(lines.slice(0, last + 1).join("\n"))}\n<span class="prose">${box}${entries.slice(key).map(row).join("")}</span>`;
}

/* a panel of the TUI as a card: title, then its text; a live panel (ev.id) is redrawn where it stands; a verbose-only
   one is hidden by CSS until Verbose is on, so the switch works backwards too */
function panelBlock(v, ev) {
  const lines = String(ev.text ?? "")
    .replace(/\n+$/, "")
    .split("\n");
  const body = lines.slice(0, 400).join("\n") + (lines.length > 400 ? `\n\u2026 ${lines.length - 400} more lines` : "");
  const plainTitle = String(ev.title ?? "").replace(/\x1b\[[0-9;]*m/g, "");
  const plain = /^\s*\/(model|restart|route|brief show)\b/.test(plainTitle) || (/^\s*\//.test(plainTitle) && !/^\s*\/gateway\b/.test(plainTitle) && lines.length <= 3); // /model, the brief, or a short local result such as /route: wrapped text, no box
  const think = /^\W*reasoning/i.test(plainTitle);
  const html = `<span class="label">${ansiHtml(ev.title ?? "")}</span><div class="hs${plain ? " wrap" : /^\W*reasoning/i.test(plainTitle) ? " rwrap" : ""}">${plain ? (/\x1b\[/.test(body) ? ansiHtml(body) : hl(body)) : panelBody(body)}</div>`;
  let el = ev.id && v.panels.get(ev.id);

  if(el) {
    el.innerHTML = html;
    el.classList.toggle("plain", plain);
    el.classList.toggle("think", think);
    el.insertAdjacentHTML("beforeend", '<button class="cp" title="copy this block">\u29c9</button>');
  } else {
    el = mon(v, `tpanel${plain ? " plain" : ""}${think ? " think" : ""}${ev.vonly ? " vonly" : ""}`, html);
    if(ev.id) v.panels.set(ev.id, el);
  }
  if(isShown(v)) scroll();
}

/* the input line's placeholder: the suggested next prompt of the shown session, else the plain hint */
function paintSuggest(v) {
  $("input").placeholder = v?.suggest || "message or command";
}

/* the slash commands the harness runs at once while the model works (INSTANT in repl.js); a line matching one is not
   marked "queued" */
let instantRes = [];

function setInstant(list) {
  instantRes = (list ?? []).flatMap(src => {
    try {
      return [new RegExp(src)];
    } catch {
      return [];
    }
  });
}

const isInstant = line => instantRes.some(re => re.test(line.trim()));

/* the buttons beside the input, one slot: text in the line shows Send (Queue while busy); an empty line shows Stop while busy,
   else nothing */
/* the queue widget: shown while prompts wait ("2 queued", "⏸ 2 queued" after an interrupt) */
const queuedOf = v => v?.insp?.queued ?? [];

function paintQueue(v) {
  const n = queuedOf(v).length;

  $("qbox").hidden = !n;
  $("qnext").textContent = `${v?.insp?.paused ? "\u23f8 " : ""}${n} queued`;
}

/* the newest queued prompt goes back into the input and leaves the queue (/queue drop N) */
function pullQueued(v) {
  const q = queuedOf(v);

  if(!v || !q.length) return false;
  const text = q[q.length - 1];

  sendMsg({ type: "input", session_id: v.id, data: `/queue drop ${q.length}\n` });
  v.insp.queued = q.slice(0, -1);
  paintQueue(v);
  return text;
}

function dropQueued(v) {
  const q = queuedOf(v);

  if(!v || !q.length) return;
  sendMsg({ type: "input", session_id: v.id, data: `/queue drop ${q.length}\n` });
  v.insp.queued = q.slice(0, -1);
  paintQueue(v);
}

$("qnext").onclick = () => {
  const v = views.get(shown);

  if(v) sendMsg({ type: "input", session_id: v.id, data: "/queue next\n" });
};
$("qup").onclick = () => {
  const text = pullQueued(views.get(shown));

  if(text === false) return;
  $("input").value = text;
  $("input").focus();
  $("input").oninput();
};
$("qdown").onclick = () => dropQueued(views.get(shown));

function paintSend(v) {
  const busy = !!v?.busy;
  paintQueue(v);

  const text = !!$("input").value.trim();

  const input = $("input");
  input.style.height = "auto";
  const lines = input.value.split("\n").length;
  const isMultiLine = lines >= 2 || input.scrollHeight > 45;
  input.style.minHeight = isMultiLine ? "120px" : "";
  const target = isMultiLine ? Math.max(120, input.scrollHeight) : input.scrollHeight;
  input.style.height = Math.min(600, target) + "px";

  const bar = $("inputbar");
  const stacked = input.scrollHeight > 88;
  bar.classList.toggle("stacked", stacked);

  $("send").textContent = busy ? "Queue" : "Send";
  $("send").disabled = !v;
  $("send").hidden = !text;
  $("stop").hidden = !busy || text;
  paintAttach(v);
}

function activity(v, ev) {
  const { phase } = ev;
  /* the prompt a yield_control proposes: put into the input when it is empty, else its grey placeholder and Tab takes it */
  if(phase == "suggest") {
    v.suggest = String(ev.text ?? "");
    /* the input is still empty: the prompt goes into it, to send or edit */
    if(isShown(v) && !$("input").value && v.suggest) {
      $("input").value = v.suggest;
      v.suggest = "";
    }
    if(isShown(v)) paintSuggest(v);
    return;
  }
  if(phase != "idle" && !v.busy && v.suggest) {
    v.suggest = "";
    if(isShown(v)) paintSuggest(v);
  } // a new turn drops it

  const aside = phase == "panel" || phase == "note"; // printed by the TUI, not a step of the model

  /* a redraw of a live panel (same id) is not a new block: the answer keeps streaming into its pane */
  if(aside) {
    /* the TUI's "reasoning" panel repeats the reasoning stream; drawn only when no stream was seen this turn (a client
       attached mid-turn: the panel holds the reasoning so far), and then the stream stays out of it */
    if(phase == "panel" && /^\W*reasoning/i.test(String(ev.title ?? "").replace(/\x1b\[[0-9;]*m/g, ""))) {
      if(v.rsSeen) return;
      v.rsPanel = ev.id;
    }
    if(!(ev.id && v.panels.has(ev.id))) v.cur = null;
    return phase == "panel" ? panelBlock(v, ev) : mon(v, "tnote", noteHtml(ev.text));
  }

  v.busy = phase != "idle";
  v.waiting = false;
  v.phase = phase;
  if(isShown(v)) paintSend(v);
  if(v.busy && !v.t0) {
    v.t0 = Date.now();
    v.reqs = 0;
  } // attached mid-turn: time from the first event seen
  renderSessions();

  if(phase == "request") v.rsSeen = v.rsPanel = null;
  if(phase == "reasoning" && v.rsPanel && v.panels.has(v.rsPanel)) return;
  if(phase == "reasoning") v.rsSeen = true;

  if(phase == "reasoning" || phase == "answer") {
    /* a stream that opens with nothing (a turn that only calls tools) makes no empty pane */
    if(v.cur?.phase != phase && !/\S/.test(ev.text ?? "")) return;
    if(v.cur?.phase != phase) {
      /* the title names the model when it differs from the last one named: "answer \u00b7 qwen3-27b" */
      const sfx = v.model && v.model != v.titled ? ` \u00b7 ${shortModel(v.model)}` : "";

      if(sfx) v.titled = v.model;
      v.cur = { phase, sfx, raw: "", el: mon(v, phase == "reasoning" ? "box" : "answer", "") };
      v.cur.el.dataset.sfx = sfx;
    }
    v.cur.raw += ev.text ?? "";
    /* as in the TUI: reasoning in a box titled with the model; an answer without a box, led by the gradient mark */
    v.cur.el.innerHTML = phase == "reasoning" ? `<span class="label">reasoning${esc(v.cur.sfx)}</span>${hl(v.cur.raw.trim())}` : answerHtml(v.cur.raw);
    if(isShown(v)) scroll();
    return;
  }

  v.cur = null;

  switch (phase) {
    case "request":
      if(!v.t0) {
        v.t0 = Date.now();
        v.reqs = 0;
      }
      v.reqs++;
      v.model = ev.model;
      /* as the TUI's request panel title ("\u2192 model \u00b7 N messages"), a dim note, only with Verbose on */
      mon(v, "tnote vonly", `<span class="n-key">\u2192</span> <span class="n-model">${esc(shortModel(ev.model))}</span> \u00b7 <span class="n-num">${ev.messages ?? "?"}</span> messages`);
      break;
    case "toolcall": {
      if(WRITE_TOOLS.has(ev.name)) {
        v.card = writeCard(v, ev);
        break;
      }

      const args = Object.entries(ev.args ?? {})
        .map(([k, x]) => `${k}=${typeof x == "string" ? x : JSON.stringify(x)}`)
        .join(" ");
      const targs = args.length <= 240 ? esc(args) : `<span class="vshort">${esc(args.slice(0, 240))}</span><span class="vlong">${esc(args.slice(0, 600))}</span>`;

      mon(v, "tool", `<span class="dot">●</span> <span class="tname" style="color:var(--r-tool-${esc(ev.name)}, var(--r-accent, #2dd4bf))">${esc(ev.name)}</span> <span class="targs">${targs}</span>`);
      break;
    }
    case "toolresult": {
      const c = v.card?.name == ev.name ? v.card : null;

      if(!c) {
        monResult(v, "└ ", ev.text, ev.ansi);
        break;
      }

      const failed = /^(error|\(declined)/.test(ev.text ?? "");

      v.card = null;
      c.el.classList.add(failed ? "err" : "done");
      c.el.querySelector(".label b").textContent = failed ? "\u2718" : "\u2714";
      if(failed) c.el.insertAdjacentHTML("beforeend", `<div class="del">${esc((ev.text ?? "").split("\n")[0])}</div>`);
      break;
    }
    case "idle":
      if(v.t0) {
        const secs = ((Date.now() - v.t0) / 1000).toFixed(1);
        const seen = v.reqs ? ` - <span class="model">${esc(shortModel(v.model))}</span>, <span class="tok">${v.reqs}</span> request${v.reqs == 1 ? "" : "s"}` : "";
        mon(v, "timing", `${quips ? esc(quips.done(secs)) : `done in <span class="t">${secs}s</span>`}${seen}`);
        v.t0 = null;
        v.nextQuip = null;
      } else mon(v, "idle", "— idle");
      break;
    default:
      mon(v, "idle", esc(`-- ${phase}`));
  }
}

/* ---- asks: the session's approvals and questions (ask_open), answered here, in the TUI or by phalanx-ctl ---- */

/* the lines of a diff or command, coloured by their first character */
const detailHtml = text =>
  text
    .split("\n")
    .map(l => `<div class="${l[0] == "-" ? "del" : l[0] == "+" ? "add" : "ctx"}">${esc(l)}</div>`)
    .join("");

function askOpen(v, ev) {
  v.asks ??= new Map();
  if(v.asks.has(ev.promptId)) return; // sent again on re-attach

  const el = mon(
    v,
    "ask",
    `<span class="label">? ${esc(ev.kind)}</span>` +
      (ev.message ? `<div class="msg">${esc(ev.message)}</div>` : "") +
      `<div class="q">${esc(ev.title)}</div>` +
      (ev.detail ? `<div class="detail">${detailHtml(ev.detail)}</div>` : "") +
      '<div class="opts"></div><div class="res"></div>',
  );
  const opts = el.querySelector(".opts");
  const reply = body => {
    for(const b of el.querySelectorAll("button, input")) b.disabled = true;
    el.querySelector(".res").textContent = "sent, waiting for the session...";
    sendMsg({ type: "ask_reply", session_id: v.id, promptId: ev.promptId, ...body });
  };

  if(ev.kind == "ask") {
    const input = document.createElement("input");
    const send = document.createElement("button");

    input.placeholder = "answer";
    send.textContent = "Answer";
    send.onclick = () => reply({ text: input.value });
    input.onkeydown = e => {
      if(e.key == "Enter") send.click();
    };
    opts.append(input, send);
  } else
    ev.options.forEach((o, i) => {
      const b = document.createElement("button");
      b.textContent = o;
      b.className = i == ev.options.length - 1 ? "no" : i == 0 ? "yes" : "";
      b.onclick = () => reply({ choice: i });
      opts.append(b);
    });

  v.asks.set(ev.promptId, { el, ev });
  v.attn = !isShown(v);
  term(v, `? ${ev.title} (answer in the Monitor view, the TUI or phalanx-ctl)\n`);
  if(isShown(v)) setView("monitor");
  else renderSessions();
  scroll();
}

function askResolved(v, ev) {
  const a = v.asks?.get(ev.promptId);

  if(!a) return;

  const what = ev.choice != null ? a.ev.options[ev.choice] : ev.text;

  for(const b of a.el.querySelectorAll("button, input")) b.disabled = true;
  a.el.classList.add("done");
  a.el.querySelector(".res").textContent = `answered by ${ev.by}: ${what ?? ""}${ev.note ? ` (${ev.note})` : ""}`;
  term(v, `> ${what ?? ""} (${ev.by})\n`);

  /* the same approval also came as the \x1e AST modal: close that one too */
  if(a.ev.title == "Allow execution?" && v.block) {
    v.block = null;
    if(isShown(v)) hideBlock();
  }
}

function askError(v, ev) {
  const a = v.asks?.get(ev.promptId);

  if(!a) return;
  a.el.querySelector(".res").textContent = `refused: ${ev.error}`;
  if(ev.error != "not pending") for(const b of a.el.querySelectorAll("button, input")) b.disabled = false;
}

/* the socket is gone: what is still open cannot be answered from here */
function staleAsks() {
  for(const v of views.values())
    for(const { el } of v.asks?.values() ?? [])
      if(!el.classList.contains("done")) {
        el.classList.add("done");
        for(const b of el.querySelectorAll("button, input")) b.disabled = true;
        el.querySelector(".res").textContent = "connection lost";
      }
}

function sessionEvent(v, ev) {
  switch (ev.type) {
    case "hello":
      v.caps = ev.caps ?? [];
      /* attached in the middle of a turn: no activity event may follow for a long while */
      v.gone = v.waiting = false;
      v.busy = !!ev.busy;
      v.t0 = v.busy ? (v.t0 ?? Date.now()) : null;
      if(isShown(v)) paintSend(v);
      renderSessions();
      askModels(v);
      break;
    case "ask_open":
      askOpen(v, ev);
      break;
    case "ask_resolved":
      askResolved(v, ev);
      break;
    case "ask_error":
      askError(v, ev);
      break;
    case "ping_ack":
      mon(v, "tnote", noteHtml(`ping delivered: ${JSON.stringify(ev.payload) ?? ""}`));
      break;
    case "activity":
      activity(v, ev);
      break;
    case "waiting":
      v.waiting = true;
      v.attn = !isShown(v);
      mon(v, "waiting", `waiting for you at the terminal (${esc(ev.kind)}): ${esc(ev.text)}`);
      renderSessions();
      break;
    case "bg": {
      /* a background event of the harness (key, proxy exit, failover, quota ...): one line, coloured by its level */
      const col = { good: "#4ade80", warn: "#fbbf24", bad: "#f87171" }[ev.level];
      mon(v, `tnote${ev.always ? "" : " vonly"}`, `<span style="${col ? `color:${col}` : "opacity:.7"}">${esc(ev.kind)}  ${esc(ev.text)}</span>`);
      break;
    }
    case "closed":
      v.gone = true;
      v.busy = v.waiting = false;
      v.t0 = null;
      if(isShown(v)) paintSend(v);
      renderSessions();
      break;
    case "image":
      picUi().then(ui => mon(v, "picture", "").replaceChildren(ui.result(ev)));
      break;
    case "image_job":
      picUi().then(ui => {
        const el = ui.job(ev);

        if(el) mon(v, "picture", "").replaceChildren(el);
      });
      break;
    case "ready":
      v.cur = null;
      v.busy = false;
      if(isShown(v)) paintSend(v);
      renderSessions();
      break;
  }
}

/* ---- history: the saved conversation (session cache), shown before the live events ---- */

const textOf = c => (typeof c == "string" ? c : Array.isArray(c) ? c.map(p => p?.text ?? "").join("") : String(c ?? ""));
const argsText = (args, max) =>
  Object.entries(args ?? {})
    .map(([k, x]) => `${k}=${typeof x == "string" ? x : JSON.stringify(x)}`)
    .join(" ")
    .slice(0, max);

/* a long saved prompt shows its first lines and a count */
function clip(text, max = 8) {
  const lines = text.split("\n");
  return lines.length > max ? `${lines.slice(0, max).join("\n")}\n\u2026 ${lines.length - max} more lines` : text;
}

/* a long saved text shows its first lines open and the rest folded in */
function fold(text, max = 8) {
  const lines = text.split("\n");
  if(lines.length <= max) return esc(text);
  return `${esc(lines.slice(0, max).join("\n"))}<details><summary>\u2026 ${lines.length - max} more lines</summary>${esc(lines.slice(max).join("\n"))}</details>`;
}

/* a prompt as the TUI draws it: a teal "\u276f", then the text in bold bright white (`html` is already escaped) */
const promptHtml = html => `<span class="pmark">\u276f</span> <b class="ptext">${html}</b>`;

/* an answer as the TUI draws it: the gradient mark, then the text beside it (no box); later lines align with the first */
const answerHtml = text => `<span class="mark"><i>\u224b</i><i>\u2248</i><i>\u263c</i></span><div class="atext">${hl(text.trim(), true)}</div>`;

/* the same blocks the live events make: system message, user line, answer, tool call, tool result, and between them
   the panels and notes of the TUI log (transcript.jsonl: reasoning, /brief steps, reports) at the place they were printed */
async function history(v, h) {
  const isFirstLoad = h.firstLoad ?? v.history.firstLoad;
  const log = [...(h.log ?? [])].sort((a, b) => (a.n ?? 0) - (b.n ?? 0) || (a.at ?? 0) - (b.at ?? 0));
  const saved = new Set(h.data.filter(m => m.role == "user").map(m => textOf(m.content).trim()));

  /* Process log entries for this page only */
  const pageLog = log.filter(e => (e.n ?? 0) >= (h.from ?? 0) && (e.n ?? 0) < (h.data[h.data.length - 1]?.i ?? Infinity));
  let li = 0;
  const upto = n => {
    while(li < pageLog.length && (pageLog[li].n ?? 0) <= n) {
      const e = pageLog[li++];
      if(
        e.note &&
        /^\x1b\[38;2;45;212;191m\u276f/.test(e.text) &&
        saved.has(
          e.text
            .replace(/\x1b\[[\d;]*m/g, "")
            .slice(2)
            .trim(),
        )
      )
        continue;
      if(e.note) mon(v, "tnote", noteHtml(e.text));
      else panelBlock(v, { ...e, id: undefined });
    }
  };

  if(isFirstLoad) {
    if(h.total > h.data.length) {
      mon(v, "idle", `\u2026 ${h.total - h.data.length} earlier messages not shown`);
      term(v, `... ${h.total - h.data.length} earlier messages not shown\n`);
    }

    /* Build message elements in reverse (newest first) so oldest ends up at bottom */
    const frag = document.createDocumentFragment();
    for(let k = h.data.length - 1; k >= 0; k--) {
      const m = h.data[k];
      const text = textOf(m.content);

      let html = "";
      if(m.role == "system") {
        html = `<span class="label">system</span>${fold(text, 4)}`;
      } else if(m.role == "user") {
        html = promptHtml(fold(text));
      } else if(m.role == "assistant") {
        if(text) html = answerHtml(text);
        for(const tc of m.toolCalls ?? []) {
          html += `<span class="dot">\u25cf</span> <span class="tname">${esc(tc.name)}</span> <span class="targs">${esc(argsText(tc.args, 240))}</span>`;
        }
      } else if(m.role == "tool") {
        html = `\u2514 ${esc(text.split("\n").slice(0, 3).join("\n  "))}`;
      }

      if(html) {
        const d = document.createElement("div");
        d.className = "transcript-entry " + (m.role == "system" ? "tsystem" : m.role == "user" ? "uprompt" : m.role == "assistant" ? "answer" : "tool");
        d.setAttribute("data-label", d.className.split(" ")[1]);
        d.innerHTML = html;
        if(!/\btool\b/.test(d.className)) d.insertAdjacentHTML("beforeend", '<button class="cp" title="copy this block">\u29c9</button>');
        frag.prepend(d);
      }
    }
    v.transcript.prepend(frag);

    /* Interleave log entries for this page */
    for(const m of h.data) {
      upto(m.i ?? 0);
    }
    upto(Infinity);

    /* prompts sent from here that the saved history does not hold yet (a turn still running) */
    v.sent = (v.sent ?? []).filter(t => !saved.has(t));
    for(const t of v.sent) mon(v, "uprompt queued", promptHtml(esc(t)));
    mon(v, "idle", "\u2014 saved history above, live below");
    term(v, "--- live ---\n");
  } else {
    /* Pagination: prepend older messages above existing content */
    if(h.total > h.data.length && h.data.length < (h.limit ?? 50)) {
      mon(v, "idle", `\u2026 ${h.total - h.data.length} earlier messages not shown`);
      term(v, `... ${h.total - h.data.length} earlier messages not shown\n`);
    }

    /* Scroll anchoring: record before prepending older content */
    const c = $("transcript");
    const oldScrollHeight = c.scrollHeight;
    const oldScrollTop = c.scrollTop;

    const frag = document.createDocumentFragment();
    /* Render oldest-first within this page so they prepend correctly */
    for(const m of h.data) {
      const text = textOf(m.content);

      let html = "";
      if(m.role == "system") {
        html = `<span class="label">system</span>${fold(text, 4)}`;
      } else if(m.role == "user") {
        html = promptHtml(fold(text));
      } else if(m.role == "assistant") {
        if(text) html = answerHtml(text);
        for(const tc of m.toolCalls ?? []) {
          html += `<span class="dot">\u25cf</span> <span class="tname">${esc(tc.name)}</span> <span class="targs">${esc(argsText(tc.args, 240))}</span>`;
        }
      } else if(m.role == "tool") {
        html = `\u2514 ${esc(text.split("\n").slice(0, 3).join("\n  "))}`;
      }

      if(html) {
        const d = document.createElement("div");
        d.className = "transcript-entry " + (m.role == "system" ? "tsystem" : m.role == "user" ? "uprompt" : m.role == "assistant" ? "answer" : "tool");
        d.setAttribute("data-label", d.className.split(" ")[1]);
        d.innerHTML = html;
        if(!/\btool\b/.test(d.className)) d.insertAdjacentHTML("beforeend", '<button class="cp" title="copy this block">\u29c9</button>');
        frag.appendChild(d);
      }
    }
    v.transcript.prepend(frag);

    /* Restore visual position after prepending (older content goes above) */
    if(isShown(v)) {
      c.scrollTop = oldScrollTop + (c.scrollHeight - oldScrollHeight);
    }

    /* Interleave log entries for this page in forward order */
    for(const m of h.data) {
      upto(m.i ?? 0);
    }
    upto(Infinity);
  }

  /* Update pagination state */
  v.history.cursor = h.from;
  v.history.hasMore = h.hasMore;
  v.history.firstLoad = false;
  v.history.loading = false;
}

/* ---- verbose: this page's own switch; the TUI's /verbose does not move it, and verbose-only panels are always sent ---- */

function paintVerbose() {
  $("verbose").classList.toggle("on", webVerbose);
  $("verbose").textContent = `Verbose ${webVerbose ? "on" : "off"}`;
}

function toggleVerbose() {
  webVerbose = !webVerbose;
  try {
    localStorage.setItem("phalanx-web-verbose", webVerbose ? "1" : "0");
  } catch {}
  document.body.classList.toggle("web-verbose", webVerbose);
  for(const v of views.values()) v.verbose = webVerbose;
  paintVerbose();
}

/* ---- AST intercept ---- */

function block(v, p) {
  v.block = p;
  v.attn = !isShown(v);
  term(v, `$ harness ${p.harness}: ${(p.blocked ?? []).length} command(s) blocked, awaiting approval\n`);
  mon(v, "waiting", `harness ${esc(p.harness)}: ${(p.blocked ?? []).length} command(s) blocked, awaiting approval`);
  if(isShown(v)) showBlock(p);
  else renderSessions();
}

function showBlock(p) {
  const blocked = p.blocked ?? [];
  let out = esc(JSON.stringify(p, null, 2));

  for(const b of blocked) out = out.replace(esc(JSON.stringify(b.command)).replace(/^"|"$/g, ""), m => `<span class="rm">${m}</span>`);
  out = out.replace(/("rm",\s*"-rf",\s*"\/")/, '<span class="rm">$1</span>');
  $("json").innerHTML = out;

  $("diff").innerHTML = blocked.map(b => `<div class="rm">- ${esc(b.command)}</div>`).join("") + `<div class="ok">+ ${esc(p.script ?? "")}</div>`;
  $("reason").textContent = blocked.map(b => `${b.command}: ${b.reason}`).join("; ");
  $("modal").hidden = false;
  $("middle").classList.add("paused");
}

function hideBlock() {
  $("modal").hidden = true;
  $("middle").classList.remove("paused");
}

function decide(approved) {
  const v = views.get(shown);

  hideBlock();
  if(!v) return;
  v.block = null;
  term(v, approved ? "> approved\n" : "> denied\n");
  sendMsg({ type: "input", session_id: v.id, data: approved ? "y\n" : "n\n" });
}

/* ---- left pane and select: sessions ---- */

/* the markup last written, so a redraw that changes nothing leaves the DOM alone: rewriting the open session dropdown
   on every activity event made it jitter */
const painted = new Map();
const paint = (el, html) => {
  if(painted.get(el.id) === html) return;
  painted.set(el.id, html);
  el.innerHTML = html;
};

function renderSessions() {
  paint(
    $("sessions"),
    sessions
      .map(s => {
        const v = views.get(s.id);
        const cls = [s.id == shown ? "active" : "", v?.busy || v?.netReq?.some(r => !r.done) ? "busy" : "", v?.attn ? "attn" : ""].join(" ");
        return `<li data-id="${esc(s.id)}" class="${cls}"><span class="dot ok"></span>${esc(s.name)}${s.model ? ` <span class="muted">${esc(s.model)}</span>` : ""}${s.mock ? ' <span class="muted">(mock)</span>' : ""}${v?.attn ? " !" : ""}</li>`;
      })
      .join(""),
  );

  const name = sessions.find(s => s.id == shown)?.name;
  const label = name ? `Connected to '${name}'` : "no session";

  $("spbtn").textContent = window.phalanxPopped ? label : (name ?? "sessions") + " \u25be";
  $("spbtn").title = window.phalanxPopped ? label : "session shown";
  paintPick();
}

/* the second line of a session with agents */
const agentLine = agents => (agents?.length ? `<div class="muted">agents: ${agents.map(a => `${esc(a.name)} (${esc(a.role)})`).join(", ")}</div>` : "");

/* why the chooser is empty before the server has answered */
const NO_LIST = "not connected: log in to the console in this browser and keep that tab open";

/* the session chooser: a dropdown under the button, filtered by what is typed in its search box */
function paintPick() {
  const q = $("spq").value.trim().toLowerCase();
  const list = sessions.filter(s => !q || `${s.name} ${s.model ?? ""}`.toLowerCase().includes(q));

  window.phalanxAgentBar?.follow(sessions, shown);

  paint(
    $("splist"),
    list
      .map(
        s =>
          `<li data-id="${esc(s.id)}"${s.id == shown ? ' class="on"' : ""}>${esc(s.name)}${s.model ? ` <span class="muted">${esc(shortModel(s.model))}</span>` : ""}${s.status ? ` <span class="${s.status == "idle" ? "muted" : "run"}">· ${esc(s.status)}</span>` : ""}${agentLine(s.agents)}</li>`,
      )
      .join("") || `<li class="none">${sessions.length ? "no match" : listed ? "no session" : NO_LIST}</li>`,
  );
}

/* console.html?view=chat: the chooser is the first screen, see doc/27_OVERLAY.md */
const chatView = document.documentElement.dataset.view == "chat";

function openPick(open) {
  const pop = $("sppop");

  /* nothing to go back to before the first session is picked */
  if(!open && chatView && shown == null) return;
  pop.hidden = !open;
  if(!open) return;

  /* fixed, so no scrolling ancestor clips it; hangs from the button's lower left edge */
  const r = $("spbtn").getBoundingClientRect();

  pop.style.left = `${r.left}px`;
  pop.style.top = `${r.bottom + 2}px`;
  pop.style.minWidth = `${r.width}px`;
  $("spq").value = "";
  paintPick();
  $("spq").focus();
}

/* a chat page with an agent on it shows that agent's session; only when the
   link changes, so a session picked by hand stays */
let linked = null;

function connectLinked() {
  const id = window.phalanxLinked?.(sessions) ?? null;

  if(id != null && id != linked) {
    select(id);
    openPick(false);
  }
  linked = id;
}

/* the session shown before the reload (kept per browser) */
function savedSession() {
  try {
    return localStorage.getItem("phalanx.session");
  } catch(e) {
    return null;
  }
}

/* show session `id`: its buffers, its pending block, its verbose state */
function select(id) {
  const v = view(id);

  shown = id;
  v.attn = false;
  paintSend(v);
  try {
    localStorage.setItem("phalanx.session", String(id));
  } catch(e) {}

  for(const x of views.values()) {
    x.raw.hidden = x !== v;
    x.transcript.hidden = x !== v;
  }

  if(!v.attached && id != "demo") {
    v.attached = true;
    setLoad(v, 5, "loading");
    sendMsg({ type: "attach", session_id: id });
  }

  paintLoad(v);

  /* nothing of the session shown before stays: every tab is drawn from this session's own state */
  netPrev.clear();
  updateNet(v.net ?? [], v.netReq ?? [], v.netCards);
  renderInspect(v);
  paintQuota(v);
  renderRouting();
  setView(sessions.find(s => s.id == id)?.mock ? "raw" : "monitor");
  if(v.block) showBlock(v.block);
  else hideBlock();
  paintVerbose();
  paintSuggest(v);
  renderSessions();
  scroll();
}

/* ---- right pane: the inspector tabs, state per session (v.insp), see doc/17_ARCHITECTURE.md "Web inspector" ---- */

const RTABS = ["diff", "git", "status", "net", "quota", "context", "ast"];
let rtab = "status";

function showRtab(name) {
  rtab = name;
  for(const b of document.querySelectorAll("#rtabs button")) b.classList.toggle("on", b.dataset.rtab == name);
  for(const k of RTABS) $("rv-" + k).classList.toggle("on", k == name);
}

/* a diff line, plain ('+x', '-x') or numbered ('  12 + x', '   3 - x', '   5   x'): + green, - red, the line number
   in the same theme colour, dimmed */
const dl = line => {
  const m = /^(\s*\d+|\s{2,}) ([+-]) ?/.exec(line);

  if(m) {
    const c = m[2] == "+" ? "add" : "del";
    return `<span class="${c}"><span class="ln">${esc(m[1])}</span>${esc(line.slice(m[1].length))}</span>`;
  }

  const n = /^( {2,}\d+ )( {2}.*)$/.exec(line);
  if(n) return `<span class="ln">${esc(n[1])}</span>${esc(n[2])}`;

  const c = /^\+(?!\+\+)/.test(line) ? "add" : /^-(?!--)/.test(line) ? "del" : /^(@@|diff |index |\+\+\+ |--- )/.test(line) ? "h" : "";
  return c ? `<span class="${c}">${esc(line)}</span>` : esc(line);
};
const diffHtml = text => String(text).split("\n").map(dl).join("\n");
const fmtK = n => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n ?? 0));

function renderOverview(v) {
  const o = v.insp.overview ?? {};
  $("gitdiff").innerHTML = o.gitStat
    ? esc(o.gitStat)
        .replace(/(\d+) insertions?\(\+\)/, '<span class="add">$&</span>')
        .replace(/(\d+) deletions?\(-\)/, '<span class="del">$&</span>')
    : "-";
  $("sockcount").textContent = v.net ? `${v.net.length} open` : "-";
  $("vfsroot").textContent = `vfs ${o.root ?? "-"}`;
}

function renderDiff(v) {
  const d = v.insp.diff ?? [];
  $("rdiff").innerHTML = d.length
    ? d.map(c => `<b>${esc(c.title)}</b> <span class="muted">${c.at ? new Date(c.at).toLocaleTimeString() : ""}</span>\n${diffHtml(c.text)}`).join("\n\n")
    : '<span class="empty">(no file changed yet in this session)</span>';
}

function renderGit(v) {
  const g = v.insp.git;
  $("rgit").innerHTML = g ? diffHtml(g) : '<span class="empty">(no changes)</span>';
}

/* text with SGR colours (the TUI's status pane) as HTML: bold, dim, 16 colours, 24-bit foreground and background */
const BASIC = ["#000", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#ddd"];
/* xterm 256-colour index as a CSS colour */
function xterm(n) {
  if(n < 8) return BASIC[n];
  if(n < 16) return BASIC[n - 8];
  if(n >= 232) {
    const g = 8 + (n - 232) * 10;
    return `rgb(${g},${g},${g})`;
  }

  const k = i => (i ? 55 + i * 40 : 0),
    m = n - 16;

  return `rgb(${k(Math.floor(m / 36))},${k(Math.floor(m / 6) % 6)},${k(m % 6)})`;
}

function ansiHtml(text) {
  let out = "",
    st = {},
    open = false;
  const css = () => [st.fg && `color:${st.fg}`, st.bg && `background:${st.bg}`, st.bold && "font-weight:700", st.dim && "opacity:.6"].filter(Boolean).join(";");

  for(const part of markArt(text).split(/(\x1b\[[0-9;]*[A-Za-z]|[\uE000\uE001])/)) {
    if(part == ART_ON || part == ART_OFF) {
      out += (open ? "</span>" : "") + (part == ART_ON ? '<span class="art">' : "</span>") + (open ? `<span style="${css()}">` : "");
      continue;
    }

    const m = /^\x1b\[([0-9;]*)([A-Za-z])$/.exec(part);
    if(!m) {
      out += esc(part);
      continue;
    }
    if(m[2] != "m") continue;

    const c = m[1] === "" ? [0] : m[1].split(";").map(Number);
    for(let i = 0; i < c.length; i++) {
      const n = c[i];
      if(n == 0) st = {};
      else if(n == 1) st.bold = true;
      else if(n == 2) st.dim = true;
      else if(n == 22) st.bold = st.dim = false;
      else if(n >= 30 && n <= 37) st.fg = BASIC[n - 30];
      else if(n >= 90 && n <= 97) st.fg = BASIC[n - 90];
      else if(n == 39) st.fg = null;
      else if(n == 49) st.bg = null;
      else if(n == 38 || n == 48) {
        if(c[i + 1] == 2) {
          st[n == 38 ? "fg" : "bg"] = `rgb(${c[i + 2]},${c[i + 3]},${c[i + 4]})`;
          i += 4;
        } else if(c[i + 1] == 5) {
          st[n == 38 ? "fg" : "bg"] = xterm(c[i + 2]);
          i += 2;
        }
      }
    }
    out += open ? "</span>" : "";
    open = !!css();
    if(open) out += `<span style="${css()}">`;
  }

  return out + (open ? "</span>" : "");
}

function renderStatus(v) {
  $("rstatus").innerHTML = (v.insp.status ?? []).map(ansiHtml).join("\n") || "(no data yet)";
}

/* the gateway quota: the month budget and the models used today, a meter per window */
function renderQuota(v) {
  const q = v.insp.quota;
  if(!q) return void ($("rquota").innerHTML = '<div class="empty">(no gateway quota: needs a gateway with a dashboard session)</div>');

  const pct = (u, l) => (l > 0 ? Math.round((100 * u) / l) : null);
  /* one window as "label  42% 3.1k/10k" with a meter; null when the model has no such limit */
  const win = (label, w) => {
    if(!w) return "";

    const p = pct(w.used, w.limit);
    const txt = p == null ? fmtK(w.used) : `${fmtK(w.used)} / ${fmtK(w.limit)}`;

    return `<div class="qwin"><span class="ql">${label}</span><span class="bar"><i class="${p >= 90 ? "hot" : ""}" style="width:${Math.min(100, p ?? 0)}%"></i></span><span class="n">${p == null ? "" : p + "% \u00b7 "}${txt}</span></div>`;
  };
  /* the fullest first: what runs out first is on top; the tightest window next to the name */
  const tight = r =>
    [
      ["month", r.month],
      ["tok/min", r.tpm],
      ["req/min", r.rpm],
      ["req/day", r.rpd],
    ]
      .filter(([, w]) => w?.limit > 0)
      .map(([n, w]) => ({ n, p: Math.round((100 * w.used) / w.limit) }))
      .sort((a, b) => b.p - a.p)[0];
  const cards = [...q.rows]
    .sort((a, b) => (tight(b)?.p ?? -1) - (tight(a)?.p ?? -1))
    .map(r => {
      const body = win("month", r.month) + win("tok/min", r.tpm) + win("req/min", r.rpm) + win("req/day", r.rpd);
      const t = tight(r);

      return `<div class="qcard"><div class="qname">${esc(r.id)}${t ? ` <span style="color:${usedHex(t.p)}">(${Math.min(t.p, 100)}% ${t.n})</span>` : ""}</div>${body || '<div class="muted">no limits</div>'}</div>`;
    })
    .join("");
  const t = q.total ? `<div class="qtotal">${win("month", { used: q.total.used, limit: q.total.budget })}<div class="muted">budgeted tokens used</div></div>` : "";

  /* the routing queue: where the next request goes and who comes after, with how full each is */
  const queue = (q.queue ?? []).length
    ? `<div class="qcard"><div class="qname">routing queue</div>${q.queue.map((x, i) => `<div class="qwin"><span class="ql">${i + 1}</span><span>${esc(x.id)}</span><span class="n" style="color:${x.pct == null ? "inherit" : usedHex(x.pct)}">${x.pct == null ? "" : `${Math.min(100, x.pct)}% ${esc(x.what ?? "")}`}${x.state == "limited" ? " \u23f8 limited" : ""}</span></div>`).join("")}</div>`
    : "";

  $("rquota").innerHTML = queue + t + cards;
}

function renderContext(v) {
  const c = v.insp.context;
  if(!c) return void ($("rcontext").innerHTML = '<div class="empty">(no data yet)</div>');

  const rows = c.rows
    .map(
      r =>
        `<div class="ctxrow"><span style="min-width:9em">${esc(r.label)}</span><span class="bar"><i style="width:${Math.min(100, r.percent)}%"></i></span><span class="n">${fmtK(r.tokens)} <span class="pc">${r.percent}%</span></span></div>`,
    )
    .join("");
  const unc = Math.max(0, c.lastPrompt - c.cached);
  const cache = c.lastPrompt
    ? `<div class="muted">last prompt ${fmtK(c.lastPrompt)} tokens: ${fmtK(c.cached)} cached (${Math.round((100 * c.cached) / c.lastPrompt)}%), ${fmtK(unc)} uncached</div>`
    : "";
  const msgs = c.messages
    .map(
      m =>
        `<div class="msg${m.base ? " base" : ""}"><div class="mh"><span class="mi">${m.i}</span><span class="mr">${esc(m.role)}${m.name ? ` <b class="tn" style="color:var(--r-tool-${esc(m.name)}, var(--r-accent, #2dd4bf))">${esc(m.name)}</b>` : ""}</span><span class="mt">${fmtK(m.tokens)}</span></div>${m.preview ? `<div class="pv">${esc(m.preview)}</div>` : ""}</div>`,
    )
    .join("");

  $("rcontext").innerHTML = `<div class="muted">${fmtK(c.total)} tokens in use${c.window ? ` of ${fmtK(c.window)}` : ""}</div>${rows}${cache}<h2>Messages</h2><div class="msgs">${msgs}</div>`;
}

/* a node of the parsed script: objects become <details>, a command shows its argv; blocked commands are red */
function astNode(x, key, blocked) {
  if(x === null || typeof x != "object") return `<div class="leaf">${key ? esc(key) + ": " : ""}${esc(JSON.stringify(x))}</div>`;

  const argv = Array.isArray(x.argv) ? x.argv.join(" ") : "";
  const bad = argv && blocked.some(b => b.command === argv || b.command.includes(argv) || argv.includes(b.command));
  const label = Array.isArray(x) ? `${key ?? "list"} [${x.length}]` : `${key ? esc(key) + ": " : ""}${esc(x.type ?? "node")}${argv ? " " + esc(argv) : ""}`;
  const kids = Object.entries(x)
    .filter(([k]) => !(argv && k == "argv") && k != "type")
    .map(([k, val]) => astNode(val, Array.isArray(x) ? undefined : k, blocked));

  return `<details${bad || kids.length < 6 ? " open" : ""} class="${bad ? "blocked" : ""}"><summary>${bad ? "✗ " : ""}${label}</summary>${kids.join("")}</details>`;
}

function renderAst(v) {
  const a = v.insp.ast;
  if(!a) {
    $("astverdict").textContent = "no script parsed yet";
    $("asttree").innerHTML = "";
    return;
  }

  const blocked = a.blocked ?? [];
  $("astverdict").innerHTML =
    `${a.source == "harness" ? "harness" : "parse"} · <span class="${blocked.length ? "verdict-bad" : "verdict-ok"}">${blocked.length ? `${blocked.length} blocked: ${esc(blocked.map(b => `${b.command} (${b.reason})`).join("; "))}` : "nothing blocked"}</span><br><span class="mono">${esc(a.script ?? "")}</span>`;
  $("asttree").innerHTML = astNode(a.ast, undefined, blocked);
}

const RENDER = { diff: renderDiff, git: renderGit, status: renderStatus, quota: renderQuota, context: renderContext, ast: renderAst };

/* redraws the tabs that `keys` touch (all when omitted) from the state of session v */
function renderInspect(v, keys) {
  const all = !keys;
  const has = k => all || keys.includes(k);

  if(has("overview") || has("context")) renderOverview(v);
  if(has("diff")) renderDiff(v);
  if(has("git")) renderGit(v);
  if(has("status")) renderStatus(v);
  if(has("quota")) {
    renderQuota(v);
    paintQuota(v);
  }
  if(has("context")) renderContext(v);
  if(has("ast")) renderAst(v);
}

/* the mock "local" session of the server sends this old shape; it becomes the overview of that session */
function updateTelemetry(v, t) {
  v.insp.overview = { ...v.insp.overview, ...(t.context_pct != null ? { ctxPct: t.context_pct } : {}), ...(t.git_diff != null ? { gitStat: t.git_diff } : {}) };
  if(t.quota_pct != null) v.quota = t.quota_pct;
  if(isShown(v)) {
    renderOverview(v);
    paintQuota(v);
  }
}

function paintQuota(v) {
  const t = v.insp.quota?.total;
  if(t?.budget > 0) v.quota = Math.round((100 * t.used) / t.budget);

  /* the route's windows by pace (rpm rpd tpm mo): the month on the upper bar (violet), the limit hit first beside it (orange) */
  const route = v.insp.quota?.route ?? [];
  const mo = route.find(w => w.tag == "mo");
  const low = route.find(w => w !== mo);
  const pct = w => Math.round(100 * w.f);
  const txt = w => `${w.tag} ${pct(w)}%${w.hit && w.ttx ? ` \u23f1${w.ttx}` : ""}`;

  $("quota").style.width = `${mo ? Math.min(100, pct(mo)) : (v.quota ?? 0)}%`;
  $("quota2").style.width = `${low ? Math.min(100, pct(low)) : 0}%`;
  $("quotalabel").innerHTML = route.length
    ? `<span class="tagm">${esc(mo ? txt(mo) : "")}</span> <span class="tago">${esc(low ? txt(low) : "")}</span>`
    : v.quota == null
      ? "-"
      : `${v.quota}% of ${v.insp.quota?.total ? "monthly" : "daily"} tokens`;
}

/* ---- network pane: lws sockets pushed once a second, rates worked out here ---- */

const NET_MAX = 10;
const netPrev = new Map(); // "local>peer" -> { t, sent, received }

const fmtBytes = n => (n == null ? "-" : n < 1024 ? `${Math.round(n)}B` : n < 1048576 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`);

/* the kinds and routes of the TUI (lib/tui/net-pane.js TYPES, ROUTES) */
const NET_KINDS = { model: "model", sub: "sub-agent", standby: "standby", explore: "exploration", compact: "compaction", cdp: "CDP", http: "http", tcp: "tcp" };
const NET_ROUTES = { socks: "SOCKS", direct: "DIRECT", mixed: "SOCKS/DIRECT" };

/* one card as the TUI draws it: route chip, kind, state, addresses, traffic, then its requests */
function cardHtml(c, now) {
  const key = `${c.local}>${c.peer}`;
  const p = netPrev.get(key);
  const rate = (cur, was) => (p && now > p.t ? Math.max(0, ((cur - was) * 1000) / (now - p.t)) : 0);
  const up = rate(c.sent, p?.sent),
    down = rate(c.received, p?.received);
  const secs = ms => (ms < 10000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`);
  const busy = c.requests.some(r => !r.done);
  let h = `<div class="sock k-${c.kind}">${c.route ? `<span class="chip ${c.route}">${NET_ROUTES[c.route]}</span> ` : ""}<b>${NET_KINDS[c.kind]}${c.name && c.name != NET_KINDS[c.kind] ? ` · ${esc(c.name)}` : ""}${busy ? " ●" : ""}</b>${c.state ? ` <span class="muted">${esc(c.state)}</span>` : ""}`;

  if(c.local) {
    h += `<br><span class="muted">${esc(c.local)} → ${esc(c.peer)}</span><br><span class="up">↑ ${fmtBytes(c.sent)}</span>${up ? ` <span class="muted">${fmtBytes(up)}/s</span>` : ""}  <span class="down">↓ ${fmtBytes(c.received)}</span>${down ? ` <span class="muted">${fmtBytes(down)}/s</span>` : ""}${c.rtt != null ? ` <span class="muted">rtt ${Number(c.rtt).toFixed(1)}ms</span>` : ""}`;
    netPrev.set(key, { t: now, sent: c.sent, received: c.received });
  }

  for(const r of c.requests) {
    const el = (r.endedAt ?? now) - r.t0;
    const bad = r.error || (r.status && r.status >= 400);
    const target = r.url
      ? `<br><span class="muted">${esc(r.done ? "" : "POST ")}${esc(r.host)}${esc(r.url.replace(/^[a-z]+:\/\/[^/]+/, "") || "/")}${!r.done && r.status ? ` → ${esc(r.status)}` : ""}</span>`
      : "";
    h += `<hr>${r.done ? `<span class="${bad ? "err" : "ok"}">${bad ? "✗" : "✔"}</span> ${esc(r.status ?? "")} ${secs(el)} <span class="muted">↓ ${fmtBytes(r.bytesIn ?? 0)}</span> ${esc(r.model ?? "?")}` : `<b>${esc(r.phase ?? "waiting")}</b> <span class="muted">${esc(r.label)}</span> ${esc(r.model ?? "?")} ${secs(el)}${r.ttfbMs != null ? ` <span class="muted">headers ${secs(r.ttfbMs)}</span>` : ""}${r.chunks ? ` <span class="muted">${r.chunks} chunks</span>` : ""}`}${target}${r.error ? `<br><span class="err">${esc(r.error)}</span>` : ""}${r.subject ? `<br><span class="muted">↑</span> <span class="subj">${esc(r.subject)}${!r.done && r.bytesOut ? ` · ${fmtBytes(r.bytesOut)}` : ""}</span>` : ""}${!r.done && r.tail ? `<br><span class="muted">↓</span> <span class="tail">${esc(r.tail)}</span>` : ""}`;
  }

  return `${h}</div>`;
}

function updateNet(socks, reqs = [], cards = null) {
  const now = Date.now();

  if(cards) {
    const html = cards.map(c => cardHtml(c, now));
    const kinds = [...new Set(cards.map(c => c.kind))];
    const routes = [...new Set(cards.map(c => c.route).filter(Boolean))];
    const live = new Set(cards.filter(c => c.local).map(c => `${c.local}>${c.peer}`));
    for(const k of netPrev.keys()) if(!live.has(k)) netPrev.delete(k);
    $("pane-network").querySelector(".content").innerHTML = cards.length
      ? `<div class="legend">${kinds.map(k => `<span class="chip k-${k}">${NET_KINDS[k]}</span>`).join(" ")} ${routes.map(r => `<span class="chip ${r}">${NET_ROUTES[r]}</span>`).join(" ")}</div>${html.join("")}`
      : "no sockets";
    return;
  }

  const seen = new Set();
  const rows = [];

  for(const s of socks.slice(0, NET_MAX)) {
    const key = `${s.local}>${s.peer}`;
    const p = netPrev.get(key);
    const up = p && now > p.t ? Math.max(0, ((s.bytesSent - p.sent) * 1000) / (now - p.t)) : 0;
    const down = p && now > p.t ? Math.max(0, ((s.bytesReceived - p.received) * 1000) / (now - p.t)) : 0;
    const socks5 = /:9050$/.test(s.peer);
    const bad = s.state && s.state != "ESTAB";
    const port = /:(\d+)$/.exec(s.peer)?.[1];
    const kind = port == "9222" ? "cdp" : ["11434", "3001"].includes(port) ? "model" : ["80", "443", "8080"].includes(port) ? "http" : "tcp";

    seen.add(key);
    netPrev.set(key, { t: now, sent: s.bytesSent, received: s.bytesReceived });
    rows.push(
      `<div class="sock k-${kind}"><span class="chip ${socks5 ? "socks" : "direct"}">${socks5 ? "SOCKS" : "DIRECT"}</span> ${esc(s.protocol ?? "")} ${bad ? '<span class="err">✗</span> ' : ""}${esc(s.state ?? "")}<br>${esc(s.local)} → ${esc(s.peer)}<br><span class="up">↑${fmtBytes(s.bytesSent)} ${fmtBytes(up)}/s</span> <span class="down">↓${fmtBytes(s.bytesReceived)} ${fmtBytes(down)}/s</span>${s.rtt != null ? ` rtt ${Number(s.rtt).toFixed(1)}ms` : ""}</div>`,
    );
  }

  for(const k of netPrev.keys()) if(!seen.has(k)) netPrev.delete(k);
  /* the requests, as in the TUI network pane: running ones first, then the finished, newest first */
  const secs = ms => (ms < 10000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`);
  const reqRows = [...reqs]
    .sort((a, b) => a.done - b.done || (b.endedAt ?? now) - (a.endedAt ?? now))
    .slice(0, 8)
    .map(r => {
      const el = (r.endedAt ?? now) - r.t0;
      const bad = r.error || (r.status && r.status >= 400);
      const head = r.done
        ? `<span class="${bad ? "err" : "ok"}">${bad ? "✗" : "✔"}</span> ${esc(r.status ?? "")} ${secs(el)} ↓${fmtBytes(r.bytesIn ?? 0)} ${esc(r.model ?? "?")}`
        : `<b>${esc(r.phase ?? "waiting")}</b> <span class="muted">${esc(r.label)}</span> ${esc(r.model ?? "?")} ${secs(el)}${r.chunks ? ` · ${r.chunks} chunks` : ""}`;
      return `<div class="sock k-model">${head}${r.error ? `<br><span class="err">${esc(r.error)}</span>` : ""}${r.subject ? `<br><span class="up">↑ ${esc(r.subject)}</span>` : ""}${!r.done && r.tail ? `<br><span class="down">↓ ${esc(r.tail)}</span>` : ""}</div>`;
    });
  $("pane-network").querySelector(".content").innerHTML = rows.join("") + (socks.length > NET_MAX ? `<div class="muted">+${socks.length - NET_MAX} more</div>` : "") + reqRows.join("") || "no sockets";
}

function setView(v) {
  $("middle").dataset.view = v;
  $("viewbtn").classList.toggle("on", v == "raw");
  $("viewbtn").textContent = v == "monitor" ? "Monitor" : "Raw";
}

/* the model table of the shown session (the 'models' event: rows of /model next, the model in use, the /model a,b,c
   scope): filtered by the box, the short list (warm, verified lately, rated well) or all; "use" sends /model NAME,
   "pin" adds or removes the model from the scope (/model a,b,c, or /model scope off when none is left) */
/* asks a session that can answer (hello caps) for its model list when we have none, at most every 3 s */
function askModels(v) {
  if(!v || v.models || !v.caps?.includes("get_models") || Date.now() - (v.modelsAsked ?? 0) < 3000) return;
  v.modelsAsked = Date.now();
  sendMsg({ type: "get_models", session_id: v.id });
}

setInterval(() => {
  for(const v of views.values()) askModels(v);
}, 2000);

/* model strength colours, as in the TUI (repl.js STRENGTH_COLORS): tier 0 violet ... tier 9 green */
const STRENGTH_COLORS = ["#8b5cf6", "#a855f7", "#d946ef", "#ec4899", "#f43f5e", "#ef4444", "#f97316", "#eab308", "#84cc16", "#22c55e"];
const strengthHex = tier => STRENGTH_COLORS[Math.max(0, Math.min(9, Math.round(tier ?? 9)))] ?? "inherit";

/* quota left, as in the TUI: green plenty, yellow less, orange little, red (nearly) depleted */
/* colour of a percent USED: green up to 50, then yellow, orange, red at 100 */
const usedHex = p => (p <= 50 ? "#4ade80" : p < 75 ? "#eab308" : p < 100 ? "#f97316" : "#ef4444");

/* the column the model table is sorted by, highest first (rate until another header is tapped) */
let sortBy = "rate";

function renderRouting() {
  const v = views.get(shown);
  const body = $("routing").tBodies[0];
  const m = v?.models;

  if(!m) return void (body.innerHTML = `<tr><td colspan="7" class="muted">no model list yet${v && !v.caps?.includes("get_models") ? " (this session is older: /restart it)" : ""}</td></tr>`);

  const q = $("mq").value.trim().toLowerCase();
  const pinned = new Set(m.scope);
  const ago = t => {
    const s = (Date.now() - t) / 1000;
    return s < 90 ? `${Math.round(s)}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
  };
  const rows = m.rows.filter(r => (r.likely || $("mall").checked || r.name == m.current || pinned.has(r.name)) && (!q || `${r.name} ${r.platforms.join(" ")}`.toLowerCase().includes(q)));

  if(sortBy) {
    const key = { rate: r => r.rating, model: r => r.name, context: r => r.ctx, quota: r => quotaOf(r.name)?.left }[sortBy];
    const cmp = (a, b) => (typeof a == "string" ? a.localeCompare(b) : a - b);

    /* descending; rows without a value go last */
    rows.sort((a, b) => {
      const x = key(a),
        y = key(b);

      return x == null ? (y == null ? 0 : 1) : y == null ? -1 : cmp(y, x);
    });
  }
  for(const h of document.querySelectorAll("#routing th [data-sort]")) h.classList.toggle("on", h.dataset.sort == sortBy);

  /* the routes of /route (auto, auto:smart, gateway profiles) come first; a tap runs their command */
  const routeRows = (m.routes ?? [])
    .filter(r => !q || `${r.name} ${r.text}`.toLowerCase().includes(q))
    .map(r => {
      const on = r.name == m.current;

      return `<tr class="route${on ? " cur" : ""}" data-cmd="${esc(r.cmd)}"><td>${on ? '<div class="inuse" title="in use">\u25b6</div>' : ""}</td><td colspan="2"><div class="l"><span class="mname rname">${esc(r.name)}</span></div><div class="l muted"><span>${esc(r.text)}</span></div></td></tr>`;
    })
    .join("");

  body.innerHTML =
    routeRows +
      rows
        .map(r => {
          const on = r.name == m.current;
          const sel = pinned.has(r.name);
          const ctx = r.ctx ? `${r.ctx >= 1e6 ? `${(r.ctx / 1e6).toFixed(1)}M` : `${Math.round(r.ctx / 1e3)}k`}` : "";
          const caps = r.caps.join(" ");
          const seen = r.warm ? '<span class="age">warm</span>' : r.seenAt ? `<span class="age">\u2714 ${ago(r.seenAt)}</span>` : '<span class="muted">?</span>';
          const q = quotaOf(r.name);
          const left = q?.left == null ? '<span class="muted">-</span>' : `<span style="color:${usedHex(100 - q.left)}" title="quota used">(${100 - q.left}%)</span>`;

          return `<tr class="${on ? "cur" : ""}${sel ? " sel" : ""}" data-name="${esc(r.name)}"><td>${r.rating ?? ""}${on ? '<div class="inuse" title="in use">\u25b6</div>' : ""}</td><td><div class="l"><span class="mname" style="color:${strengthHex(r.tier)}">${esc(r.name)}</span><span class="r">${ctx}</span></div><div class="l muted"><span class="mprov">${esc(r.platforms.slice(0, 2).join(","))}</span><span class="r caps">${esc(caps)}</span></div></td><td>${left}<div class="muted">${seen}</div></td></tr>`;
        })
        .join("") || '<tr><td colspan="3" class="muted">no match</td></tr>';
}

/* quota left of a model from /quota.json (the server asks the gateway): by name, else by the last path segment */
let quota = { models: {} };
const quotaOf = name => quota.models[name] ?? quota.models[name.split("/").pop()];

async function loadQuota() {
  try {
    const r = await fetch("quota.json", { cache: "no-store" });
    if(r.ok) {
      quota = await r.json();
      renderRouting();
    }
  } catch {}
}

loadQuota();
setInterval(loadQuota, 30000);

$("routing").tHead.onclick = e => {
  const h = e.target.closest("[data-sort]");

  if(!h) return;
  sortBy = h.dataset.sort;
  renderRouting();
};
$("mq").oninput = renderRouting;
$("mall").onchange = renderRouting;
/* the model table: a tap uses the model (/model NAME); a long press or a quick double tap selects or deselects it
   (the selection is the /model a,b,c scope; none left: /model scope off) */
function toggleSelect(name) {
  const v = views.get(shown);

  if(!v?.models) return;

  const scope = new Set(v.models.scope);

  scope.has(name) ? scope.delete(name) : scope.add(name);
  sendMsg({ type: "input", session_id: v.id, data: scope.size ? `/model ${[...scope].join(",")}\n` : "/model scope off\n" });
}

{
  const tbl = $("routing");
  let press = null,
    tap = null,
    swallow = false;

  const rowName = e => e.target.closest("tr[data-name]")?.dataset.name;
  const stop = () => {
    clearTimeout(press);
    press = null;
  };

  tbl.onpointerdown = e => {
    const name = rowName(e);

    stop();
    if(name)
      press = setTimeout(() => {
        press = null;
        swallow = true;
        toggleSelect(name);
      }, 550);
  };
  tbl.onpointerup = stop;
  tbl.onpointercancel = stop;
  tbl.onpointermove = e => {
    if(Math.abs(e.movementX) + Math.abs(e.movementY) > 3) stop();
  };
  tbl.oncontextmenu = e => e.preventDefault();
  tbl.onclick = e => {
    const name = rowName(e);
    const v = views.get(shown);
    const cmd = e.target.closest("tr[data-cmd]")?.dataset.cmd;

    if(cmd && v) return void sendMsg({ type: "input", session_id: v.id, data: `${cmd}\n` });

    if(swallow) return void (swallow = false);
    if(!name || !v?.models) return;
    if(tap?.name == name) {
      clearTimeout(tap.t);
      tap = null;
      return toggleSelect(name);
    } // second tap: select
    if(tap) clearTimeout(tap.t);
    tap = {
      name,
      t: setTimeout(() => {
        tap = null;
        sendMsg({ type: "input", session_id: v.id, data: `/model ${name}\n` });
      }, 300),
    };
  };
}

/* ---- websocket ---- */

function wsUrl() {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  // Ensure directory base ends with '/' so `new URL('ws', base)` resolves to `<base>/ws`
  const dir = location.pathname.replace(/[^/]*\.html$/, ""); // console.html?view=chat is opened by name
  const basePath = dir.endsWith("/") ? dir : `${dir}/`;
  return new URL("ws", `${proto}//${location.host}${basePath}`).toString();
}

function sendMsg(m) {
  if(ws && ws.readyState == 1) ws.send(JSON.stringify(m));
}

function connect() {
  if(reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if(ws && (ws.readyState == 0 || ws.readyState == 1)) return;

  $("wsstate").textContent = "connecting";
  const url = wsUrl();
  const sock = window.phalanxSocket?.() ?? new WebSocket(url);
  ws = sock;

  sock.onopen = () => {
    if(ws !== sock) return;
    $("wsstate").textContent = "open";
    sendMsg({ type: "list" });
    sendMsg({ type: "bridge_status" });
    askBacklog();
  };

  sock.onclose = () => {
    if(ws !== sock) return;
    ws = null;
    listed = false;
    paintPick();
    stale = [...views].filter(([, v]) => v.attached).map(([id]) => id);
    $("wsstate").textContent = "closed";
    staleAsks();
    reconnectTimer = setTimeout(connect, 2000);
  };

  sock.onerror = () => {
    if(ws !== sock) return;
    $("wsstate").textContent = "error";
  };

  sock.onmessage = e => {
    if(ws !== sock) return;
    const m = JSON.parse(e.data);
    const v = m.session_id != null ? view(String(m.session_id)) : null;

    switch (m.type) {
      case "sessions_list": {
        const first = !sessions.length;
        const was = sessions;
        sessions = m.data;
        syncBridgeStatus();
        listed = true;
        followRestarts(was);
        reattach(stale.splice(0));
        renderSessions();
        connectLinked();
        if(first && sessions.length && !chatView) select(sessions.find(s => s.id == savedSession())?.id ?? sessions[0].id);
        break;
      }
      /* the messages of one session are handled in order: history draws in chunks, what follows waits for it */
      case "session_moved":
        sessions = m.list ?? sessions;
        moveView(m.session_id, m.to);
        renderSessions();
        break;
      case "output":
        queue(v, () => {
          v.mirror = !!m.llm;
          feed(v, m.data);
        });
        break; // llm: text of the gateway proxy, not a session's own output
      case "history":
        queue(v, () => history(v, m));
        break;
      case "event":
        queue(v, () => sessionEvent(v, m.data));
        break;
      case "load":
        queue(v, () => setLoad(v, m.pct, m.label));
        break;
      case "telemetry":
        updateTelemetry(v, m.data);
        break;
      case "net_state":
        v.net = m.data;
        v.netReq = m.requests ?? [];
        v.netCards = m.cards;
        if(isShown(v)) {
          updateNet(m.data, v.netReq, v.netCards);
          renderOverview(v);
        }
        renderSessions();
        break;
      case "models":
        v.models = m.data;
        for(const r of m.data.rows ?? []) {
          modelTiers.set(r.name, r.tier);
          modelTiers.set(r.name.split("/").pop(), r.tier);
        }
        if(isShown(v)) {
          renderRouting();
          paintSend(v); // the image button follows the model in use
        }
        break;
      case "theme":
        applyTheme(m.data.types ?? m.data, m.data.roles);
        setInstant(m.data.instant);
        break;
      case "inspect":
        Object.assign(v.insp, m.data);
        if(isShown(v)) {
          renderInspect(v, Object.keys(m.data));
          if("queued" in m.data) paintQueue(v);
        }
        break;

      case "backlog": {
        window.phalanxAgentBar?.backlog(m.data);
        break;
      }

      case "bridge_status": {
        bridgeEntries = Array.isArray(m.data) ? m.data : [];
        syncBridgeStatus();
        break;
      }
    }
  };
}

/* the TUI theme's panel types as CSS variables (doc/17_ARCHITECTURE.md, "Web UI follows the TUI theme"):
   --p-<type>-ink the border colour, --p-<type>-line the box line, --p-<type>-bg the fill; "." is "-" */
/* the default tool colours of lib/palette.js, used until a session sends its own (an older session sends none) */
const TOOL_DEFAULTS = {
  read_file: "#3ed610",
  list_directory: "#10a0ff",
  grep: "#3e6efa",
  write_file: "#b40035",
  edit_file: "#ff8000",
  insert_above: "#cec03f",
  run_command: "#e52087",
  ask_user: "#8d1fff",
  for_each: "#96c507",
  spawn_agent: "#6148ff",
};
for(const [n, c] of Object.entries(TOOL_DEFAULTS)) document.documentElement.style.setProperty(`--r-tool-${n}`, c);

function applyTheme(types, roles) {
  const root = document.documentElement.style;

  /* the colours the TUI context pane uses: index, token size, bar, a tool's name */
  if(roles) {
    root.setProperty("--r-accent", roles.accent);
    (roles.stops ?? []).forEach((c, i) => root.setProperty(`--r-stop${i}`, c));
    root.setProperty("--r-numbers", roles.numbers);
    root.setProperty("--r-tokens", roles.tokens);
    for(const [n, c] of Object.entries(roles.tools ?? {})) root.setProperty(`--r-tool-${n}`, c);
  }

  for(const [name, t] of Object.entries(types ?? {})) {
    const k = `--p-${name.replace(/\./g, "-")}`;
    root.setProperty(`${k}-ink`, t.border);
    root.setProperty(`${k}-line`, t.mode === "fill" ? t.fill : t.border);
    root.setProperty(`${k}-bg`, t.mode === "border" ? "transparent" : t.fill);
  }
}

renderRouting();

for(const b of document.querySelectorAll("#rtabs button")) b.onclick = () => showRtab(b.dataset.rtab);

for(const b of document.querySelectorAll("#tabs button"))
  b.onclick = () => {
    for(const x of document.querySelectorAll("#tabs button, #grid > .pane")) x.classList.toggle("active", x === b || x.id === b.dataset.pane);
  };

/* dark / light: data-theme on <html> (set early in console.html), kept in localStorage */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  $("themebtn").textContent = t == "light" ? "Dark" : "Light";
  try {
    localStorage.setItem("phalanx.theme", t);
  } catch(e) {}
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t == "light" ? "#f5f5f5" : "#0a0a0a");
}
$("themebtn").onclick = () => setTheme(document.documentElement.dataset.theme == "light" ? "dark" : "light");
setTheme(document.documentElement.dataset.theme == "light" ? "light" : "dark");
$("viewbtn").onclick = () => setView($("middle").dataset.view == "monitor" ? "raw" : "monitor");
setView("raw");

$("verbose").onclick = toggleVerbose;
/* a popped view has no chooser button: it drops the session for the first screen */
$("spbtn").onclick = () => {
  if(!window.phalanxPopped) return openPick($("sppop").hidden);
  shown = null;
  openPick(true);
};
$("spq").oninput = paintPick;
if(chatView) openPick(true);
$("spq").onkeydown = e => {
  if(e.key == "Escape") openPick(false);
  if(e.key == "Enter") $("splist").querySelector("li[data-id]")?.click();
};
$("splist").onclick = e => {
  const li = e.target.closest("li[data-id]");

  if(!li) return;
  select(li.dataset.id);
  openPick(false);
};
document.addEventListener("click", e => {
  if(!$("sppop").hidden && !e.target.closest("#sessionpick")) openPick(false);
});
$("sessions").onclick = e => {
  const li = e.target.closest("li");
  if(li) select(li.dataset.id);
};

$("inputbar").onsubmit = e => {
  e.preventDefault();
  const v = views.get(shown);
  const lines = $("input")
    .value.split("\n")
    .map(l => l.trimEnd())
    .filter(l => l.trim());

  const pics = (v?.pics ?? []).filter(p => p.path);

  if((!lines.length && !pics.length) || !v) return;
  if(lines.length == 1 && opensForm(lines[0])) return;
  if(v.pics?.some(p => !p.path && !p.error)) return; // an upload is still running: Send again in a moment
  const files = pics.map(p => p.path);
  const shots = pics.map(p => p.url);
  const sees = seesImages(v);
  const takes = text => (text.startsWith("/") ? /^\/image\s/.test(text) : sees);
  /* a pasted block of commands is one line each: each runs, or waits, on its own */
  for(const text of lines.length ? lines : [""]) {
    if(/^\/ping(\s|$)/.test(text)) {
      /* out-of-band: the payload is JSON when it parses, else a string; the model never sees it */
      const raw = text.replace(/^\/ping\s*/, "");
      let payload = raw;

      try {
        payload = JSON.parse(raw);
      } catch {}
      sendMsg({ type: "ping", session_id: v.id, payload });
      mon(v, "uprompt", promptHtml(esc(text)));
      continue;
    }

    formMod?.remember(text, shownName());
    inHistAdd(text);
    term(v, `> ${text}\n`);
    /* the images go with the first line that is not a command */
    const mine = takes(text) ? files.splice(0) : [];
    const seen = takes(text) ? shots.splice(0) : [];
    const d = mon(v, "uprompt", promptHtml(esc(text)) + (seen.length ? `<div class="pimgs">${seen.map(u => `<img src="${u}">`).join("")}</div>` : ""));

    if(v.busy && !isInstant(text)) d.classList.add("queued");
    (v.sent ??= []).push(text.trim()); // shown again if a history reload rebuilds the transcript before the turn is saved
    sendMsg({ type: "input", session_id: v.id, data: `${text}\n`, ...(mine.length ? { files: mine } : {}) });
  }
  v.pics = pics.filter(p => files.includes(p.path)); // what no line took stays
  $("input").value = "";
  v.suggest = "";
  paintSuggest(v);
  paintSend(v);
  paintCmds();
};
/* command lines of the setup form: into the message box, sent by hand.
   none clears only what the form wrote there */
let composed = "";
window.phalanxCompose = lines => {
  const text = lines.join("\n");

  if(!text && $("input").value != composed) return;
  /* a typed message it replaces comes back with Up */
  if($("input").value.trim() && $("input").value != composed) inHistAdd($("input").value);
  $("input").value = composed = text;
  formFor = "";
  $("cmdform").hidden = $("cmdpop").hidden = true;
  paintSend(views.get(shown));
};

$("input").oninput = () => {
  paintSend(views.get(shown));
  paintCmds();
};

/* the form of /brief, /handoff, /agent and /review (lib/form/web.js): open once
   a blank follows the command, or when the bare command is sent */
let formMod = null, // null until loaded: commands are then sent as typed
  formFor = ""; // the bare command the form was opened for

import("./lib/form/web.js").then( m => (formMod = m), e => console.warn("command forms:", e), );

function paintCmdForm() {
  const text = $("input").value;
  const bare = text.trim() == formFor && formFor != "";

  if(!bare && !text.startsWith(`${formFor} `)) formFor = "";

  const want = bare || formFor || /^\/(brief|handoff|agent|review) [^\n]*$/.test(text);
  const open =
    !!want &&
    !!formMod?.paintForm($("cmdform"), text, line => {
      $("input").value = line;
      /* stays open when the line is back to the bare command */
      formFor = line.split(/\s/)[0];
      paintSend(views.get(shown));
      paintCmds();
    });

  $("cmdform").hidden = !open;
  return open;
}

const shownName = () => sessions.find(s => s.id == shown)?.name ?? shown;

/* true when a bare command opened its form and is not to be sent yet */
function opensForm(text) {
  if(!formMod || formFor == text || !/^\/(brief|handoff|agent|review)$/.test(text)) return false;

  formFor = text;
  $("input").value = formMod.recall(text, shownName());
  paintCmds();
  return !$("cmdform").hidden;
}

/* slash popup above the input: "/" as first character lists the commands, "/mode " their arguments.
 *
 *   "/mo"      /mode, /model, /mouse   (name starts with it)
 *   "/mode p"  plan                    (argument words of /mode)
 */
let cmdItems = [],
  cmdSel = 0;

function cmdMatches(text) {
  if(!text.startsWith("/") || text.includes("\n") || typeof SLASH == "undefined") return [];
  const m = /^(\/\S*)(?:\s+(.*))?$/.exec(text);

  if(!m) return [];
  const [, name, rest] = m;

  if(rest === undefined) {
    const low = name.toLowerCase();
    const starts = SLASH.filter(c => c[0].startsWith(low));
    const items = starts.length ? starts : SLASH.filter(c => c[0].includes(low.slice(1)));

    return items.map(c => ({ base: c[0], insert: c[0] + (c[3] || /[ \[]/.test(c[1].slice(c[0].length)) ? " " : ""), name: c[0], syn: c[1], desc: c[2] }));
  }
  const c = SLASH.find(c => c[0] == name.toLowerCase());

  if(!c) return [];
  const low = rest.toLowerCase();
  const args = (c[3] ?? []).filter(a => a.startsWith(low) && a != low);

  return args.map(a => ({ base: `${c[0]} ${a}`, insert: `${c[0]} ${a}`, name: a, syn: c[1], desc: c[2] }));
}

/* the synopsis with each argument word that has a completion as a tappable span: "[usage|status]" */
function synHtml(it) {
  const cmd = SLASH.find(c => c[0] == it.base.split(" ")[0]);
  const words = new Set(cmd?.[3] ?? []);

  return esc(it.syn).replace(/[A-Za-z][\w-]*/g, (w, at, all) => (at > 0 && words.has(w) ? `<a class="sw" data-w="${w}">${w}</a>` : w));
}

function paintCmds() {
  const pop = $("cmdpop");
  const text = $("input").value;
  const c = SLASH.find(c => text.toLowerCase().startsWith(`${c[0]} `));

  /* the form covers the completions */
  cmdItems = paintCmdForm() ? [] : cmdMatches(text);
  cmdSel = Math.min(cmdSel, Math.max(0, cmdItems.length - 1));
  pop.hidden = !cmdItems.length;
  if(!cmdItems.length) return;
  const sel = cmdItems[cmdSel];
  const li = cmdItems.map((it, i) => `<li data-i="${i}"${i == cmdSel ? ' class="on"' : ""}><span class="cn">${esc(it.name)}</span>${c ? "" : `<span class="cd">${esc(it.desc)}</span>`}</li>`);

  pop.innerHTML = `<ul>${li.join("")}</ul><div class="cs"><b>${synHtml(sel)}</b> <span>${esc(sel.desc)}</span></div>`;
  pop.querySelector("li.on")?.scrollIntoView({ block: "nearest" });
}

function pickCmd(i) {
  const it = cmdItems[i];

  if(!it) return;
  $("input").value = it.insert;
  $("input").focus();
  paintSend(views.get(shown));
  paintCmds();
}

$("cmdpop").onmousedown = e => e.preventDefault();
$("cmdpop").onclick = e => {
  const sw = e.target.closest("a.sw");

  if(sw) {
    const cmd = cmdItems[cmdSel]?.base.split(" ")[0];

    $("input").value = `${cmd} ${sw.dataset.w}`;
    $("input").focus();
    paintSend(views.get(shown));
    return void paintCmds();
  }
  const li = e.target.closest("li[data-i]");

  if(li) pickCmd(+li.dataset.i);
};
/* images for the next prompt: only when the model in use takes them (caps "img" of its /model row). Each file is
   POSTed to /upload at once; the line then carries the saved paths and the session attaches them (doc/09_MODALITIES.md). */
const seesImages = v => {
  const m = v?.models;

  return !!m?.rows?.find(r => r.name == m.current)?.caps?.includes("img");
};

function paintAttach(v) {
  const ok = seesImages(v);
  const pics = v ? (v.pics ??= []) : [];

  $("attach").hidden = !v;
  $("attach").title = ok ? "Attach an image (or paste / drop one)" : "Attach a picture for /image: this model reads none";
  $("pics").hidden = !pics.length;
  $("pics").innerHTML = pics
    .map((p, i) => `<div class="pic${p.path ? "" : p.error ? " bad" : " up"}" title="${esc(p.error ?? p.name)}"><img src="${p.url}"><b data-i="${i}">\u00d7</b></div>`)
    .join("");
}

async function addPics(v, list) {
  if(!v) return;
  for(const f of list) {
    if(!f.type.startsWith("image/")) continue;
    const name = /\.(png|jpe?g|webp|gif)$/i.test(f.name) ? f.name : `pasted.${f.type.split("/")[1].replace("jpeg", "jpg")}`;
    const p = { name, url: URL.createObjectURL(f) };

    (v.pics ??= []).push(p);
    paintAttach(v);
    try {
      p.path = await uploadPicture(f, name);
    } catch(e) {
      p.error = String(e.message ?? e);
    }
    if(isShown(v)) paintAttach(v);
  }
}

$("attach").onclick = () => $("file").click();

/* pictures in the web app: image-ui.js, loaded when first wanted */
let pictureUi = null;

const putLine = text => {
  $("input").value = text;
  $("input").focus();
  $("input").oninput();
};

async function uploadPicture(blob, name) {
  const base = `${location.protocol}//${location.host}${location.pathname.endsWith("/") ? location.pathname : `${location.pathname}/`}`;
  const r = await (await fetch(new URL(`upload?name=${encodeURIComponent(name)}`, base), { method: "POST", body: blob })).json();

  if(!r.path) throw new Error(r.error ?? "upload failed");
  return r.path;
}

const picUi = () =>
  (pictureUi ??= import("./image-ui.js").then(m =>
    m.pictures({
      put: putLine,
      line: () => $("input").value,
      attach: () => $("file").click(),
      upload: uploadPicture,
      cancel: id => shown && sendMsg({ type: "input", session_id: shown, data: `/image cancel ${id}\n` }),
    }),
  ));

$("gallery").onclick = () => picUi().then(ui => ui.open());
$("file").onchange = () => {
  addPics(views.get(shown), [...$("file").files]);
  $("file").value = "";
};
$("pics").onclick = e => {
  const v = views.get(shown);
  const b = e.target.closest("b[data-i]");

  if(v && b) {
    v.pics.splice(+b.dataset.i, 1);
    paintAttach(v);
  }
};
$("input").onpaste = e => {
  const imgs = [...(e.clipboardData?.files ?? [])].filter(f => f.type.startsWith("image/"));

  if(imgs.length && views.get(shown)) {
    e.preventDefault();
    addPics(views.get(shown), imgs);
  }
};
$("inputbar").ondragover = e => {
  if(!views.get(shown) || ![...(e.dataTransfer?.types ?? [])].includes("Files")) return;
  e.preventDefault();
  $("inputbar").classList.add("drop");
};
$("inputbar").ondragleave = () => $("inputbar").classList.remove("drop");
$("inputbar").ondrop = e => {
  $("inputbar").classList.remove("drop");
  if(!views.get(shown)) return;
  e.preventDefault();
  addPics(views.get(shown), [...e.dataTransfer.files]);
};
$("stop").onclick = () => {
  const v = views.get(shown);

  if(v) sendMsg({ type: "input", session_id: v.id, data: "/stop\n" });
};
/* input history: Up / Down on the first / last line of the box walk the lines sent from here
 * (all sessions, kept in localStorage); the line being typed comes back after the newest. */
const IN_HIST_MAX = 200;
let inHist = [],
  inPos = -1, // -1: not browsing
  inDraft = "";

try {
  inHist = JSON.parse(localStorage.getItem("phalanx.inputHistory") || "[]").filter(t => typeof t == "string");
} catch {}

function inHistAdd(text) {
  inPos = -1;
  if(inHist[inHist.length - 1] != text) inHist.push(text);
  if(inHist.length > IN_HIST_MAX) inHist.splice(0, inHist.length - IN_HIST_MAX);
  try {
    localStorage.setItem("phalanx.inputHistory", JSON.stringify(inHist));
  } catch {}
}

/* true when the key was taken: Up needs the caret on the first line, Down on the last */
function inHistKey(e) {
  const el = $("input");

  if(e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || el.selectionStart != el.selectionEnd) return false;
  const up = e.key == "ArrowUp";

  if((up ? el.value.slice(0, el.selectionStart) : el.value.slice(el.selectionEnd)).includes("\n")) return false;
  if(up ? !inHist.length || inPos == 0 : inPos < 0) return false;
  if(inPos < 0) {
    inDraft = el.value;
    inPos = inHist.length;
  }
  inPos += up ? -1 : 1;
  el.value = inPos >= inHist.length ? ((inPos = -1), inDraft) : inHist[inPos];
  el.setSelectionRange(el.value.length, el.value.length);
  el.oninput();
  return true;
}

$("input").onkeydown = e => {
  const v = views.get(shown);

  /* Tab on the empty line takes the suggested prompt, like the TUI */
  if(e.key == "Tab" && !e.shiftKey && !$("input").value && v?.suggest) {
    e.preventDefault();
    $("input").value = v.suggest;
    v.suggest = "";
    paintSuggest(v);
    return;
  }
  if(cmdItems.length && !$("cmdpop").hidden) {
    const n = cmdItems.length;

    if(e.key == "ArrowDown" || e.key == "ArrowUp") {
      e.preventDefault();
      cmdSel = (cmdSel + (e.key == "ArrowDown" ? 1 : n - 1)) % n;
      return void paintCmds();
    }
    if(e.key == "Escape") {
      e.preventDefault();
      cmdItems = [];
      return void ($("cmdpop").hidden = true);
    }
    /* Tab always completes; Enter completes unless the line already is the item */
    const it = cmdItems[cmdSel];

    if((e.key == "Tab" && !e.shiftKey) || (e.key == "Enter" && !e.shiftKey && $("input").value.trim().toLowerCase() != it.base)) {
      e.preventDefault();
      return void pickCmd(cmdSel);
    }
  }
  /* Up on an empty input pulls the newest queued prompt back, like the TUI */
  if(e.key == "ArrowUp" && !$("input").value && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    const text = pullQueued(v);

    if(text !== false) {
      e.preventDefault();
      $("input").value = text;
      $("input").setSelectionRange(text.length, text.length);
      $("input").oninput();
      return;
    }
  }
  if((e.key == "ArrowUp" || e.key == "ArrowDown") && inHistKey(e)) return void e.preventDefault();
  if(e.key == "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("inputbar").requestSubmit();
  }
};

$("yes").onclick = () => decide(true);
$("no").onclick = () => decide(false);
addEventListener("keydown", e => {
  /* y and n typed into any text box are text, not an answer */
  if($("modal").hidden || e.target.closest?.("input, textarea")) return;
  if(/^y$/i.test(e.key)) decide(true);
  if(/^n$/i.test(e.key)) decide(false);
});

if(new URLSearchParams(location.search).has("demo")) {
  const v = view("demo");
  v.insp = {
    overview: { ctxPct: 41, gitStat: "2 files changed, 455 insertions(+), 97 deletions(-)", root: "/demo" },
    ast: { source: "harness", script: DEMO.script, ast: DEMO.ast, blocked: DEMO.blocked },
    status: ["● demo session", "for        0s"],
  };
  v.quota = 62;
  select("demo");
  block(v, DEMO);
}

connect();
/* the elapsed time of a running request counts on, though no net_state arrives while nothing changes */
setInterval(() => {
  const v = views.get(shown);
  if(v?.netReq?.some(r => !r.done)) updateNet(v.net ?? [], v.netReq, v.netCards);
}, 1000);
setInterval(() => sendMsg({ type: "list" }), 5000); // sessions started later show up

/* ---- self update: web/version.json {build, notes}, written by cmake --install ---- */

const SHELL_FILES = ["./", "app.js", "chat-view.js", "lib/form/web.js", "style.css", "quips.js", "sw.js", "manifest.webmanifest", "icon.svg", "icon-192.png", "icon-512.png"];
const BUILD_KEY = "phalanx.build";
let runningBuild = 0;
let updating = false;

const store = {
  get: k => {
    try {
      return localStorage.getItem(k);
    } catch(e) {
      return null;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch(e) {}
  },
};

async function fetchVersion() {
  try {
    const r = await fetch("version.json", { cache: "no-store" });
    const j = r.ok ? await r.json() : null;
    return j && Number.isInteger(j.build) ? j : null;
  } catch(e) {
    return null;
  }
}

/* popup(title, text, pct?, ms?): pct shows the bar; ms removes it after that long */
let popupTimer;
function popup(title, text, pct, ms) {
  let el = $("updpop");

  if(!el) {
    el = document.createElement("div");
    el.id = "updpop";
    el.innerHTML = '<b></b><p></p><div class="bar"><i></i></div>';
    document.body.appendChild(el);
  }

  el.querySelector("b").textContent = title;
  el.querySelector("p").textContent = text ?? "";
  el.querySelector("p").hidden = !text;
  el.querySelector(".bar").hidden = pct == null;
  if(pct != null) el.querySelector(".bar i").style.width = `${pct}%`;
  clearTimeout(popupTimer);
  if(ms) popupTimer = setTimeout(() => el.remove(), ms);
}

/* a newer build is on the server: load its files (with a bar), then reload */
async function applyUpdate(v) {
  updating = true;
  popup(`updating to build ${v.build}`, "", 0);

  for(let i = 0; i < SHELL_FILES.length; i++) {
    try {
      await fetch(SHELL_FILES[i], { cache: "reload" });
    } catch(e) {}
    popup(`updating to build ${v.build}`, SHELL_FILES[i], Math.round((100 * (i + 1)) / SHELL_FILES.length));
  }

  try {
    await (await navigator.serviceWorker?.getRegistration())?.update();
  } catch(e) {}

  /* not while a message is being typed: it would be lost */
  const wait = setInterval(() => {
    if($("input")?.value) return popup(`build ${v.build} loaded`, "reloads when the input is empty", 100);
    clearInterval(wait);
    location.reload();
  }, 500);
}

async function checkUpdate() {
  if(updating || /[?&](demo|embed)\b/.test(location.search)) return;
  const v = await fetchVersion();

  if(!v) return;
  if(!runningBuild) runningBuild = v.build;
  else if(v.build > runningBuild) applyUpdate(v);
}

/* at load: the build we run is the server's; a higher one than last time means an update just happened */
(async () => {
  const v = window.phalanxSocket ? null : await fetchVersion();

  if(!v) return;
  runningBuild = v.build;

  const prev = +store.get(BUILD_KEY) || 0;

  if(prev && v.build > prev) popup(`updated to build ${v.build}`, v.notes, null, 7000);
  store.set(BUILD_KEY, v.build);
})();

setInterval(checkUpdate, 5 * 60 * 1000);
document.addEventListener("visibilitychange", () => {
  if(!document.hidden) checkUpdate();
});
