#!/usr/bin/env qjsm
/**
 * phalanx-ctl - talk to a running `phalanx --listen` session.
 *
 *   phalanx-ctl list                      live sessions with their state (idle; busy, N queued, quiet for N s; or
 *                                             "no answer" when the session does not greet within 1 s: wedged)
 *   phalanx-ctl [-s SESSION] kill         SIGTERM, SIGKILL after 2 s, remove its control files (a wedged session)
 *   phalanx-ctl [-s SESSION] send LINE    type LINE into the session and
 *                                             print its output until it is idle;
 *                                             a busy session queues LINE: wait
 *                                             until it is read (dropped: exit 1).
 *                                             /image: also waits for the picture and prints
 *                                             "job 1 done: PATH ID:N", or "job 1 failed: WHY"
 *                                             on stderr and exits 1
 *   phalanx-ctl [-s SESSION] watch        print the session's output
 *   phalanx-ctl [-s SESSION] monitor      print what the model does as it happens: reasoning, answer,
 *                                             tool calls and results, each marked (until Ctrl-C, or the
 *                                             session goes idle with -t)
 *   phalanx-ctl [-s SESSION] steer LINE   inject LINE like Ctrl-X Ctrl-S: it goes ahead of the queue
 *                                             and cancels the running request; then waits like send
 *   phalanx-ctl [-s SESSION] cancel      cancel the running request (steer "stop": not sent to the model)
 *   phalanx-ctl [-s SESSION] restart      restart the session (/restart: the harness is checked,
 *                                             the conversation kept) and wait until the new process
 *                                             listens; exit 1 when the restart was refused
 *
 *   phalanx-ctl [-s SESSION] ping [PAYLOAD]   out-of-band ping: the terminal and the Web UI show it, the
 *                                             model never sees it, nothing is queued; PAYLOAD is JSON when
 *                                             it parses, else a string; exits 0 once acknowledged
 *   phalanx-ctl [-s SESSION] asks        list the approvals and questions the session waits on
 *                                             (promptId, kind, title, options)
 *   phalanx-ctl [-s SESSION] reply ID ANSWER   answer one explicitly (nothing answers by itself): an index
 *                                             (1st option = 0, as `asks` prints), or the option text (exact,
 *                                             else a unique prefix); an ask_user prompt takes any text; exit 0
 *                                             once settled, 1 for an unknown ID, a bad answer or a prompt
 *                                             already answered. `send` and `steer` print the open prompt
 *                                             (ID, options) on stderr before they exit 3
 *
 *   phalanx-ctl [-s SESSION] send --attach FILE LINE   also attach an image (.png .jpg .webp .gif) or audio
 *                                             (.wav .mp3) file; --image and --audio are the same, repeatable
 *
 * SESSION is a session name (phalanx --name), a pid, a model-name
 * fragment or a socket path; optional when exactly one session is live.
 * With no matching session it waits (stderr says so) for the user to start
 * one. Options: -t SECS (wait/send timeout, default 600), --json (print the
 * raw events).
 * Exit status: 0 idle again, 3 the session waits for the user at the
 * terminal (y/N or ask_user; `asks` lists it, `reply` answers it), 124 timeout
 * (nothing to wait for, or a send that did not finish),
 * 1 error, or an image job that failed.
 */
import { realpathSync, writeSync } from "node:fs";
import process from "node:process";
import { killSession, listSessions } from "./lib/agent/control-socket.js";
import { checkUnixPath, lineReader, outbox } from "./lib/agent/unix-socket.js";
import { resolveAnswer } from "./lib/agent/ask-answer.js";

/* written straight to the descriptor, so an exit right after loses nothing;
 * a reader that went away is not an error */
function put(fd, text) {
  let bytes = new TextEncoder().encode(text);

  while(bytes.length) {
    try {
      bytes = bytes.subarray(writeSync(fd, bytes));
    } catch(e) {
      if(e.code !== "EAGAIN") return;
      Bun.sleepSync(5);
    }
  }
}

const out = text => put(1, text);
const err = text => put(2, text);

/* rejects for a path that is too long or that nothing listens on; without
 * connectError, qjs-lws calls error() for that too */
async function dial(path, handlers) {
  checkUnixPath(path);
  return Bun.connect({ unix: path, socket: { connectError() {}, ...handlers } });
}

