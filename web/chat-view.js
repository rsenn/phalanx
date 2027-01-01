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
    "openrouter.ai": "openrouter",
    "duck.ai": "duck",
    "deepai.org": "deepai",
  };
  /* a chat model may read and plan, its tasks may not write */
  const FLAGS = "tools=emulated role=planner feed=index allow=prompt,status may=none mode=auto style=readable max-chars=20000 turns=100";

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
   *   returns  { ticked, agent, line, delegate }: names of LINKS, the agent's
   *            id and /agent line, the delegate's model; '' for none
   */
  function connected(session, page) {
    const agent = session?.chats?.find(c => onPage(c, page)),
      delegate = Object.entries(session?.delegates ?? {}).find(([id, url]) => onPage({ url, site: id.replace(/^bridge:/, "") }, page))?.[0];
    let line = agent?.line ?? "";

    if(line && !/ chat=/.test(line)) line += ` chat=${page}`;

    return {
      ticked: [agent && "agent", delegate && "delegate", agent?.monitor && "monitor"].filter(Boolean),
      agent: agent?.agent ?? "",
      line,
      delegate: delegate ?? "",
    };
  }

  /* the text of the checked prompts, '' for none */
  const promptText = names =>
    names
      .map(n => PROMPTS[n])
      .filter(Boolean)
      .join("\n\n");

  /* the command for a chat URL: { line } | { error }.
   *
   *   string  action  'planner', 'monitor', 'review', 'agent' or 'delegate'
   *   string  chat    a chat's URL; a site's start page means a new chat
   *   string  goal    the planner's goal
   */
  function actionLine(action, chat, goal = "") {
    const url = String(chat).trim(),
      site = siteOf(url),
      task = String(goal).replace(/\s+/g, " ").trim();

    if(!site || /\s/.test(url)) return { error: "not the URL of a known chat site" };
    if(action == "planner" && !task) return { error: "enter a goal" };

    const at = `chat=${/^\/(app|chat)?\/?$/.test(new URL(url).pathname) ? "new" : url}`;

    if(action == "planner") return { line: `/planner bridge:${site} ${FLAGS} ${at} ${task}` };
    if(action == "delegate") return { line: `/delegate add bridge:${site} ${at}` };
    if(action == "agent") return { line: `/agent bridge:${site} ${at}` };
    if(action == "review") return { line: `/review bridge:${site} ${at}` };
    return { line: `/agent bridge:${site} role=monitor monitor=on mode=auto ${at}` };
  }

  /* the command as the agent's form edits it: { line } | { error }.
   * a planner is edited as /agent, its goal is typed apart */
  function draftLine(action, chat) {
    const r = actionLine(action, chat, "-");

    return r.error || action != "planner" ? r : { line: r.line.replace(/^\/planner /, "/agent ").replace(/ -$/, "") };
  }

  /* a draft for another chat: its site and address change, the options stay */
  function retarget(draft, fresh) {
    const word = re => [re, fresh.match(re)?.[0]];

    return [word(/\bbridge:\S+/), word(/\bchat=\S+/)].reduce((line, [re, w]) => (w ? line.replace(re, () => w) : line), draft);
  }

  /* the edited draft as it is sent: { line } | { error }.
   * kinds are the jobs a delegate is ticked for */
  function sendLine(action, draft, goal = "", kinds = []) {
    const task = String(goal).replace(/\s+/g, " ").trim();

    if(action == "delegate") return { line: [draft, ...kinds].join(" ") };
    if(action != "planner") return { line: draft };
    return task ? { line: `${draft.replace(/^\/agent /, "/planner ")} ${task}` } : { error: "enter a goal" };
  }

  /* the role whose form edits the agent's line, null when no agent is ticked */
  function draftKind(ticked) {
    const has = n => ticked.includes(n);

    if(has("planner")) return "planner";
    if(has("monitor")) return "monitor";
    if(has("agent") || HANDOVERS.some(([n]) => has(n))) return "agent";
    return has("review") ? "review" : null;
  }

  /* what the ticked boxes send: { lines } | { error }.
   *
   *   Array   ticked  names of LINKS and HANDOVERS
   *   object  typed   { chat, draft, goal, kinds }; draft is the agent's
   *                   line as edited, kinds the delegate's ticked jobs
   *
   * one agent per site, so all roles share it; a handover needs its id
   */
  function linkLines(ticked, { chat, draft = "", goal = "", kinds = [] }) {
    const has = n => ticked.includes(n),
      kind = draftKind(ticked),
      lines = [];

    if(!ticked.length) return { lines };

    const base = actionLine(has("delegate") ? "delegate" : (kind ?? "agent"), chat, "-");

    if(base.error) return base;

    const site = siteOf(String(chat).trim()),
      handover = HANDOVERS.some(([n]) => has(n));
    let id = null;

    if(kind) {
      let line = draft || draftLine(kind, chat).line;

      if(has("planner") && has("monitor") && !/ monitor=/.test(line)) line += " monitor=on";
      id = line.match(/ name=(\S+)/)?.[1] ?? null;
      if(!id && handover) line += ` name=${(id = `web-${site}`)}`;

      const r = sendLine(kind == "review" ? "review" : kind, line, goal);

      if(r.error) return r;
      lines.push(r.line);
    }
    if(has("delegate")) lines.push(sendLine("delegate", actionLine("delegate", chat).line, "", kinds).line);
    if(has("brief-out")) lines.push(`/brief explore to=${id}`);
    if(has("handoff-out")) lines.push(`/handoff size=12000 to=${id}`);

    const asked = [has("handoff-in") && "a handover of its chat (what was discussed, decided and left to do)", has("brief-in") && "a brief for you (what it wants done, and how)"].filter(Boolean);

    if(asked.length) lines.push(`Ask the agent ${id} with spawn_agent (model="${id}") for ${asked.join(" and ")}, then tell me what it answered.`);
    /* a review of the agent just opened, else of the chat itself */
    if(has("review") && kind != "review") lines.push(id ? `/review ${id}` : `/review ${lines[0].match(/bridge:\S+/)[0]}`);
    return { lines };
  }

  /* what "Apply" sends to make `was` (connected()) what is ticked: as
   * linkLines, with what is unticked closed and an unchanged agent left alone
   */
  function applyLines(was, ticked, typed) {
    const has = n => ticked.includes(n),
      keeps = ["agent", "planner", "monitor"].some(has) || HANDOVERS.some(([n]) => has(n));
    let draft = typed.draft ?? "";

    if(was.agent && draft) {
      if(!has("monitor")) draft = draft.replace(/ (monitor=on|role=monitor)(?= |$)/g, "");
      else if(!/ (monitor=on|role=monitor)(?= |$)/.test(draft)) draft += " monitor=on";
    }

    const r = linkLines(ticked, { ...typed, draft });

    if(r.error) return r;

    /* a delegate is there already unless its jobs were ticked anew */
    const same = line => line == was.line || (was.delegate && !typed.kinds?.length && line.startsWith("/delegate add "));
    const off = [was.agent && !keeps && `/agent close ${was.agent}`, was.delegate && !has("delegate") && `/delegate remove ${was.delegate}`].filter(Boolean);

    return { lines: [...off, ...r.lines.filter(l => !same(l))] };
  }

  /* the session the form is about: the one tapped, else the shown one, else
     the only one; null when none of these is listed */
  function formSession(sessions, tapped, shown) {
    const has = id => id != null && sessions.some(s => String(s.id) == String(id));

    return has(tapped) ? tapped : has(shown) ? shown : sessions.length == 1 ? sessions[0].id : null;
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

  /* the boxes of the form, none is preset: then it only opens the session */
  /* [name, caption, what it does] */
  const LINKS = [
    ["agent", "run as agent", "run this chat as an agent (/agent)"],
    ["delegate", "executor for spawn_agent", "usable by spawn_agent (/delegate)"],
    ["planner", "planner of the session", "this chat plans, the session works"],
    ["monitor", "supervisor of the session", "this chat monitors the session"],
    ["review", "reviewer of the session", "this chat reviews the session"],
  ];

  /* handovers between the two, each one needs the agent */
  const HANDOVERS = [
    ["handoff-out", "send session handover", "send the session's handover to the chat"],
    ["brief-out", "send session brief", "send the session's brief to the chat"],
    ["handoff-in", "get handover from chat", "get a handover from the chat"],
    ["brief-in", "get brief from chat", "get a brief from the chat"],
  ];

  /* the jobs a delegate can be ticked for, KINDS of lib/agent/delegates.js */
  const KINDS = ["docs", "build", "summary", "repetitive", "other"];

  /* the form under the session list, or under the agent switch.
   *
   *   Element  box   where it goes
   *   function open  id -> void, shows that session
   *   function put   line -> void, sends it to the session shown
   *   boolean  bar   under the switch: the page's chat and the shown session,
   *                  filled with what is connected
   *
   *   returns  { follow(sessions, shown) -> the picked id, tap(id), page(url) }
   */
  function setupForm(box, { open, put, bar = false }) {
    const h = (tag, props, ...children) => {
      const node = Object.assign(document.createElement(tag), props);

      node.append(...children);
      return node;
    };
    const box1 = ([value, text, title = ""]) => h("label", { title }, h("input", { type: "checkbox", value }), ` ${text}`);
    const column = (head, ...rows) => h("fieldset", {}, h("div", { className: "muted", textContent: head }), ...rows);
    const title = h("div", { className: "muted" }),
      links = h("div", { className: "setup-links" }, column("this chat's role", ...LINKS.map(box1)), column("handover / brief", ...HANDOVERS.map(box1))),
      url = h("input", { type: "url", placeholder: "chat URL" }),
      goal = h("input", { type: "text", placeholder: "goal" }),
      agent = h("div", { className: "cform setupform", hidden: true }),
      kinds = column("executor's jobs", ...KINDS.map(k => box1([k, k]))),
      delegate = h("div", {
        title: "The main model asks it with spawn_agent. Its tasks go into this chat, for every session. Ticked jobs go to it first; with none it is one candidate.",
      }, kinds),
      cols = h("div", { className: "setup-cols" }, links, delegate),
      go = h("button", { type: "button", textContent: "Open" }),
      note = h("span", { className: "muted" }),
      lack = h("div", { className: "muted", hidden: true }),
      toggle = h("input", { type: "checkbox", role: "switch" }),
      body = h("div", { className: "setup-body" });
    let was = connected(null, ""),
      list = [],
      tapped = null,
      picked = null,
      shown = null,
      forms = null, // lib/form/web.js, once loaded
      draft = "",
      madeFor = "",
      broken = "";

    /* why there is no form, '' hides the line */
    const say = why => ((lack.textContent = why), (lack.hidden = !why));

    /* the form of the agent the ticks open, on the line it will send */
    const paintAgent = () => {
      const kind = draftKind(chosen()),
        r = kind ? draftLine(kind, url.value) : {};

      say("");
      if(!r.line) return void ((agent.hidden = true), say(r.error ?? ""), (draft = madeFor = ""));
      /* a connected agent keeps its line, whatever role is added */
      if(was.agent && kind != "review") draft ||= was.line;
      else if(madeFor != kind) draft = r.line;
      else draft = retarget(draft, r.line);
      madeFor = kind;
      if(!forms) return void say(broken || "loading the form…");
      if(!forms.paintForm(agent, draft, line => ((draft = line), paintAgent()))) return void say(`no form for: ${draft}`);
      agent.querySelector(".ftitle").textContent = kind == "planner" ? "/planner" : draft.split(" ")[0];
      /* the address has its own box above */
      for(const { f, row } of agent.rows) if(f.name == "chat") row.hidden = true;
    };

    const chosen = () => [...links.querySelectorAll("input:checked")].map(c => c.value);
    const paint = () => {
      const name = list.find(s => String(s.id) == String(picked))?.name,
        ticked = chosen();

      title.textContent = name ? `with session ${name}` : "tap a session";
      url.hidden = bar || !ticked.length;
      goal.hidden = !ticked.includes("planner");
      kinds.disabled = !ticked.includes("delegate");
      go.textContent = bar ? "Apply" : ticked.length ? "Open and link" : "Open";
      go.disabled = name == null;
      if(bar) {
        title.hidden = true;
        body.hidden = !toggle.checked;
      }
      paintAgent();
    };

    const tick = names => {
      for(const c of links.querySelectorAll("input")) c.checked = names.includes(c.value);
    };
    const typed = () => ({ chat: url.value, draft, goal: goal.value, kinds: [...kinds.querySelectorAll("input:checked")].map(c => c.value) });

    /* the switch and the boxes show what is connected, once it changes: what
       is being edited stays through the other news of the session */
    const fill = () => {
      const now = connected(list.find(s => String(s.id) == String(picked)), url.value);

      if(JSON.stringify(now) == JSON.stringify(was)) return;
      was = now;
      draft = madeFor = "";
      toggle.checked = was.ticked.length > 0;
      tick(was.ticked);
    };

    links.onchange = () => ((note.textContent = ""), paint());
    go.onclick = () => {
      const r = bar ? applyLines(was, chosen(), typed()) : linkLines(chosen(), typed());

      note.textContent = r.error ?? (bar && !r.lines.length ? "nothing to change" : "");
      if(r.error || picked == null) return;
      if(!bar) open(picked);
      r.lines.forEach(put);
      if(!bar) tick([]);
      paint();
    };
    toggle.onchange = () => {
      note.textContent = "";
      if(toggle.checked) tick(was.ticked.length ? was.ticked : ["agent"]);
      else {
        const lines = applyLines(was, [], typed()).lines;

        lines.forEach(put);
        note.textContent = lines.length ? "closed, the web chat stays" : "";
        tick([]);
      }
      paint();
    };
    url.onkeydown = goal.onkeydown = onEnter(() => go.onclick());
    url.oninput = paintAgent;
    import("./lib/form/web.js").then(
      m => ((forms = m), paintAgent()),
      e => ((broken = `the form did not load: ${e.message ?? e}`), paintAgent()),
    );

    body.append(title, cols, url, goal, lack, agent, go);
    if(bar) box.append(h("label", { className: "agent-switch" }, toggle, " agent"), body, note);
    else box.append(body, note);
    paint();
    return {
      follow(sessions, current) {
        /* the shown session changed: the form goes with it */
        if(current !== shown) tapped = null;
        shown = current;
        list = sessions;
        picked = bar ? current : formSession(sessions, tapped, current);
        if(bar) fill();
        paint();
        return picked;
      },
      tap: id => (tapped = id),
      page: u => {
        url.value = u;
        if(bar) fill();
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
  function actions(bar, { put, insert }) {
    const h = (tag, props, ...children) => {
      const node = Object.assign(document.createElement(tag), props);

      node.append(...children);
      return node;
    };
    const check = (value, label) => h("label", {}, h("input", { type: "checkbox", value, checked: value == "emulated" }), ` ${label}`);
    const pick = h(
        "select",
        { title: "action" },
        ...[
          ["prompt", "System prompt"],
          ["planner", "Planner"],
          ["monitor", "Monitor"],
        ].map(([value, text]) => h("option", { value }, text)),
      ),
      url = h("input", { type: "url", placeholder: "chat URL" }),
      goal = h("input", { type: "text", placeholder: "goal" }),
      checks = h("span", {}, check("emulated", "emulated tool calls"), check("clipboard", "clipboard recon")),
      go = h("button", { type: "button" }),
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

    const paint = () => {
      checks.hidden = pick.value != "prompt";
      url.hidden = pick.value == "prompt";
      goal.hidden = pick.value != "planner";
      go.textContent = { prompt: "Put in chat box", planner: "Start", monitor: "Start" }[pick.value];
      note.textContent = "";
    };

    pick.onchange = paint;
    go.onclick = () => {
      note.textContent = "";
      if(pick.value == "prompt") {
        const text = promptText([...checks.querySelectorAll("input:checked")].map(c => c.value));

        if(text) insert(text);
        note.textContent = text ? "done: send it in the chat" : "check one";
        return;
      }
      const r = actionLine(pick.value, url.value, goal.value);

      if(r.line) put(r.line);
      note.textContent = r.error ?? "";
    };
    goal.onkeydown = onEnter(() => go.onclick());

    const renderTargetInfo = (info = {}) => {
      const site = info.site || (info.url ? siteOf(info.url) : null) || "-";
      const values = {
        site,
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

const topRow = h("div", { className: "action-top-row" }, pick, checks, go);
    const wiring = h("div", { id: "agentbar" });

    bar.append(topRow, url, goal, targetInfoGroup, wiring, bridgeStatus, note);
    paint();
    return {
      wiring,
      page: u => (url.value = u),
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
    formSession,
    linkedSession,
    promptText,
    portSocket,
    onEnter,
    draftLine,
    retarget,
    sendLine,
    draftKind,
    linkLines,
    connected,
    applyLines,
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
    view?.page(u);
    setStatus({ url: u, site: siteOf(u) });
    window.phalanxBridgePage?.(u);
    window.phalanxSetup?.page(u);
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
    const box = Object.assign(document.createElement("div"), { id: "setup" });

    bar.hidden = false;
    view = actions(bar, { insert: t => insert(t), put });
    window.phalanxBridgeStatus = info => setStatus(info, { fromDaemon: true });
    document.getElementById("sppop").append(box);
    window.phalanxSetup = setupForm(box, { open: id => window.phalanxOpen(id), put });
    window.phalanxAgentBar = setupForm(view.wiring, { put, bar: true });
    if(pendingStatus) view.status(pendingStatus);
    if(page) {
      view.page(page);
      if(!pendingStatus) setStatus({ url: page, site: siteOf(page) });
      window.phalanxBridgePage?.(page);
      window.phalanxSetup.page(page);
      window.phalanxAgentBar.page(page);
    }
  });
})();
