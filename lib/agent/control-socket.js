/**
 * Control socket: lets another process (e.g. Claude Code) type into a
 * running, interactive phalanx and read what it prints - the same
 * session the user sees on the terminal, not a fresh conversation.
 *
 * Unix stream socket at `<runtime dir>/o<pid>.s`  plus `<dir>/<pid>.json` (what a
 * client needs to pick a session). Client -> server: plain text, one input
 * line per line. Server -> client: one JSON object per line:
 *   {type:'hello', ...info, busy, idleMs}   on connect; idleMs = ms since the session last produced output or activity
 *   {type:'accepted'}               a line was taken (it may still be queued)
 *   {type:'queued', position}       to the sender: its line waits behind the running turn; later, once:
 *   {type:'dequeued'}               it is run now
 *   {type:'dropped'}                it left the queue unread (/queue drop, /stop, pulled into the input line)
 *   {type:'output', text}           everything the REPL prints (ANSI stripped)
 *   {type:'waiting', kind, text}    a y/N or ask_user question is on the
 *                                   terminal; only the user can answer it
 *   {type:'ready'}                  every submitted line has been handled
 *   {type:'info', ...}              session info changed (the model, after /model)
 *   {type:'ping_ack', payload, ok, at}  the answer to a client's {"type":"ping","payload":ANY}: out-of-band,
 *                                   never a prompt, never queued; the other clients get {type:'ping', payload, at}
 *   {type:'activity', phase, ...}   what the model does now, structured, for monitoring:
 *       phase 'request'     {model, messages}  a request goes out
 *       phase 'reasoning'   {text}             reasoning text as it streams
 *       phase 'answer'      {text}             reply text as it streams
 *       phase 'toolcall'    {name, args}       a tool is about to run
 *       phase 'toolresult'  {name, text, ansi} what it returned (cut); ansi: coloured
 *       phase 'idle'                           nothing runs
 *       phase 'panel'       {n, id?, title, text, vonly}  a panel of the TUI (report, reasoning, request box);
 *                                                  vonly: the TUI shows it only while verbose (always sent); a live
 *                                                  panel repeats with its id, the client redraws it
 *       phase 'note'        {n, text, kind}    a note or card line of the TUI (SGR colours kept)
 *                                                  n = messages in the conversation then; both are also appended to
 *                                                  transcript.jsonl (lib/session/transcript.js), the web history
 *   {type:'ran'}                    to the sender of a line run at once, beside a turn: its reply was sent
 *   {type:'job', id, label}         to the sender of an /image line: a picture request started
 *   {type:'job_done', id, ok, path?, image?, version?, error?}
 *                                   to the same client when it ends; id null: failed before a job, or a get
 *   {type:'net_state', data}        the lws sockets once a second (see netState), when they changed
 *   {type:'theme', data}            data {types: palette.js panelTheme, roles: accent, numbers, tokens, tools, instant: regex sources of the commands that run at once} of the TUI theme; a client that connects
 *                                   later gets the last one right after 'hello'
 *   {type:'inspect', data}          the web inspector's tabs (lib/agent/inspect.js), the keys that changed; a client that
 *                                   connects later gets the merged snapshot at once
 *   {type:'ask_open', promptId, kind, title, message, options, detail}
 *                                   an approval or question opened (kind choose|confirm|ask);
 *                                   every prompt still open is sent again right after 'hello'
 *   {type:'ask_resolved', promptId, by, choice?, text?, note?}
 *                                   it was answered (once, by `by`): close the view
 *   {type:'ask_error', promptId, error}   to the sender of a reply that was refused
 * Client -> server, besides plain text: one JSON line answers a prompt
 *   {"type":"ask_reply","promptId":"p1-3","choice":0}      choose/confirm: option index
 *   {"type":"ask_reply","promptId":"p1-4","text":"..."}    ask: the answer; "note" and "by" are optional
 * ("ask_respond" is the same). The first reply wins, a later one gets ask_error.
 * A line starting with Ctrl-X Ctrl-S (\x18\x13) steers: it is sent ahead of
 * the queue and cancels the running request, like the keys on the terminal.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { checkUnixPath, lineReader, outbox } from './unix-socket.js';

/* whether the process exists and may be signalled */
const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/* a process that left in between is fine */
const signal = (pid, name) => {
  try {
    process.kill(pid, name);
  } catch {}
};

