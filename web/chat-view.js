/* chat-view: the console's middle pane alone, console.html?view=chat, with
 * actions for a web chat (doc/27_OVERLAY.md).
 *
 * ```js
 * ?view=chat          opened by itself, logged in as the console is
 * ?view=chat&embed    in the userscript's frame or window: no login cookie,
 *                     the websocket goes over a MessagePort it hands in
 * ```
 *
 * a classic script, loaded before app.js
 */
(() => {
  "use strict";

  const HOSTS = {
    "chat.deepseek.com": "deepseek",
    "chat.qwen.ai": "qwen",
    "gemini.google.com": "gemini",
    "kimi.ai": "kimi",
    "kimi.com": "kimi",
    "chat.mistral.ai": "mistral",
    "chatgpt.com": "chatgpt",
    "grok.com": "grok",
    "openrouter.ai": "openrouter",
    "duck.ai": "duck",
    "deepai.org": "deepai",
  };
  /* what "system prompt it" puts into the chat's input box */
  const PROMPTS = {
    emulated: `You can read my project through tool calls written as text. To call, reply with
exactly one \`\`\`json block and then stop:

\`\`\`json
{"calls": [{"read": "list_directory", "path": "."}, {"read": "grep", "pattern": "main", "path": "lib"}, {"read": "read_file", "path": "README.md"}]}
\`\`\`

The calls are read_file, list_directory, grep and outline. The results come back in
my next message. When you need no more, answer in plain text.`,
    clipboard: `You cannot see my files. Ask for what you need with shell commands: one \`\`\`sh
block per reply that prints everything and copies it to my clipboard, like this:

\`\`\`sh
{ echo '=== README.md ==='; cat README.md; echo '=== grep main ==='; grep -rn main lib; } 2>&1 | xclip -selection clipboard
\`\`\`

Only read, never change anything. I run the block and paste its output as my next
message.`,
  };

  /* 'https://gemini.google.com/app/ab' -> 'gemini', null for an unknown site */
  function siteOf(url) {
    try {
      return HOSTS[new URL(url).hostname.replace(/^www\./, "")] ?? null;
    } catch(e) {
      return null;
    }
  }

  /* 'https://www.kimi.com/chat/ab/?x' -> 'kimi.com/chat/ab', '' for a start
     page or no address */
  function chatKey(url) {
    try {
      const u = new URL(url),
        path = u.pathname.replace(/\/+$/, "");

      return /^(\/app|\/chat)?$/.test(path) ? "" : u.hostname.replace(/^www\./, "") + path;
    } catch(e) {
      return "";
    }
  }

  const TARGET_INFO_FIELDS = [
    ["site", "Site"],
    ["model", "Model"],
    ["tabTitle", "Tab title"],
    ["chatTitle", "Chat title"],
    ["messages", "Messages"],
  ];

  function formatMessagesSummary(info = {}) {
    if(typeof info.messages === "string" && info.messages.trim()) return info.messages.trim();

    const parts = [];
    if(typeof info.requests === "number") parts.push(`${info.requests} ${info.requests === 1 ? "request" : "requests"}`);
    if(typeof info.responses === "number") parts.push(`${info.responses} ${info.responses === 1 ? "response" : "responses"}`);

    const attach = [];
    if(typeof info.sourceFiles === "number") attach.push(`${info.sourceFiles} source ${info.sourceFiles === 1 ? "file" : "files"}`);
    if(typeof info.documents === "number") attach.push(`${info.documents} ${info.documents === 1 ? "document" : "documents"}`);

    let summary = parts.join(", ");
    if(attach.length) summary += `${summary ? " " : ""}containing ${attach.join(", ")}`;
    if(summary) return summary;
    if(typeof info.messageCount === "number") return `${info.messageCount} msgs`;
    return "-";
  }

  /* compact status line for the connected chat-bridge -> CDP session */
  function formatBridgeStatus(info = {}) {
    const parts = [];
    const site = info.site || (info.url ? siteOf(info.url) : null);

    if(site) parts.push(site);
    if(info.tabTitle) parts.push(`tab: ${info.tabTitle}`);
    if(info.chatTitle) parts.push(`chat: ${info.chatTitle}`);
    if(typeof info.messageCount === "number") parts.push(`${info.messageCount} msgs`);

    return parts.length ? parts.join(" · ") : "no chat connected";
  }

  /* is the agent's chat `c` the one at `page`? by its address, else by the
     chat id that ends the address */
  function onPage(c, page) {
    const key = chatKey(page);

    if(!key) return false;
    return c.url ? chatKey(c.url) == key : !!c.chat && c.site == siteOf(page) && key.endsWith(`/${c.chat}`);
  }

  /* the id of the one session with an agent on the chat at `page`, else null */
  function linkedSession(sessions, page) {
    const found = sessions.filter(s => s.chats?.some(c => onPage(c, page)));

    return found.length == 1 ? found[0].id : null;
  }

  /* what a session has on the chat at `page`.
   *
   *   returns  { on, agent, line, delegate }: whether anything is there, the
   *            agent's id and /agent line, the delegate's model; '' for none
   */
  function connected(session, page) {
    const agent = session?.chats?.find(c => onPage(c, page)),
      delegate = Object.entries(session?.delegates ?? {}).find(([id, url]) => onPage({ url, site: id.replace(/^bridge:/, "") }, page))?.[0];
    let line = agent?.line ?? "";

    if(line && !/ chat=/.test(line)) line += ` chat=${page}`;

    return { on: !!(agent || delegate), agent: agent?.agent ?? "", line, delegate: delegate ?? "" };
  }

  /* the text of the checked prompts, '' for none */
  const promptText = names =>
    names
      .map(n => PROMPTS[n])
      .filter(Boolean)
      .join("\n\n");

  /* the command that opens the chat as an agent or reviewer:
   * { line } | { error }.
   *
   *   string  action  'agent' or 'review'
   *   string  chat    a chat's URL; a site's start page means a new chat
   */
  function actionLine(action, chat) {
    const url = String(chat).trim(),
      site = siteOf(url);

    if(!site || /\s/.test(url)) return { error: "not the URL of a known chat site" };
    return { line: `/${action} bridge:${site} chat=${/^\/(app|chat)?\/?$/.test(new URL(url).pathname) ? "new" : url}` };
  }

  /* a draft for another chat: its site and address change, the options stay */
  function retarget(draft, fresh) {
    const word = re => [re, fresh.match(re)?.[0]];

    return [word(/\bbridge:\S+/), word(/\bchat=\S+/)].reduce((line, [re, w]) => (w ? line.replace(re, () => w) : line), draft);
  }

  /* what the chosen command's form writes: { lines } | { error }.
   *
   *   object   was    connected()
   *   boolean  on     the agent switch; off closes what is connected
   *   string   cmd    one of COMMANDS
   *   object   typed  { chat, draft, brief, handoff, monitor, review }
   *                   the page's chat and each form's line, draft
   *                   the /agent one
   */
  function commandLines(was, on, cmd, { chat, draft = "", brief = "/brief explore", handoff = "/handoff size=12000", monitor = "", review = "" }) {
    if(!on) return { lines: [was.agent && `/agent close ${was.agent}`, was.delegate && `/delegate remove ${was.delegate}`].filter(Boolean) };

    const fresh = actionLine(cmd == "review" ? "review" : "agent", chat),
      options = review.replace(/^\/review( +\S+)?/, ""),
      watch = monitor.replace(/^\/monitor( +\S+)?/, "");

    if(fresh.error) return fresh;
    /* without an agent the chat reviews by itself */
    if(cmd == "review" && !was.agent) return { lines: [fresh.line + options] };

    let line = draft || actionLine("agent", chat).line,
      id = was.agent;

    /* the others name the agent, so a new one needs its id */
    if(cmd != "agent" && !id) {
      id = line.match(/ name=(\S+)/)?.[1];
      if(!id) line += ` name=${(id = `web-${siteOf(String(chat).trim())}`)}`;
    }

    const lines = line == was.line ? [] : [line];

    if(cmd == "monitor") lines.push(`/monitor ${id}${watch}`);
    if(cmd == "brief") lines.push(`${brief} to=${id}`);
    if(cmd == "handoff") lines.push(`${handoff} to=${id}`);
    if(cmd == "review") lines.push(`/review ${id}${options}`);
    return { lines };
  }

  /* the lamp button of an agent: lit while its chat's replies take effect.
   *
   *   object  entry  a `chats` entry of the session list
   *
   *   returns  { lit, text, line }, line switching live= the other way
   */
  function liveButton(entry) {
    const running = !!entry.activity?.acting;

    return {
      lit: !!entry.live || running,
      text: `replies take effect: ${entry.live ? "forced" : running ? "running" : "off"}`,
      line: `/agent set ${entry.agent} live=${entry.live ? "off" : "on"}`,
    };
  }

  /* Resume's command: '/agent replay agent-1 2' */
  const resumeLine = (agent, behind) => `/agent replay ${agent} ${behind || 1}`;

  /* the Resume button and the counts line.
   *
   *   object  entry  the connected agent's `chats` entry, if any
   *   object  known  { processed, unprocessed } of the page's chat, or null
   *
   *   returns  { counts, text, lit, disabled, title }
   */
  function resumeState(entry, known) {
    const acting = !!entry?.activity?.acting,
      n = known?.unprocessed ?? 0,
      open = acting ? 0 : n;

    return {
      counts: known ? `${known.processed} processed, ${n} ${acting ? "being handled" : "unprocessed messages"}` : "",
      text: open ? `Resume (${open})` : "Resume",
      lit: open > 0,
      disabled: acting,
      title: acting ? "the agent is acting on this chat's replies" : open ? `act on the ${open} unprocessed replies of this chat` : "act on this chat's last reply again",
    };
  }

  /* the chat page's address from the fragment the bookmarklet sets, '' if it
   * is none of a known chat */
  function hashPage(hash) {
    try {
      const u = decodeURIComponent(String(hash).slice(1));

      return siteOf(u) ? u : "";
    } catch(e) {
      return "";
    }
  }

  /* a keydown handler: Enter calls fn.
   * returns nothing, since a false from onkeydown cancels the keystroke */
  const onEnter = fn => e => {
    if(e.key != "Enter") return;
    e.preventDefault();
    fn();
  };

  /* the command that puts a connected agent into the mode picked */
  const modeLine = (agent, name, value) => `/agent set ${agent} ${name == "tools" ? `tools=${value == "clipboard" ? "recon" : "emulated"}` : `${name}=${value}`}`;

  /* what the panel says a connected agent has not seen */
  const syncLine = (agent, behind) => (behind === undefined ? `${agent}: never synced` : behind ? `${agent}: ${behind} messages behind` : `${agent}: in sync`);

  /* the activity pane of a connected agent, as text.
   *
   *   object  entry  its `chats` entry of the session
   *   number  now    ms
   *
   *   returns  { head, review, doing, stats, last }, review '' for none running
   */
  function paneText(entry, now = Date.now()) {
    const a = entry.activity,
      size = n => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`),
      way = ([n, chars], word) => `${n} ${word} (${size(chars)} chars)`;

    return {
      head: `${entry.agent} · ${entry.role ?? "planner"} · ${entry.site}`,
      review: a?.review ? `reviewing ${a.review.files.length} files: ${a.review.files.join(", ")}` : "",
      doing: a?.phase ? `${a.task || a.phase} · ${Math.max(0, Math.round((now - a.since) / 1000))} s` : "idle",
      stats: a ? `${way(a.out, "sent")} · ${way(a.in, "replies")}` : "no messages since it was opened",
      last: (a?.last ?? []).map(m => `${m.dir == "out" ? "→" : "←"} ${m.text}`),
    };
  }

  /* the commands the switch offers, each with the TUI's form for it */
  const COMMANDS = ["agent", "monitor", "brief", "handoff", "review"];

  /* the agent switch and its form, above the message box.
   *
   *   Element   box      where it goes
   *   function  put      line -> void, sends it to the session shown
   *   function  compose  lines -> void, writes them into the message box
   *   Element   resume   the top bar's button, shown for a connected chat
   *   object    modes    { tools, write, style }: the radio groups that switch a
   *                      connected agent's modes at once
   *
   *   returns  { follow(sessions, shown), page(url), backlog(counts) }
   */
  function setupForm(box, { put, compose, resume, modes }) {
    const h = (tag, props, ...children) => {
      const node = Object.assign(document.createElement(tag), props);

      node.append(...children);
      return node;
    };
    const radio = name => h("label", {}, h("input", { type: "radio", name: "agentcmd", value: name, checked: name == "agent" }), ` /${name}`),
      commands = h("span", { className: "fchecks" }, ...COMMANDS.map(radio)),
      forms = Object.fromEntries(COMMANDS.map(c => [c, h("div", { className: "cform agentform", hidden: true })])),
      note = h("span", { className: "muted" }),
      lack = h("div", { className: "muted", hidden: true }),
      counts = h("div", { className: "muted", hidden: true }),
      sync = h("div", { className: "muted", hidden: true }),
      pane = h("div", { className: "agentpane", hidden: true }),
      lamp = h("button", { type: "button", className: "livebtn", hidden: true }),
      toggle = h("input", { type: "checkbox", role: "switch" }),
      body = h("div", { className: "setup-body" }, h("div", { className: "cform setupform" }, h("div", { className: "frow" }, h("b", {}, "command"), commands), lack, pane, ...Object.values(forms)));
    /* the forms' lines, the /agent one is `draft` */
    const lines = { brief: "/brief explore", handoff: "/handoff size=12000", review: "/review agent-1", monitor: "/monitor agent-1" };
    let was = connected(null, ""),
      list = [],
      picked = null,
      chat = "",
      cmd = "agent",
      draft = "",
      web = null, // lib/form/web.js, once loaded
      broken = "",
      behind = null, // the last backlog() of this page's chat
      settings = false; // the /agent form was asked for instead of the pane

    const entryOf = () => (was.agent ? list.find(s => String(s.id) == String(picked))?.chats?.find(c => c.agent == was.agent) : null);

    /* true when the pane stands in for the chosen command's form */
    const paintPane = () => {
      const entry = entryOf(),
        running = !!entry?.activity?.review,
        shown = !!entry && ((cmd == "agent" && !settings) || (cmd == "review" && running));

      pane.hidden = !shown;
      if(!shown) return false;

      const t = paneText(entry),
        line = (text, className = "") => h("div", { className, textContent: text }),
        open = h("button", { type: "button", textContent: "settings", onclick: () => ((settings = true), paint()) });

      pane.replaceChildren(line(t.head, "phead"), ...(t.review ? [line(t.review, "preview")] : []), line(t.doing), line(t.stats, "muted"), ...t.last.map(x => line(x, "plast")), ...(cmd == "agent" ? [open] : []));
      return true;
    };

    const paintBehind = () => {
      const known = behind && chatKey(behind.chat) == chatKey(chat) ? behind : null,
        r = resumeState(entryOf(), known);

      counts.hidden = !known;
      counts.textContent = r.counts;
      if(!resume) return;
      resume.hidden = !was.agent;
      resume.textContent = r.text;
      resume.disabled = r.disabled;
      resume.classList.toggle("on", r.lit);
      resume.title = r.title;
    };
    if(resume)
      resume.onclick = () => {
        put(resumeLine(was.agent, behind?.unprocessed));
        behind = null;
        paintBehind();
      };

    /* how far behind the connected agent is, and the modes it is in */
    const paintAgent = () => {
      const entry = entryOf();

      sync.hidden = !entry;
      lamp.hidden = !entry;
      for(const name of ["write", "style"]) if(modes?.[name]) modes[name].hidden = !entry;
      if(!entry) return;
      sync.textContent = syncLine(was.agent, entry.behind);
      const live = liveButton(entry);

      lamp.textContent = live.text;
      lamp.classList.toggle("on", live.lit);
      lamp.title = entry.live ? "press to act on replies only during a run" : "press to act on this chat's replies at any time";
      lamp.onclick = () => put(live.line);
      for(const [name, on] of [["tools", entry.tools == "recon" ? "clipboard" : "emulated"], ["write", entry.write ?? "files"], ["style", entry.style ?? "readable"]])
        for(const el of modes?.[name]?.querySelectorAll("input") ?? []) el.checked = el.value == on;
    };
    for(const name of ["tools", "write", "style"])
      if(modes?.[name]) modes[name].onchange = e => was.agent && put(modeLine(was.agent, name, e.target.value));

    /* why there is no form, '' hides the line */
    const say = why => ((lack.textContent = why), (lack.hidden = !why));

    const paintForm = () => {
      const fresh = actionLine("agent", chat);

      say("");
      pane.hidden = true;
      for(const c of COMMANDS) forms[c].hidden = true;
      if(fresh.error) return void (say(fresh.error), (draft = ""));
      /* a connected agent keeps its line */
      draft = draft ? retarget(draft, fresh.line) : was.line || fresh.line;
      if(paintPane()) return;
      if(!web) return void say(broken || "loading the form…");

      const shown = forms[cmd],
        edited = line => {
          if(cmd == "agent") draft = line;
          else lines[cmd] = line;
          paintForm();
          write();
        };

      if(!web.paintForm(shown, cmd == "agent" ? draft : lines[cmd], edited)) return void say(`no form for: /${cmd}`);
      /* address and model are text in "target info", the reviewer and the watched
         agent are this chat's */
      for(const { f, row } of shown.rows) if(f.name == "chat" || f.name == "model" || f.name == "reviewer" || f.name == "target") row.hidden = true;
    };
    const paint = () => {
      body.hidden = !toggle.checked;
      paintForm();
      paintBehind();
      paintAgent();
    };

    /* what the switch, the command and its fields ask for, into the box */
    const write = () => {
      const r = commandLines(was, toggle.checked, cmd, { chat, draft, ...lines });

      note.textContent = r.error ?? "";
      if(!r.error) compose(r.lines);
    };

    /* shows what is connected, once it changes: what is being edited stays
       through the other news of the session */
    const fill = () => {
      const now = connected(list.find(s => String(s.id) == String(picked)), chat);

      if(JSON.stringify(now) == JSON.stringify(was)) return;
      was = now;
      draft = "";
      toggle.checked = was.on;
    };

    commands.onchange = e => ((cmd = e.target.value), (settings = false), paint(), write());
    toggle.onchange = () => (paint(), write());
    import("./lib/form/web.js").then(
      m => ((web = m), paint()),
      e => ((broken = `the form did not load: ${e.message ?? e}`), paint()),
    );

    box.append(counts, sync, lamp, h("label", { className: "agent-switch" }, toggle, " agent"), body, note);
    paint();
    return {
      follow(sessions, shown) {
        const acted = entryOf()?.activity?.acting;

        list = sessions;
        picked = shown;
        fill();
        /* the counts from during a run are stale once it ended */
        if(acted && !entryOf()?.activity?.acting) behind = null;
        paint();
      },
      backlog: b => ((behind = b), paintBehind()),
      page: u => {
        chat = u;
        fill();
        paint();
      },
    };
  }

  /* a WebSocket look-alike whose frames go over a port that arrives later.
   *
   *   Promise  port  resolves to a MessagePort
   */
  function portSocket(port, onStatus) {
    let current = null;

    port.then(p => {
      p.onmessage = e => current?.hear(e.data);
    });

    return class {
      constructor() {
        this.readyState = 0;
        current = this;
        port.then(p => p.postMessage({ ws: "open" }));
        this.port = port;
      }
      send(data) {
        port.then(p => p.postMessage({ ws: "send", data }));
      }
      close() {
        this.hear({ ws: "closed" });
      }
      hear(m) {
        if(m?.ws == "opened") {
          this.readyState = 1;
          this.onopen?.();
        } else if(m?.ws == "data") this.onmessage?.({ data: m.data });
        else if(m?.ws == "page") this.onpage?.(m.url);
        else if(m?.ws == "status") onStatus?.(m);
        else if(m?.ws == "closed" && this.readyState != 3) {
          this.readyState = 3;
          this.onclose?.();
        }
      }
    };
  }

  /* the action row above the input; put(line) sends a line as if typed,
   * insert(text) puts text into the chat page's input box */
  function actions(bar, { insert }) {
    const h = (tag, props, ...children) => {
      const node = Object.assign(document.createElement(tag), props);

      node.append(...children);
      return node;
    };
    /* one of the two ways a chat reads the project */
    const choice = (value, label) => h("label", {}, h("input", { type: "radio", name: "sysprompt", value, checked: value == "emulated" }), ` ${label}`);
    const checks = h("span", {}, choice("emulated", "emulated tool calls"), choice("clipboard", "clipboard recon")),
      /* only a connected agent has it */
      write = h("span", { hidden: true }, ...["files", "heredoc"].map(value => h("label", {}, h("input", { type: "radio", name: "chatwrite", value, checked: value == "files" }), ` ${value == "files" ? "file blocks" : "here-documents"}`))),
      style = h("span", { hidden: true }, ...["readable", "terse"].map(value => h("label", {}, h("input", { type: "radio", name: "chatstyle", value, checked: value == "readable" }), ` ${value}`))),
      go = h("button", { type: "button", textContent: "Put in chat box" }),
      targetInfoValues = new Map(),
      targetInfoRows = TARGET_INFO_FIELDS.map(([key, label]) => {
        const val = h("span", { className: "target-value", textContent: "-" });
        targetInfoValues.set(key, val);
        return h("div", { className: "target-row" }, `${label}: `, val);
      }),
      address = h("span", { className: "target-value target-url", textContent: "-" }),
      copy = h("button", { type: "button", title: "copy the address", textContent: "\u29c9", disabled: true }),
      focus = h("button", { type: "button", title: "go to that tab", textContent: "\u2197", disabled: true }),
      urlRow = h("div", { className: "target-row" }, "URL: ", address, copy, focus),
      targetInfoGroup = h("fieldset", { className: "target-info-group" }, h("legend", {}, "target info"), ...targetInfoRows, urlRow),
      bridgeStatus = h("div", { className: "muted bridge-status", textContent: formatBridgeStatus() }),
      note = h("span", { className: "muted" });

    go.onclick = () => {
      insert(promptText([...checks.querySelectorAll("input:checked")].map(c => c.value)));
      note.textContent = "done: send it in the chat";
    };

    const renderTargetInfo = (info = {}) => {
      const site = info.site || (info.url ? siteOf(info.url) : null) || "-";
      const values = {
        site,
        model: site == "-" ? "-" : `bridge:${site}`,
        tabTitle: info.tabTitle || "-",
        chatTitle: info.chatTitle || "-",
        messages: formatMessagesSummary(info),
      };
      for(const [key, el] of targetInfoValues) el.textContent = values[key];
      address.textContent = address.title = info.url || "-";
      copy.disabled = !info.url;
      /* only a tab the server found can be shown */
      focus.disabled = !info.id;
      copy.onclick = () => navigator.clipboard.writeText(info.url).then(() => (note.textContent = "address copied"), e => (note.textContent = e.message));
      focus.onclick = () => window.phalanxBridgeFocus?.(info.id);
      bridgeStatus.textContent = formatBridgeStatus(info);
    };

    const topRow = h("div", { className: "action-top-row" }, h("span", {}, "System prompt"), checks, write, style, go);
    const wiring = h("div", { id: "agentbar" });

    bar.append(topRow, targetInfoGroup, wiring, bridgeStatus, note);
    return {
      wiring,
      modes: { tools: checks, write, style },
      status: info => renderTargetInfo(info),
    };
  }

  /* true for a view belonging to one chat page: the userscript's (&embed) or
     the one web/pop.js opens (&t=) */
  function isPopped(search) {
    const p = new URLSearchParams(search);

    return p.get("view") == "chat" && (p.has("embed") || p.has("t"));
  }

  const api = {
    isPopped,
    siteOf,
    chatKey,
    formatBridgeStatus,
    actionLine,
    paneText, linkedSession,
    promptText,
    portSocket,
    onEnter,
    retarget,
    connected,
    commandLines,
    resumeLine, resumeState,
    liveButton,
    modeLine,
    syncLine,
    hashPage,
  };

  if(typeof document === "undefined") return void (globalThis.phalanxChatView = api);

  const params = new URLSearchParams(location.search);

  if(params.get("view") != "chat") return;

  const embed = params.has("embed"),
    root = document.documentElement;

  root.dataset.view = "chat";
  window.phalanxPopped = isPopped(location.search);
  if(embed) root.dataset.embed = "";

  let insert = text => navigator.clipboard?.writeText(text),
    view = null,
    page = "",
    hasDaemonStatus = false,
    pendingStatus = null;

  const setStatus = (info, { fromDaemon = false } = {}) => {
    if(fromDaemon) hasDaemonStatus = true;
    else if(hasDaemonStatus) return;
    pendingStatus = info;
    view?.status?.(info);
  };

  /* the chat page's address changed */
  const arrive = u => {
    page = u;
    setStatus({ url: u, site: siteOf(u) });
    window.phalanxBridgePage?.(u);
    window.phalanxAgentBar?.page(u);
  };

  if(embed) {
    /* the first port from the frame's parent or the window's opener */
    let port = null;
    const arrived = new Promise(resolve => {
      addEventListener("message", e => {
        if(port || e.data?.phalanx != "port" || !e.ports[0] || (e.source != parent && e.source != opener)) return;
        port = e.ports[0];
        resolve(port);
      });
    });
    const Socket = portSocket(arrived, info => setStatus(info));

    insert = text => port?.postMessage({ insert: text });
    window.phalanxLinked = sessions => linkedSession(sessions, page);
    window.phalanxSocket = () => {
      const s = new Socket();

      s.onpage = arrive;
      return s;
    };
    opener?.postMessage({ phalanx: "ready" }, "*");
  } else {
    /* opened by web/pop.js: a logged-in page of its own, so it keeps the real
     * websocket; only the address and inserts go over the opener's port */
    page = hashPage(location.hash);
    window.phalanxLinked = sessions => linkedSession(sessions, page);
    addEventListener("message", e => {
      if(!opener || e.source != opener || e.data?.phalanx != "port" || !e.ports[0]) return;

      const port = e.ports[0];

      insert = text => port.postMessage({ insert: text });
      port.onmessage = m => {
        if(m.data?.ws == "page") arrive(m.data.url);
        else if(m.data?.ws == "status") setStatus(m.data);
      };
    });
    opener?.postMessage({ phalanx: "ready" }, "*");
  }

  addEventListener("DOMContentLoaded", () => {
    const bar = document.getElementById("actions"),
      input = document.getElementById("input");

    /* a line sent as if typed, what was being typed stays */
    const put = line => {
      const typed = input.value;

      input.value = line;
      document.getElementById("inputbar").requestSubmit();
      input.value = typed;
      input.dispatchEvent(new Event("input"));
    };
    bar.hidden = false;
    view = actions(bar, { insert: t => insert(t) });
    window.phalanxBridgeStatus = info => setStatus(info, { fromDaemon: true });
    window.phalanxAgentBar = setupForm(view.wiring, { put, compose: lines => window.phalanxCompose?.(lines), resume: document.getElementById("replaybtn"), modes: view.modes });
    if(pendingStatus) view.status(pendingStatus);
    if(page) {
      if(!pendingStatus) setStatus({ url: page, site: siteOf(page) });
      window.phalanxBridgePage?.(page);
      window.phalanxAgentBar.page(page);
    }
  });
})();
