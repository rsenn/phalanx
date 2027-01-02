/* web server: static files plus a WebSocket proxy to phalanx sessions.
 *
 *   browser <-- ws /ws --> this server <-- unix socket --> phalanx --listen
 *
 * runs on qjsm or bun (Bun.connect for the sockets); without Bun.connect only
 * the mock "local" session works. Installed it is the runit service phalanxd
 * (README "Web console", doc/17_ARCHITECTURE.md "phalanxd service").
 */
import fs from "fs";
import { loadHistory } from "./history.js";
import { MAX_IMAGE, uploadDir, saveUpload, isUpload } from "./upload.js";
import { readPictures, pictureType, maySee } from "./pictures.js";
import { COOKIE, parseCookies, safeEqual, cookiePath, loadToken, isPublic } from "./auth.js";
import { dashboardTokens, fetchWithTokens } from "./dashboard-token.js";
import { chatTabs, activate } from "./bridge-tabs.js";
import { chatBacklog } from "./backlog.js";

const USAGE = `usage: server.js [options]

  -h, --help       show this help
  -H, --host HOST  address to listen on (default 127.0.0.1)
  -p, --port PORT  port to listen on (default 8099)
  -d, --dev        development mode: log requests, ws events, files read
      --demo       also start the mock UNIX socket session "demo"
      --no-auth    no login (development, tests)
      --show-token print the login token and exit
`;

/* --host H, --host=H, -H H; returns { host, port, dev } or exits */
function parseArgs(argv) {
  const opts = { host: "127.0.0.1", port: 8099, dev: false, demo: false, auth: true, showToken: false };
  const fail = msg => {
    process.stderr.write(`server.js: ${msg}\n\n${USAGE}`);
    process.exit(2);
  };

  for(let i = 0; i < argv.length; i++) {
    let [flag, value] = argv[i].startsWith("--") && argv[i].includes("=") ? argv[i].split(/=(.*)/s) : [argv[i]];
    const need = () => value ?? argv[++i] ?? fail(`${flag} needs a value`);

    switch (flag) {
      case "-h":
      case "--help":
        process.stdout.write(USAGE);
        process.exit(0);
        break;
      case "-d":
      case "--dev":
        opts.dev = true;
        break;
      case "--demo":
        opts.demo = true;
        break;
      case "--no-auth":
        opts.auth = false;
        break;
      case "--show-token":
        opts.showToken = true;
        break;
      case "-H":
      case "--host":
        opts.host = need();
        break;
      case "-p":
      case "--port":
        opts.port = +need();
        if(!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) fail("invalid port");
        break;
      default:
        fail(`unknown option ${argv[i]}`);
    }
  }

  return opts;
}

const { host, port, dev, demo, auth, showToken } = parseArgs(process.argv.slice(2));
const cfgDir = `${process.env.XDG_CONFIG_HOME || `${process.env.HOME}/.config`}/phalanx`;
const token = auth ? loadToken(cfgDir) : "";

if(showToken) {
  console.log(token || "(auth is off)");
  process.exit(0);
}