/* an existing directory is fine */
const makeDir = dir => {
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch {}
};

/* rmSync throws on a missing file, the sock/json files often are */
const remove = path => rmSync(path, { force: true });

export function controlDir() {
  const base = process.env.XDG_RUNTIME_DIR || `${process.env.HOME}/.cache`;
  return `${base}/phalanx`;
}

/** @returns {object[]} info of every live session, stale ones are removed */
export function listSessions(dir = controlDir()) {
  const sessions = [];
  let names = [];

  try {
    names = readdirSync(dir);
  } catch {}

  for(const name of names) {
    if(!name.endsWith('.json')) continue;

    try {
      const info = JSON.parse(readFileSync(`${dir}/${name}`, 'utf8'));
      if(alive(info.pid)) sessions.push(info);
      else {
        remove(`${dir}/${name}`);
        remove(info.sock);
      }
    } catch {}
  }

  return sessions;
}

/**
 * killSession: ends a session that does not answer, and removes its control files.
 *
 *   killSession(info)              // SIGTERM, then SIGKILL after 2 s if it is still there
 *
 *   object  info   one entry of listSessions() ({ pid, sock, name })
 *   number  graceMs  how long the process gets to exit on SIGTERM (default 2000)
 *   string  dir      control directory (default controlDir())
 *
 *   returns  'term' (it left on SIGTERM), 'kill' (SIGKILL was needed), 'gone' (it was not running)
 */
export function killSession(info, { graceMs = 2000, dir = controlDir() } = {}) {
  let how = 'gone';

  if(alive(info.pid)) {
    signal(info.pid, 'SIGTERM');
    how = 'term';

    for(let waited = 0; alive(info.pid); waited += 50) {
      if(waited >= graceMs) {
        signal(info.pid, 'SIGKILL');
        how = 'kill';
        break;
      }
      Bun.sleepSync(50);
    }
  }

  remove(info.sock);
  remove(`${dir}/${info.pid}.json`);
  return how;
}

/** `{"type":"submit","line":S,"files":[PATH]}` => { line, files }, else null; files are absolute paths */
export function submitOf(line) {
  if(!line.startsWith('{"type":"submit"')) return null;
  try {
    const m = JSON.parse(line);
    if(m?.type !== 'submit' || typeof m.line !== 'string') return null;
    return { line: m.line, files: (Array.isArray(m.files) ? m.files : []).filter(f => typeof f == 'string').slice(0, 8) };
  } catch {
    return null;
  }
}

/** `{"type":"ping","payload":ANY}` => { payload }, else null; the payload is any JSON value */
export function pingOf(line) {
  if(line[0] !== '{') return null;

  try {
    const m = JSON.parse(line);
    return m?.type === 'ping' ? { payload: m.payload } : null;
  } catch {
    return null;
  }
}