function fail(msg, code = 1) {
  err(`phalanx-ctl: ${msg}\n`);
  process.exit(code);
}

const args = process.argv.slice(2);
let session,
  timeout = 600,
  json = false;
const rest = [],
  files = [];

for(let i = 0; i < args.length; i++) {
  if(args[i] === "-s") session = args[++i];
  else if(args[i] === "-t") timeout = +args[++i];
  else if(args[i] === "--json") json = true;
  else if(["--attach", "--image", "--audio"].includes(args[i])) files.push(args[++i]);
  else rest.push(args[i]);
}

let [cmd, ...words] = rest;
if(cmd === "cancel") [cmd, words] = ["steer", ["stop"]]; /* the steering control word: cancels, is not sent to the model */

/* the greeting of a session says whether it is busy; none within `ms` means it is wedged (its event loop is stuck) */
function probe(info, ms = 1000) {
  return new Promise(resolve => {
    let sock,
      settled = false;
    const done = state => {
      if(settled) return;
      settled = true;
      clearTimeout(timer);
      sock?.end();
      resolve(state);
    };
    const timer = setTimeout(() => done("no answer"), ms);
    const feed = lineReader(l => {
      try {
        const hello = JSON.parse(l);
        done(hello.busy ? `busy, ${hello.queued ? `${hello.queued} queued, ` : ""}quiet for ${Math.round((hello.idleMs ?? 0) / 1000)}s` : "idle");
      } catch(e) {
        done("no answer");
      }
    });

    dial(info.sock, {
      open(s) {
        if(settled) return s.end();
        sock = s;
      },
      data: (s, chunk) => feed(chunk),
      close: () => done("no answer"),
      error: () => done("no answer"),
    }).catch(() => done("no answer"));
  });
}

if(cmd === "list") {
  const all = listSessions();
  const states = await Promise.all(all.map(s => probe(s)));
  all.forEach((s, i) => out(`${s.name}\t${s.pid}\t${s.provider}/${s.model}\t${s.root}\t${s.sock}\t${states[i]}\n`));
  process.exit(0);
}

if(!["send", "steer", "watch", "monitor", "restart", "asks", "reply", "ping", "kill"].includes(cmd))
  fail(
    "usage: phalanx-ctl list | [-s SESSION] send LINE | [-s SESSION] steer LINE | [-s SESSION] cancel | [-s SESSION] watch | [-s SESSION] monitor | [-s SESSION] restart | [-s SESSION] kill | [-s SESSION] ping [PAYLOAD] | [-s SESSION] asks | [-s SESSION] reply ID ANSWER",
  );

const match = s => (session ? s.name === session || String(s.pid) === session || s.sock === session || s.model?.includes(session) : true);
const sessionLabel = session ? `session "${session}"` : "an phalanx --listen session";

/* Nobody listening yet: wait for the user to start one (never started from
   here - it needs their terminal). The message goes to stderr so it shows
   in the controller's output while this blocks. */
let found = listSessions().filter(match);
if(!found.length) {
  err(`phalanx-ctl: waiting for ${sessionLabel} - start one in a terminal: phalanx --listen --name NAME --model M\n`);
  for(let waited = 0; !found.length; waited++) {
    if(waited >= timeout) fail(`gave up waiting for ${sessionLabel} after ${timeout}s`, 124);
    Bun.sleepSync(1000);
    found = listSessions().filter(match);
  }
  err(`phalanx-ctl: found ${found[0].name}\n`);
}

/* an exact name beats a model-name fragment */
if(found.length > 1 && session) {
  const exact = found.filter(s => s.name === session);
  if(exact.length === 1) found = exact;
}

if(found.length !== 1) fail(`${found.length} sessions match, pick one with -s NAME:\n${found.map(s => `  ${s.name}\t${s.pid} ${s.model} ${s.root}`).join("\n")}`);

if(cmd === "kill") {
  const how = killSession(found[0]);
  out(`${found[0].name} (${found[0].pid}): ${how === "kill" ? "killed (SIGKILL)" : how === "term" ? "terminated" : "was not running"}\n`);
  process.exit(0);
}