const log = (...a) => dev && console.log(new Date().toISOString().slice(11, 23), ...a);
const dir = import.meta.dirname ?? import.meta.url.replace(/^file:\/\//, "").replace(/\/[^/]*$/, "");
const types = { html: "text/html", js: "text/javascript", css: "text/css", webmanifest: "application/manifest+json", json: "application/json", svg: "image/svg+xml", png: "image/png" };

/* every open page, and what it was last told about the chat tabs */
const views = new Set();
let bridge = { at: 0, entries: [], busy: null };

/* the chat tabs of the browsers, read at most every 2 s */
async function bridgeTargets() {
  if(Date.now() - bridge.at < 2000) return bridge.entries;
  bridge.busy ??= chatTabs()
    .then(entries => (bridge.entries = entries))
    .catch(e => log("chat tabs:", e.message))
    .finally(() => ((bridge.at = Date.now()), (bridge.busy = null)));
  await bridge.busy;
  return bridge.entries;
}

/* the pages hear of a change within 3 s; no page, no look at the browsers */
let told = "";
setInterval(async () => {
  if(!views.size) return;

  const data = await bridgeTargets(),
    now = JSON.stringify(data);

  if(now == told) return;
  told = now;
  for(const ws of views) send(ws, { type: "bridge_status", data });
}, 3000);

/* the command forms run in the page too; these keep their places so that
   their relative imports resolve */
const shared = new Set([
  "lib/form.js",
  "lib/form/index.js",
  "lib/form/brief.js",
  "lib/form/handoff.js",
  "lib/form/agent.js",
  "lib/form/review.js",
  "lib/form/monitor.js",
  "lib/form/web.js",
  "lib/commands/spec/fields.js",
  "lib/commands/spec/brief.js",
  "lib/commands/spec/handoff.js",
  "lib/commands/spec/agent.js",
  "lib/commands/spec/review.js",
  "lib/commands/spec/monitor.js",
  "lib/project/brief-spec.js",
  "lib/planner/agent-options.js",
  "lib/planner/review-options.js",
  "lib/count-arg.js",
]);

const binary = new Set(["png"]);
/* a socket of a session can close after its browser left; qjsm throws on a closed ws, bun does not */
const send = (ws, msg) => {
  try {
    const s = JSON.stringify(msg);
    if(ws.send(s) === 0) console.log(`send dropped: ${msg.type} ${s.length} bytes`); // Bun: 0 = dropped
  } catch(e) {
    console.log(`send failed: ${msg.type}: ${e?.message ?? e}`);
  }
};

/* ---- demo session: a mock UNIX socket that echoes and sends a fake AST confirm every 5 s ---- */

const DEMO_SOCK = "/tmp/phalanx-demo.sock";
const DEMO_ID = "demo-unix";
const DEMO_PAYLOAD = `\x1e${JSON.stringify({
  harness: "confirm",
  ast: [{ type: "pipeline", children: [{ type: "command", argv: ["rm", "-rf", "/"] }] }],
  blocked: [{ command: "rm -rf /", reason: "demo" }],
  script: "echo hello; :",
})}\n`;
let demoUp = false;

function startDemo() {
  if(typeof Bun.listen != "function") return;

  try {
    fs.rmSync(DEMO_SOCK, { force: true });
  } catch {}

  const timers = new Map();

  Bun.listen({
    unix: DEMO_SOCK,
    socket: {
      open(s) {
        log("demo: client connected");
        s.write("demo socket: type anything (echoed); a confirm arrives every 5 s\n");
        timers.set(
          s,
          setInterval(() => s.write(DEMO_PAYLOAD), 5000),
        );
      },
      data(s, bytes) {
        s.write(bytes);
      }, // echo
      close(s) {
        clearInterval(timers.get(s));
        timers.delete(s);
      },
      error(s) {
        clearInterval(timers.get(s));
        timers.delete(s);
      },
    },
  });

  demoUp = true;
  process.on("exit", () => {
    try {
      fs.rmSync(DEMO_SOCK, { force: true });
    } catch {}
  });
  process.on("SIGINT", () => process.exit(0));
}

if(demo) startDemo();

/* ---- sessions: $XDG_RUNTIME_DIR/phalanx/<pid>.json, same as ctl.js ---- */

/* the renamed harness registers under phalanx/, the installed older one under ollama-repl/ */
const controlDirs = () => ["phalanx", "ollama-repl"].map(n => `${process.env.XDG_RUNTIME_DIR || `${process.env.HOME}/.cache`}/${n}`);

/* the web chats of the /delegate models, { 'bridge:SITE': address }; they
   are the same for every session */
function delegateChats() {
  try {
    return JSON.parse(fs.readFileSync(`${process.env.XDG_CONFIG_HOME || `${process.env.HOME}/.config`}/phalanx/delegates.json`, "utf8")).chats;
  } catch {}
}

/* live sessions with their private socket path; the browser never sees paths */
function scanSessions() {
  const out = [];

  for(const d of controlDirs()) {
    let names = [];

    try {
      names = fs.readdirSync(d);
    } catch {}

    for(const name of names) {
      if(!name.endsWith(".json")) continue;

      try {
        const info = JSON.parse(fs.readFileSync(`${d}/${name}`, "utf8"));
        process.kill(info.pid, 0); // throws when the process is gone
        out.push({
          id: String(info.pid),
          name: info.name ?? String(info.pid),
          model: info.model,
          sock: info.sock,
          root: info.root,
          cwd: info.cwd,
          chats: info.chats,
          delegates: delegateChats(),
          agents: info.agents,
          status: info.status,
        });
      } catch {}
    }
  }

  if(demoUp) out.push({ id: DEMO_ID, name: "demo", model: "mock socket", sock: DEMO_SOCK, mock: true });

  return out;
}

const publicList = list =>
  (list.length ? list : [{ id: "local", name: "local", mock: true }]).map(({ id, name, model, mock, chats, delegates, agents, status }) => ({ id, name, model, mock, chats, delegates, agents, status }));

/* ---- history: the session cache, ~/.cache/phalanx/sessions/<name>/ (lib/session/session-cache.js) ---- */

/* ---- mock session, used when no socket exists ---- */

const MOCK_TELEMETRY = { context_pct: 41, git_diff: "+455 -97" };

const CONFIRM = {
  harness: "confirm",
  ast: [{ type: "pipeline", children: [{ type: "command", argv: ["rm", "-rf", "/"] }] }],
  blocked: [{ command: "rm -rf /", reason: "root filesystem destruction" }],
  script: "echo hello; :",
};

/* every message about a session carries its id, so the page can keep several apart */
const tell = (ws, id, msg) => send(ws, { ...msg, session_id: id });

function mockInput(ws, data) {
  const line = data.trim();
  const st = ws.data;

  if(st.confirming) {
    st.confirming = false;
    tell(ws, "local", { type: "output", data: /^y/i.test(line) ? "approved (mock): running echo hello\nhello\n" : "denied (mock)\n" });
  } else if(/^\/verbose\b/.test(line)) {
    if(/\bon$/.test(line)) st.verbose = true;
    else if(/\boff$/.test(line)) st.verbose = false;
    tell(ws, "local", { type: "output", data: `verbose: ${st.verbose ? "on" : "off"}\n` });
  } else if(/\brm\s+-rf\b/.test(line)) {
    st.confirming = true;
    tell(ws, "local", { type: "output", data: `\x1e${JSON.stringify(CONFIRM)}\n` });
  } else {
    tell(ws, "local", { type: "output", data: `mock: ${line}\n` });
  }

  tell(ws, "local", { type: "output", data: "local:~ $ " });
}

/* ---- attach: one unix socket per session per browser connection ---- */

/* the session speaks one JSON event per line (see ctl.js); output text goes through unchanged */
function onSessionLine(ws, id, line) {
  let ev;

  try {
    ev = JSON.parse(line);
  } catch {
    return tell(ws, id, { type: "output", data: `${line}\n` });
  }

  log("session event", id, ev.type);
  if(ev.type == "output") tell(ws, id, { type: "output", data: ev.text });
  else if(ev.type == "telemetry") tell(ws, id, { type: "telemetry", data: ev.data ?? ev });
  else if(ev.type == "net_state") tell(ws, id, { type: ev.type, data: ev.data, requests: ev.requests });
  else if(ev.type == "inspect" || ev.type == "theme" || ev.type == "models") tell(ws, id, { type: ev.type, data: ev.data });
  else tell(ws, id, { type: "event", data: ev });
}

/* a restart ends the session's process and starts another under the same name (new pid = new id): wait up to 10 s
   for it and tell the page, which moves its view; false when none came */
async function follow(ws, id, name) {
  for(let i = 0; i < 20; i++) {
    const list = scanSessions();
    const next = list.find(s => s.name == name && s.id != id && !ws.data.socks.has(s.id));

    if(next) return (tell(ws, id, { type: "session_moved", to: next.id, list: publicList(list) }), true);

    await new Promise(r => setTimeout(r, 500));
  }

  return false;
}

async function attach(ws, id) {
  const st = ws.data;

  if(st.socks.has(id) || (id == "local" && st.mock)) return; // already attached: the page keeps its buffer

  const info = scanSessions().find(s => s.id == id);

  if(!info) {
    if(id != "local") return (tell(ws, id, { type: "output", data: `[session ${id} not found]\n` }), tell(ws, id, { type: "load", pct: 100 }));
    st.mock = true;
    tell(ws, id, { type: "output", data: "local mock session (no phalanx --listen found)\ntry: rm -rf /   or   /verbose on\nlocal:~ $ " });
    tell(ws, id, { type: "load", pct: 100 });
    return tell(ws, id, { type: "telemetry", data: MOCK_TELEMETRY });
  }

  if(typeof Bun.connect != "function") return (tell(ws, id, { type: "output", data: "[Bun.connect is not available on this runtime]\n" }), tell(ws, id, { type: "load", pct: 100 }));

  tell(ws, id, { type: "load", pct: 15 }); // the page locks the input until 100 (doc/17_ARCHITECTURE.md, "Web UI load bar")

  const past = loadHistory(info, { limit: 50 });

  if(past) tell(ws, id, { type: "history", ...past }); // before the live events: the socket opens after this

  tell(ws, id, { type: "load", pct: 40 });

  const dec = new TextDecoder();
  let buf = "";

  st.socks.set(id, null); // claim the slot while connecting

  try {
    const sock = await Bun.connect({
      unix: info.sock,
      socket: {
        open() {
          log("attached", info.name, info.sock);
          tell(ws, id, { type: "output", data: `[attached to ${info.name}]\n` });
          tell(ws, id, { type: "load", pct: 100 });
        },
        data(_s, bytes) {
          buf += dec.decode(bytes, { stream: true });

          let nl;
          while((nl = buf.indexOf("\n")) != -1) {
            const l = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            if(l) onSessionLine(ws, id, l);
          }
        },
        close() {
          st.socks.delete(id);
          log("session closed", info.name);
          tell(ws, id, { type: "event", data: { type: "closed" } }); // at once: follow() takes up to 10 s
          follow(ws, id, info.name).then(moved => moved || tell(ws, id, { type: "output", data: `\n[session ${info.name} closed]\n` }));
        },
        error(_s, e) {
          tell(ws, id, { type: "output", data: `\n[socket error: ${e.message}]\n` });
        },
      },
    });

    st.socks.set(id, sock);
  } catch(e) {
    st.socks.delete(id);
    tell(ws, id, { type: "output", data: `[cannot connect to ${info.sock}: ${e.message}]\n` });
    tell(ws, id, { type: "load", pct: 100 });
  }
}

/* ---- quota: what is left of each model, asked of the gateway's dashboard API (cached 20 s) ----
   GET /quota.json -> { at, models: { "<modelId>": { left, used, budget, rpd } }, error? }; left is the smaller
   percent still free of the monthly token budget and the daily request limit (null: no limit known) */

const GW_ORIGIN = (process.env.FREELLMAPI_URL || "http://localhost:3001/v1").replace(/\/v1\/?$/, "");
let quotaCache = { at: 0, body: null };

async function quotaJson() {
  if(quotaCache.body && Date.now() - quotaCache.at < 20000) return quotaCache.body;

  const tokens = dashboardTokens(GW_ORIGIN);
  const get = async p => {
    const r = await fetchWithTokens(`${GW_ORIGIN}${p}`, tokens);
    if(!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 120)}`);
    return r.json();
  };
  let body;

  try {
    const [tu, rl] = await Promise.all([get("/api/fallback/token-usage"), get("/api/fallback/rate-limit-usage")]);
    const m = {};
    const at = id => (m[id] ??= { used: 0, budget: 0, rpdUsed: 0, rpdLimit: 0 });

    for(const x of tu.models ?? []) {
      const e = at(x.modelId);
      e.used += x.used ?? 0;
      e.budget += x.budget ?? 0;
    }
    for(const x of rl.rows ?? [])
      if(x.rpd?.limit > 0) {
        const e = at(x.modelId);
        e.rpdUsed += x.rpd.used ?? 0;
        e.rpdLimit += x.rpd.limit;
      }

    const models = {};

    for(const [id, e] of Object.entries(m)) {
      const left = [e.budget > 0 ? 1 - e.used / e.budget : null, e.rpdLimit > 0 ? 1 - e.rpdUsed / e.rpdLimit : null].filter(v => v !== null);

      models[id] = { left: left.length ? Math.max(0, Math.round(100 * Math.min(...left))) : null, used: e.used, budget: e.budget, rpd: e.rpdLimit ? { used: e.rpdUsed, limit: e.rpdLimit } : null };
    }

    body = { at: Date.now(), models };
  } catch(e) {
    body = {
      at: Date.now(),
      models: {},
      error: `${GW_ORIGIN}: ${e.message}${tokens.length ? "" : " (no dashboard token: set FREELLMAPI_DASHBOARD_TOKEN in phalanxd, or /gateway login in a session)"}`,
    };
  }

  quotaCache = { at: Date.now(), body };
  return body;
}

/* ---- LLM proxy: prompt -> Ollama -> streamed answer -> shell blocks -> AST review -> /run ---- */

const LLM_URL = `${process.env.FREELLMAPI_URL || "http://localhost:3001/v1"}/chat/completions`;
const LLM_KEY = process.env.FREELLMAPI_KEY;
const LLM_MODEL = "auto";
const LLM_SYSTEM = "You are a coding agent. To run something, reply with fenced ```sh blocks. " + "One command per line, no heredocs, no interactive programs; write files with printf or echo.";

/* shell words and operators of one line: "a | b 'c d'" -> [{w:'a'},{op:'|'},{w:'b'},{w:'c d'}] */
function tokenize(line) {
  const out = [];
  let w = null,
    q = null;

  for(let i = 0; i < line.length; i++) {
    const c = line[i];

    if(q) {
      if(c == q) q = null;
      else if(c == "\\" && q == '"' && i + 1 < line.length) w += line[++i];
      else w += c;
    } else if(c == "'" || c == '"') {
      q = c;
      w ??= "";
    } else if(c == "\\" && i + 1 < line.length) w = (w ?? "") + line[++i];
    else if(/\s/.test(c) || "|&;".includes(c)) {
      if(w != null) {
        out.push({ w });
        w = null;
      }
      if(!/\s/.test(c)) {
        let op = c;
        if((c == "|" || c == "&") && line[i + 1] == c) op += line[++i];
        out.push({ op });
      }
    } else w = (w ?? "") + c;
  }

  if(w != null) out.push({ w });
  return out;
}

/* a line as pipelines of commands: "a | b && c" -> [pipeline[a, b], pipeline[c]] */
function parseLine(line) {
  const pipes = [];
  let cur = { type: "pipeline", children: [] },
    argv = [];
  const endCmd = () => {
    if(argv.length) cur.children.push({ type: "command", argv });
    argv = [];
  };
  const endPipe = () => {
    endCmd();
    if(cur.children.length) pipes.push(cur);
    cur = { type: "pipeline", children: [] };
  };

  for(const t of tokenize(line)) {
    if(t.w != null) argv.push(t.w);
    else if(t.op == "|") endCmd();
    else endPipe();
  }

  endPipe();
  return pipes;
}

const HOME_OR_ROOT = /^(\/|\/\*|~|~\/|~\/\*|\$HOME|\$HOME\/\*)$/;
const DANGER = [
  [a => a[0] == "rm" && a.some(x => /^-\w*[rR]/.test(x) || x == "--recursive") && a.slice(1).some(x => HOME_OR_ROOT.test(x)), "recursive delete of / or home"],
  [a => /^mkfs/.test(a[0]), "creates a filesystem"],
  [a => a[0] == "dd" && a.some(x => /^of=\/dev\//.test(x)), "writes to a block device"],
  [a => /^(shutdown|reboot|halt|poweroff)$/.test(a[0]), "stops the machine"],
  [a => a[0] == "sudo" || a[0] == "su", "privilege escalation"],
];

/* why a line must not run, or null */
function dangerOf(line, pipes) {
  if(/:\s*\(\s*\)\s*\{/.test(line)) return "fork bomb";

  for(const p of pipes) {
    const names = p.children.map(c => c.argv[0]);
    if(/^(curl|wget)$/.test(names[0]) && names.slice(1).some(n => /^(sh|bash|zsh)$/.test(n))) return "remote code piped into a shell";

    for(const c of p.children) for (const [test, reason] of DANGER) if(test(c.argv)) return reason;
  }

  return null;
}

/* the commands of all ```sh|bash|shell|zsh blocks in an answer, one per line, comments dropped */
function shellLines(text) {
  const lines = [];

  for(const m of text.matchAll(/```(?:sh|bash|shell|zsh)[^\n]*\n([\s\S]*?)```/g))
    for(let l of m[1].split("\n")) {
      l = l.replace(/^\s*\$\s+/, "").trim();
      if(l && !l.startsWith("#")) lines.push(l);
    }

  return lines;
}

/* the \x1e confirm payload for commands: AST of every line, blocked lines, and the script without them */
function reviewPayload(lines) {
  const ast = [],
    blocked = [],
    safe = [];

  for(const line of lines) {
    const pipes = parseLine(line);
    const reason = dangerOf(line, pipes);

    ast.push(...pipes);
    if(reason) blocked.push({ command: line, reason });
    else safe.push(line);
  }

  return { harness: "confirm", ast, blocked, script: safe.join(" && ") };
}

/* streams the model's answer to the page as output; shell blocks in it go to the review modal */
async function ask(ws, id, prompt) {
  const st = ws.data;

  if(st.asking.has(id)) return tell(ws, id, { type: "output", data: "[the model is still answering]\n" });
  st.asking.add(id);

  let text = "";

  try {
    const res = await fetch(LLM_URL, {
      method: "POST",
      headers: { "content-type": "application/json", ...(LLM_KEY ? { authorization: `Bearer ${LLM_KEY}` } : {}) },
      body: JSON.stringify({
        model: LLM_MODEL,
        stream: true,
        messages: [
          { role: "system", content: LLM_SYSTEM },
          { role: "user", content: prompt },
        ],
      }),
    });

    if(!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);

    const dec = new TextDecoder();
    let buf = "";

    for await(const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });

      let nl;
      while((nl = buf.indexOf("\n")) != -1) {
        const l = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);

        if(!l.startsWith("data:")) continue; // SSE: "data: {json}" lines, "data: [DONE]" at the end

        const body = l.slice(5).trim();
        if(body == "[DONE]") continue;

        const j = JSON.parse(body);
        if(j.error) throw new Error(j.error.message ?? JSON.stringify(j.error));

        const piece = j.choices?.[0]?.delta?.content;
        if(piece) {
          text += piece;
          tell(ws, id, { type: "output", data: piece, llm: true });
        }
      }
    }
  } catch(e) {
    const why = !process.env.FREELLMAPI_URL ? "FREELLMAPI_URL is not set in phalanxd, default used" : "from FREELLMAPI_URL";
    const key = LLM_KEY ? "" : "; FREELLMAPI_KEY is not set in phalanxd";

    tell(ws, id, { type: "output", data: `\n[web ask (phalanxd, web/server.js): POST ${LLM_URL}, model ${LLM_MODEL}: ${e.message} (${why}${key})]\n`, llm: true });
  } finally {
    st.asking.delete(id);
  }

  const lines = shellLines(text);

  if(!lines.length) return tell(ws, id, { type: "output", data: "\n" });

  const payload = reviewPayload(lines);

  st.pending.set(id, payload);
  tell(ws, id, { type: "output", data: `\n\x1e${JSON.stringify(payload)}\n` });
}

/* the modal's answer: yes sends `/run <safe script>` to the session socket, which runs it in qsh */
function answer(ws, id, yes) {
  const st = ws.data;
  const p = st.pending.get(id);

  st.pending.delete(id);

  if(!yes) return tell(ws, id, { type: "output", data: "denied\n" });
  if(!p.script) return tell(ws, id, { type: "output", data: "[nothing safe to run]\n" });

  const sock = st.socks.get(id);

  if(!sock) return tell(ws, id, { type: "output", data: "[no session socket attached: cannot run]\n" });

  log("run", id, p.script);
  sock.write(`/run ${p.script}\n`);
}

/* the browser's answer to an ask_open: one JSON line on the session socket, the session settles it once and tells everyone */
function askReply(ws, id, msg) {
  const sock = ws.data.socks.get(id);

  if(!sock || typeof msg.promptId != "string") return tell(ws, id, { type: "event", data: { type: "ask_error", promptId: msg.promptId, error: "session not attached" } });

  sock.write(`${JSON.stringify({ type: "ask_reply", promptId: msg.promptId, choice: msg.choice, text: msg.text, note: msg.note, by: "web" })}\n`);
}

/* a session takes one line per message: inner newlines become spaces, as ctl.js does */
function input(ws, id, data, files = []) {
  const st = ws.data;
  const line = data.trim();

  if(id == "local" && st.mock && st.confirming) return mockInput(ws, data); // mock's own confirm
  if(st.pending.has(id) && /^[yn]$/i.test(line)) return answer(ws, id, /^y/i.test(line)); // our review
  /* prompt -> gateway, only for the mock: a session's line goes to the session itself or nowhere */
  if(id == "local" && line && !line.startsWith("/") && !/^[yn]$/i.test(line)) return ask(ws, id, line);

  if(id == "local" && st.mock) return mockInput(ws, data);

  const sock = st.socks.get(id);

  if(!sock) return tell(ws, id, { type: "output", data: "[not attached, line not sent: reload the page]\n", llm: true }); // llm: shown in Monitor

  /* images: the session reads the saved files and puts [Image #N] labels in the line (same as phalanx-ctl send --attach) */
  const own = (Array.isArray(files) ? files : []).filter(f => isUpload(uploadDir(), f)).slice(0, 8);

  /* /image takes attached pictures as references */
  if(own.length && /^(?!\/)|^\/image\s/.test(line)) return void sock.write(`${JSON.stringify({ type: "submit", line: line.replaceAll("\n", " "), files: own })}\n`);

  sock.write(`${data.replace(/\n+$/, "").replaceAll("\n", " ")}\n`);
}

/* ---- login (doc/17_ARCHITECTURE.md, "Web console login") ---- */

function page(name, status = 200) {
  return new Response(fs.readFileSync(`${dir}/${name}`, "utf8"), { status, headers: { "content-type": "text/html; charset=utf-8" } });
}

/* POST /login {token, path}: the right token sets the cookie for a year */
async function login(req) {
  let body = {};

  try {
    body = await req.json();
  } catch {}

  if(!safeEqual(String(body.token ?? ""), token)) {
    await new Promise(r => setTimeout(r, 1000));
    log("  login refused");
    return new Response("wrong token", { status: 401 });
  }

  const secure = req.headers.get("x-forwarded-proto") == "https" ? "; Secure" : "";

  log("  login ok");
  return new Response("ok", { headers: { "set-cookie": `${COOKIE}=${token}; Path=${cookiePath(body.path)}; Max-Age=31536000; HttpOnly; SameSite=Strict${secure}` } });
}

async function upload(req) {
  const name = new URL(req.url).searchParams.get("name") ?? "";
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

  if(+(req.headers.get("content-length") ?? 0) > MAX_IMAGE) return json({ error: `${name}: more than ${MAX_IMAGE >> 20} MB` }, 413);

  const r = saveUpload(uploadDir(), name, new Uint8Array(await req.arrayBuffer()));

  log("  upload", name, r.error ?? r.path);
  return json(r, r.error ? 400 : 200);
}

/* GET /picture?path=/p/a.png[&dl]: one picture of the history or an upload */
function picture(url) {
  const path = url.searchParams.get("path") ?? "";

  if(!maySee(path, readPictures(undefined, 2000), uploadDir())) return new Response("not found", { status: 404 });

  try {
    const name = path
      .split("/")
      .pop()
      .replace(/[^\w.-]+/g, "_");
    const headers = { "content-type": pictureType(path), "x-content-type-options": "nosniff", ...(url.searchParams.has("dl") ? { "content-disposition": `attachment; filename="${name}"` } : {}) };

    return new Response(fs.readFileSync(path), { headers });
  } catch {
    return new Response("not found", { status: 404 });
  }
}

const server = Bun.serve({
  port,
  hostname: host,
  websocket: {
    async open(ws) {
      views.add(ws);
      const list = scanSessions();
      log("ws open, sessions:", list.length);
      send(ws, { type: "sessions_list", data: publicList(list) });
      send(ws, { type: "bridge_status", data: await bridgeTargets() });
    },
    async message(ws, raw) {
      let msg;

      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }

      const id = msg.session_id != null ? String(msg.session_id) : null; // or whatever your original line was

      // ... existing attach / input / ask_reply / get_models / ping branches ...

      if(msg.type == "attach") attach(ws, id);
      else if(msg.type == "input" && typeof msg.data == "string") input(ws, id, msg.data, msg.files);
      else if(msg.type == "ask_reply") askReply(ws, id, msg);
      else if(msg.type == "get_models") ws.data.socks.get(id)?.write('{"type":"get_models"}\n');
      else if(msg.type == "ping") ws.data.socks.get(id)?.write(`${JSON.stringify({ type: "ping", payload: msg.payload })}\n`);
      else if(msg.type == "history_more") {
        const info = scanSessions().find(s => s.id == id);
        if(info) {
          const past = loadHistory(info, { limit: msg.limit ?? 50, before: msg.before });
          if(past) tell(ws, id, { type: "history", ...past });
        }
      }
      else if(msg.type == "list") {
        send(ws, { type: "sessions_list", data: publicList(scanSessions()) });
        send(ws, { type: "bridge_status", data: await bridgeTargets() });
      } else if(msg.type == "bridge_focus") {
        activate(String(msg.tab));
      } else if(msg.type == "bridge_status") {
        send(ws, { type: "bridge_status", data: await bridgeTargets() });
      } else if(msg.type == "backlog") {
        send(ws, { type: "backlog", data: await chatBacklog(String(msg.chat)) });
      }
    },
    close(ws) {
      views.delete(ws);
      for(const s of ws.data.socks.values()) s?.end();
      log("ws close");
    },
  },
  async fetch(req, srv) {
    const path = new URL(req.url).pathname;
    log(req.method, path);

    const authed = !auth || safeEqual(parseCookies(req.headers.get("cookie"))[COOKIE] ?? "", token);

    if(req.method == "POST" && path == "/login") return login(req);

    if(!authed && !isPublic(path)) {
      log("  401 (no valid cookie)");
      return path == "/" ? page("login.html", 401) : new Response("unauthorized", { status: 401 });
    }

    /* POST /upload?name=pic.png, the raw image as body: saved for the next prompt; { path } or { error } */
    if(req.method == "POST" && path == "/upload") return upload(req);

    if(path == "/ws")
      return srv.upgrade(req, { data: { socks: new Map(), mock: false, confirming: false, verbose: false, pending: new Map(), asking: new Set() } })
        ? undefined
        : new Response("upgrade failed", { status: 400 });

    if(path == "/pictures") return new Response(JSON.stringify(readPictures()), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
    if(path == "/picture") return picture(new URL(req.url));

    if(path == "/quota.json") return new Response(JSON.stringify(await quotaJson()), { headers: { "content-type": "application/json", "cache-control": "no-store" } });

    const name = path == "/" ? "console.html" : path.slice(1);

    if(!shared.has(name) && !/^[\w.-]+\.(html|js|css|webmanifest|json|svg|png)$/.test(name)) {
      log("  404 (rejected name)", name);
      return new Response("not found", { status: 404 });
    }

    try {
      /* quips.js is shared with the TUI: in the source tree it lives in lib/tui, an install puts a copy next to the page */
      let file = name == "quips.js" && !fs.existsSync(`${dir}/${name}`) ? `${dir}/../lib/tui/quips.js` : `${dir}/${name}`;
      if(shared.has(name) && !fs.existsSync(file)) file = `${dir}/../${name}`;
      const ext = name.split(".").pop();
      const body = fs.readFileSync(file, binary.has(ext) ? undefined : "utf8");
      log("  200", file, body.length, binary.has(ext) ? "bytes" : "chars");
      return new Response(body, { headers: { "content-type": types[ext] + (binary.has(ext) ? "" : "; charset=utf-8"), ...(ext == "json" ? { "cache-control": "no-store" } : {}) } });
    } catch(e) {
      log("  404", e.message ?? e);
      return new Response("not found", { status: 404 });
    }
  },
});

console.log(`web on http://${host}:${port}/${dev ? " (dev mode)" : ""}`);