/** a client's JSON answer to a prompt, or null for an ordinary line: choice is made a number, by is kept short */
export function askReply(line) {
  if(line[0] !== '{') return null;

  let m;

  try {
    m = JSON.parse(line);
  } catch {
    return null;
  }

  if((m?.type !== 'ask_reply' && m?.type !== 'ask_respond') || typeof m.promptId !== 'string') return null;

  const choice = typeof m.choice == 'string' && /^\d+$/.test(m.choice) ? +m.choice : m.choice;

  return { promptId: m.promptId, choice, text: m.text, note: m.note, by: String(m.by || 'remote').slice(0, 16) };
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\r/g;

let binds = 0; // makes the name a listener binds unique

/* what a turn does after an activity, undefined when it says nothing new */
export function doingOf(phase, data) {
  if(phase === 'toolcall') return data?.name;

  return { request: 'thinking', reasoning: 'thinking', toolresult: 'thinking', answer: 'responding', idle: '' }[phase];
}

/* 'idle', 'waiting for you', or what runs */
export const sessionStatus = (asks, busy, doing) => (asks ? 'waiting for you' : busy ? doing || 'busy' : 'idle');

export class ControlSocket {
  #srv;
  #clients = new Map(); // socket -> { out: outbox, feed: (chunk) => void }
  #info;
  #infoPath;
  #onLine;
  #busy;
  #doing = ''; // what the running turn does now, from the last activity
  #statusTimer;
  #lastAt = Date.now(); // the last output or activity of the session, for `phalanx-ctl list`
  #ask;
  #snap = {}; // the merged `inspect` data, sent to a client that connects later
  #live = new Map(); // id -> the last 'panel' activity of a live panel, sent to a client that connects mid-turn
  #net = null; // the last net_state, sent to a client that connects later
  #theme = null; // the last theme event, likewise
  onGetModels = null; // set by the session: builds and sends the model table now
  onPing = null; // set by the session: shows a ping (payload) to the terminal user
  queued = () => 0; // set by the session: how many prompts wait, for `phalanx-ctl list`
  #models = null; // the last model table event, likewise

  /**
   * @param {object} info  fields published for clients (model, root, ...)
   * @param {(line: string, now: boolean, files: string[]|undefined, tell: Function) => void} onLine  a client submitted a line, `now` when it steers (Ctrl-X Ctrl-S), `files` image/audio paths to attach, `tell(fate, position)` reports to that client what happens to a queued line
   * @param {() => boolean} busy  whether a line is being handled now
   * @param {{reply: (msg: object) => {ok: boolean, error?: string}, pending: () => object[]}} [ask]  the prompt broker's side: answers a prompt, lists the open ones
   * @param {string} [path]  socket path; default o<pid>.s in the runtime directory (controlDir()'s parent), short enough to be bound whole
   */
  constructor(info, onLine, busy, path, ask) {
    const dir = controlDir();
    makeDir(dir.slice(0, dir.lastIndexOf('/')));
    makeDir(dir);

    const pid = process.pid;
    this.path = path ?? `${dir.slice(0, dir.lastIndexOf('/'))}/o${pid}.s`;
    this.#infoPath = `${dir}/${pid}.json`;
    this.#info = { pid, sock: this.path, startedAt: new Date().toISOString(), ...info };
    this.#onLine = onLine;
    this.#busy = busy;
    this.#ask = ask;
  }

  start() {
    /* stop() unlinks the name it bound, after close() has returned: bound
     * aside and renamed, it cannot take a successor's file with it */
    const bound = `${this.path}~${++binds}`;

    checkUnixPath(bound);

    try {
      this.#srv = Bun.listen({
        unix: bound,
        socket: {
          open: conn => this.#accept(conn),
          data: (conn, chunk) => this.#clients.get(conn)?.feed(chunk),
          drain: conn => void this.#clients.get(conn)?.out.flush(), // qjs-lws closes on a truthy result
          close: conn => this.#drop(conn),
          error: conn => this.#drop(conn),
        },
      });
      renameSync(bound, this.path);
    } catch(e) {
      throw new Error(`cannot listen on ${this.path}: ${e?.message || e?.code || e}`);
    }

    this.#writeInfo();
    /* a timer, as a command or an open prompt changes this without activity */
    this.#statusTimer = setInterval(() => this.refreshStatus(), 1000);
  }

  /* `status` of the info file: what the session chooser says of it */
  refreshStatus() {
    const status = sessionStatus(!!this.#ask?.pending().length, this.#busy(), this.#doing);

    if(status === this.#info.status) return;
    this.#info.status = status;
    this.#writeInfo();
  }

  #writeInfo() {
    writeFileSync(this.#infoPath, JSON.stringify(this.#info) + '\n');
  }

  #accept(conn) {
    this.#clients.set(conn, { out: outbox(conn), feed: lineReader(line => this.#line(conn, line)) });
    this.#send(conn, { type: 'hello', ...this.#info, caps: ['get_models', 'ping'], busy: this.#busy(), queued: this.queued(), idleMs: Date.now() - this.#lastAt });
    if(this.#theme) this.#send(conn, this.#theme);
    if(this.#net) this.#send(conn, this.#net);
    if(this.#models) this.#send(conn, this.#models);
    if(Object.keys(this.#snap).length) this.#send(conn, { type: 'inspect', data: this.#snap });
    for(const ev of this.#live.values()) this.#send(conn, ev); // the live panels still running
    for(const ev of this.#ask?.pending() ?? []) this.#send(conn, ev); // a client that attaches late still sees what waits
  }

  #line(conn, raw) {
    const line = raw.replace(/\r$/, '');

    if(!line.trim()) return;

    if(line === '{"type":"get_models"}') {
      if(this.#models) this.#send(conn, this.#models);
      else this.onGetModels?.();
      return;
    }

    const ping = pingOf(line);

    if(ping) {
      const at = Date.now();

      this.onPing?.(ping.payload, at);
      for(const c of this.#clients.keys()) if(c !== conn) this.#send(c, { type: 'ping', payload: ping.payload, at });
      this.#send(conn, { type: 'ping_ack', payload: ping.payload, ok: true, at });
      return;
    }

    const reply = askReply(line);

    if(reply) {
      const r = this.#ask?.reply(reply) ?? { ok: false, error: 'no prompts here' };
      if(!r.ok) this.#send(conn, { type: 'ask_error', promptId: reply.promptId, error: r.error });
      return;
    }

    const sub = submitOf(line);

    this.#send(conn, { type: 'accepted' });

    const tell = (type, position) => this.#send(conn, { type, ...(position && { position }) });
    /* an event for this client alone: the reply to its command */
    tell.reply = ev => this.#send(conn, ev);

    if(sub) this.#onLine(sub.line, false, sub.files, tell);
    else if(line.startsWith('\x18\x13')) {
      const text = line.slice(2).trim();
      if(text) this.#onLine(text, true, undefined, tell);
    } else this.#onLine(line, false, undefined, tell);
  }

  #send(conn, obj) {
    const out = this.#clients.get(conn)?.out;

    try {
      if(out && !out.send(JSON.stringify(obj) + '\n')) this.#drop(conn);
    } catch {
      this.#drop(conn);
    }
  }

  #drop(conn) {
    if(!this.#clients.delete(conn)) return;
    conn.end();
  }

  /** @param {object} patch  inspector keys that changed: merged into the snapshot and sent to every client */
  inspect(patch) {
    Object.assign(this.#snap, patch);
    this.event({ type: 'inspect', data: patch });
  }

  /** whether any client is connected */
  get hasClients() {
    return this.#clients.size > 0;
  }

  /** @param {object} obj  an event for every connected client */
  event(obj) {
    if(obj.type === 'net_state') this.#net = obj;
    if(obj.type === 'theme') this.#theme = obj;
    if(obj.type === 'models') this.#models = obj;
    for(const conn of this.#clients.keys()) this.#send(conn, obj);
  }

  /** Publishes changed session info (e.g. the model after /model). */
  update(patch) {
    Object.assign(this.#info, patch);

    this.#writeInfo();
    this.event({ type: 'info', ...patch });
  }

  /** @param {string} phase  see the 'activity' event above */
  activity(phase, data) {
    this.#lastAt = Date.now();
    this.#doing = doingOf(phase, data) ?? this.#doing;
    const ev = { type: 'activity', phase, ...data };
    if(phase === 'panel' && data?.id) this.#live.set(data.id, ev);
    if(this.#clients.size) this.event(ev);
  }

  /** the live panels are finished (the turn is idle): a later client reads them from the transcript */
  endLive() {
    this.#live.clear();
  }

  output(text) {
    this.#lastAt = Date.now();
    if(!this.#clients.size) return;
    const t = String(text).replace(ANSI, '');
    if(t) this.event({ type: 'output', text: t });
  }

  close() {
    clearInterval(this.#statusTimer);
    for(const conn of [...this.#clients.keys()]) this.#drop(conn);
    /* qjs-lws writes and closes on a later turn of the loop, and stop(true)
     * drops what is still queued: the listener lives a moment longer */
    const srv = this.#srv;

    this.#srv = undefined;
    if(srv) setTimeout(() => srv.stop(true), 50);
    remove(this.path);
    remove(this.#infoPath);
  }
}