const line = cmd === "restart" ? "/restart" : words.join(" ");
if((cmd === "send" || cmd === "steer") && !line.trim()) fail(`${cmd}: nothing to send`);
const wire = cmd === "steer" ? `\x18\x13${line.replaceAll("\n", " ")}` : line.replaceAll("\n", " ");
if(cmd === "reply" && words.length < 2) fail("reply: usage reply PROMPTID ANSWER");
/* the payload: JSON when it parses, else the words as one string */
const pingPayload = () => {
  const text = words.join(" ");

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};
const absFiles = files.map(f => {
  try {
    return realpathSync(f);
  } catch(e) {
    fail(`${f}: no such file`);
  }
});
if(files.length && cmd !== "send") fail("--attach/--image/--audio go with send");
const sends = cmd === "send" || cmd === "steer" || cmd === "restart";
const oldSession = found[0];

let sock; // the outbox of the connection, set once it is open

let sent = false,
  accepted = false,
  queued = false, // the line waits in the session's queue: what happens now belongs to another turn
  asked = false,
  lineDone = false, // the line was handled, its image jobs still run
  failed = false;
const jobs = new Set();

/* the end of a send: exit once the line is handled and no job is open */
function finish() {
  lineDone = true;
  if(!jobs.size) process.exit(failed ? 1 : 0);
}

/* one line per image result, the only thing a script has to read */
function showJob(ev) {
  const what = ev.id === null ? "image" : `job ${ev.id}`;
  if(!ev.ok) return err(`${what} failed: ${ev.error}\n`);
  out(`${what} done: ${ev.path}${ev.image ? ` ${ev.image}:${ev.version}` : ""}\n`);
}

/* monitor: a marker line whenever the kind of activity changes, the text follows as it streams */
let lastPhase = "";
function showActivity(ev) {
  const tag = { request: ">> request", reasoning: "-- reasoning", answer: "-- answer", toolcall: "-- tool call", toolresult: "-- tool result", idle: "-- idle" }[ev.phase] ?? `-- ${ev.phase}`;
  const streamed = ev.phase === "reasoning" || ev.phase === "answer";

  if(ev.phase !== lastPhase || !streamed)
    out(`${lastPhase && lastPhase !== ev.phase ? "\n" : ""}${tag}${ev.model ? ` ${ev.model}, ${ev.messages} messages` : ""}${ev.name ? ` ${ev.name}` : ""}${streamed ? "\n" : ""}`);
  if(streamed) out(ev.text);
  else if(ev.phase === "toolcall") out(` ${JSON.stringify(ev.args ?? {}).slice(0, 300)}\n`);
  else if(ev.phase === "toolresult") out(`\n${ev.text.split("\n").slice(0, 12).join("\n")}\n`);
  else out("\n");

  lastPhase = ev.phase;
}

const handle = ev => {
  if(json) out(JSON.stringify(ev) + "\n");

  switch (ev.type) {
    case "hello":
      if(sends) {
        sock.send((files.length && cmd === "send" ? JSON.stringify({ type: "submit", line: wire, files: absFiles }) : wire) + "\n");
        sent = true;
      }
      if(cmd === "ping") sock.send(JSON.stringify({ type: "ping", payload: pingPayload() }) + "\n");
      /* reply waits for the ask_open of its prompt (a late client is sent the open ones at once) */
      if(cmd === "reply")
        setTimeout(() => fail(`${words[0]}: not pending (phalanx-ctl asks lists the open prompts)`), 2000);
      if(cmd === "asks")
        setTimeout(() => {
          if(!asked && !json) out("(no open prompts)\n");
          process.exit(0);
        }, 300);
      break;
    case "ask_open":
      asked = true;
      if(!json && (cmd === "asks" || cmd === "watch" || cmd === "monitor")) out(`? ${ev.promptId}\t${ev.kind}\t${ev.title}\t${ev.options.map((o, i) => `${i}=${o}`).join(" | ")}\n`);
      /* send/steer: the question and how to answer it, on stderr before exit 3 */
      if(!json && (sends ? accepted : false))
        err(`? ${ev.promptId}\t${ev.kind}\t${ev.title}\t${ev.options.map((o, i) => `${i}=${o}`).join(" | ")}\n  answer: phalanx-ctl reply ${ev.promptId} <index or option text>\n`);
      if(cmd === "reply" && ev.promptId === words[0]) {
        const r = resolveAnswer(ev, words.slice(1).join(" "));
        if(r.error) fail(`${ev.promptId}: ${r.error}`);
        sock.send(`${JSON.stringify({ type: "ask_reply", promptId: ev.promptId, ...r, by: "ctl" })}\n`);
      }
      break;
    case "ask_resolved":
      if(!json && (cmd === "watch" || cmd === "monitor" || cmd === "reply")) out(`> ${ev.promptId} answered by ${ev.by}: ${ev.choice ?? ev.text}\n`);
      if(cmd === "reply" && ev.promptId === words[0]) process.exit(0);
      break;
    case "ask_error":
      if(cmd === "reply") fail(`${ev.promptId}: ${ev.error}`);
      break;
    case "ping_ack":
      if(!json) out(`ping acknowledged ${JSON.stringify(ev.payload)}\n`);
      process.exit(ev.ok ? 0 : 1);
      break;
    case "accepted":
      accepted = true;
      break;
    case "queued":
      queued = true;
      err(`phalanx-ctl: ${oldSession.name} is busy, queued at position ${ev.position}; waiting until it is read\n`);
      break;
    case "dequeued":
      queued = false;
      err("phalanx-ctl: read from the queue\n");
      break;
    case "dropped":
      fail("the line was dropped from the queue unread");
      break;
    case "job":
      jobs.add(ev.id);
      break;
    case "job_done":
      jobs.delete(ev.id);
      failed ||= !ev.ok;
      if(!json) showJob(ev);
      if(lineDone) finish();
      break;
    case "output":
      /* after the line was handled the output belongs to other turns */
      if(!json && cmd !== "monitor" && !queued && !lineDone) out(ev.text);
      break;
    case "activity":
      if(!json && cmd === "monitor") showActivity(ev);
      break;
    case "ran":
      /* run beside a turn: its reply is here, the turn is not waited for */
      if((cmd === "send" || cmd === "steer") && accepted && !queued) finish();
      break;
    case "waiting":
      if((cmd === "send" || cmd === "steer") && accepted && !queued && !lineDone) {
        err(`\nphalanx-ctl: session waits for the user at the terminal (${ev.kind}): ${ev.text}\n`);
        /* a moment, so the ask_open that follows is printed with its ID */
        setTimeout(() => process.exit(3), 300);
      }
      break;
    case "ready":
      /* a restart that happened closes the connection, it does not get here */
      if(cmd === "restart" && accepted && !queued) {
        fail("the session did not restart (output above)");
      }
      if((cmd === "send" || cmd === "steer") && accepted && !queued) finish();
      break;
  }
};

/* the old process is gone (or waits for the new one): the same session name comes back under another pid */
function waitRestarted() {
  err(`phalanx-ctl: ${oldSession.name} (${oldSession.pid}) is restarting...\n`);

  for(let waited = 0; waited < timeout; waited++) {
    Bun.sleepSync(1000);
    const back = listSessions().filter(s => s.name === oldSession.name && s.pid !== oldSession.pid);

    if(back.length) {
      out(`restarted: ${back[0].name} ${oldSession.pid} -> ${back[0].pid} (${back[0].provider}/${back[0].model})\n`);
      process.exit(0);
    }
  }

  fail(`${oldSession.name} did not come back within ${timeout}s`, 124);
}

const feed = lineReader(l => {
  if(l) handle(JSON.parse(l));
});

function closed() {
  if(cmd === "restart" && accepted) waitRestarted();
  fail("session closed the connection", cmd === "watch" ? 0 : 1);
}

dial(found[0].sock, {
  open(s) {
    sock = outbox(s);
  },
  data: (s, chunk) => feed(chunk),
  drain: () => void sock?.flush(), // qjs-lws closes on a truthy result
  close: closed,
  error: closed,
}).catch(e => fail(`cannot connect to ${found[0].sock}: ${e.message}`));

if(sends || cmd === "reply" || cmd === "ping" || (cmd === "monitor" && timeout < 600))
  setTimeout(() => {
    if(cmd === "monitor") process.exit(0);
    if(queued) fail(`timeout after ${timeout}s: still queued in ${oldSession.name}, which will run it later; /queue there drops it`, 124);
    if(lineDone && jobs.size) fail(`timeout after ${timeout}s: image job ${[...jobs].join(", ")} still runs in ${oldSession.name}; /image jobs lists it, /image list finds its picture`, 124);
    fail(`timeout after ${timeout}s: ${oldSession.name} (${oldSession.pid}) did not finish; it may keep working or be wedged. phalanx-ctl list shows its state, phalanx-ctl -s ${oldSession.name} kill ends it`, 124);
  }, timeout * 1000);
