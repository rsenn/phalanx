import { selectionOfIds } from '../session/context-selector.js';
import { resolveDir } from '../paths.js';
import { pickMessages, withPairs, removeMessages, restoreMessages, isLatest, loadRemovals, saveRemovals } from '../session/context-edit.js';
import { summarizeMessages, messageParts } from '../tui/context-view.js';
import { summaryTarget, summaryClient, asSummarizer } from '../failover/summary-model.js';
import { summarize, digest, modelFault } from '../failover/handoff.js';
import { undoJournal } from '../agent/file-edit.js';
import { harness } from '../agent/state.js';
import { clearChanges } from '../session/changes-store.js';
import { endTask } from '../session/task.js';
import { runCommand } from '../run-command.js';
import { note, waveNote, mirror } from '../look.js';
import { getcwd, getpid, rename, stat } from 'quickjs:os';
import { listSessions } from '../agent/control-socket.js';
import { funnyName } from '../session/session-name.js';
import { piped, red } from '../ansi.js';
import { colorMeta } from '../tui/rawcolor.js';
import { getenv, open as fopen, popen } from 'std';
import { sessionKey, loadSessionState, sessionDir, sessionFile, readSession, listSavedSessions, runningPid, markRunning } from '../session/session-cache.js';
import { formatMeta } from '../session/usage-stats.js';
import { pickClipboardTool } from '../attach/clipboard.js';
import { renderExport, renderToolExport } from '../session/replay.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { HANDOFF_MODEL } from '../failover/handoff.js';
import { runtime } from '../session/runtime.js';
import { flushState, logTurn } from '../session/persist.js';
import { restartHook } from '../session/restart.js';
import { sessionsCommand } from '../tui/session-browser.js';
import { sessionName } from '../session/session-name.js';
import { compactHook } from '../failover/compact-hook.js';
import { handoffHook } from '../failover/handoff.js';
import { handoffDialog, runForm } from './dialogs.js';
import { projectHandoff } from '../planner/handoff.js';
import { parseCount } from '../count-arg.js';

/* /exit - quit.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdExit(prompt) {
  const { repl } = runtime;
  flushState();
  return repl.exit(0);
}

const removalsFile = () => sessionFile(runtime.cacheKey, 'removed.json');

/* the selection after `msg:` on a command line, null when there is none */
const msgArg = text => /(?:^|\s)msg:\s*([\s\S]*)$/i.exec(text)?.[1] ?? null;

/* take the newest removal back; false when there is none */
function undoRemoval() {
  const { agent, saveSession } = runtime;
  const list = loadRemovals(removalsFile()),
    removal = list.pop();

  if(!removal) return false;

  restoreMessages(agent.messages, removal);
  agent.baseMessageCount += removal.base;
  saveRemovals(removalsFile(), list);
  saveSession();
  runtime.tui?.drawStatus();
  console.log(note(`${removal.removed.length} messages put back`, "ok"));
  return true;
}

/* remove the picked messages, with `put` in their place, and keep them for
 * /undo.
 */
function editContext(picked, put = []) {
  const { agent, saveSession } = runtime;
  const removal = removeMessages(agent.messages, picked, { base: agent.baseMessageCount, put });

  agent.baseMessageCount -= removal.base;
  saveRemovals(removalsFile(), [...loadRemovals(removalsFile()), removal]);
  saveSession();
  runtime.tui?.drawStatus();
}

/* the messages a removal would take, shown and confirmed; null otherwise.
 *
 *   string  text  the selection
 *   string  verb  what the question offers to do
 */
async function confirmPicked(text, verb) {
  const { agent, repl } = runtime;
  const { sel, picked, error } = pickMessages(text, agent.messages);

  if(error) return void console.log(note(error, "warn")) ?? null;

  const cut = withPairs(agent.messages, picked);

  if(!cut.length) return void console.log(note("nothing to take out (the system prompt stays)", "warn")) ?? null;

  const extra = cut.filter(i => !picked.includes(i)).length;

  console.log(summarizeMessages(cut.map(i => agent.messages[i])));

  const view = () => repl.openPager(`${verb.toLowerCase()} ${cut.length} messages (${sel})`, "", { parts: messageParts(cut.map(i => agent.messages[i])) });
  const answer = await repl.choose(`${verb} these ${cut.length} messages (${sel}${extra ? `, ${extra} more to keep tool calls whole` : ""})?`, [verb, "Cancel"], { view });

  return answer === 0 ? cut : null;
}

/* /undo - restore every file the model changed during the last prompt, or the
 * messages just taken out of the context; `/undo context` always the latter.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdUndo(prompt) {
  const { agent } = runtime;
  const context = /\s+context$/.test(prompt),
    newest = loadRemovals(removalsFile()).at(-1);

  if(context || (newest && isLatest(agent.messages, newest))) {
    if(!undoRemoval()) console.log("(no removed messages to put back)");
    return;
  }

  const undone = undoJournal();
  /* the user took the last turn's changes back: a signal for the fit (turns.jsonl) */
  if(undone.length) logTurn(runtime.client, runtime.usageSession, { type: "undo", at: Date.now(), files: undone.length });
  console.log(undone.length ? `(restored: ${undone.join(", ")})` : "(nothing to undo - no file was changed by the last prompt)");
  return;
}

/* /diff - git diff of the project.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdDiff(prompt) {
  const { opts } = runtime;
  const inside = await runCommand("git rev-parse --is-inside-work-tree", { cwd: opts.root });
  if(inside.status !== 0) return void console.log(note(`${opts.root} is no git repository: nothing to diff`, "warn"));

  const { output } = await runCommand("git diff --stat && git diff", { cwd: opts.root });
  console.log(output || "(no changes)");
  return;
}

/* /reset - clear conversation history.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdReset(prompt) {
  const { agent, saveSession } = runtime;
  agent.messages.length = agent.baseMessageCount;
  clearChanges(); /* the diff pane (Alt-1) starts over too */
  endTask();
  saveSession();
  runtime.tui?.drawStatus();
  console.log(note("conversation reset", "ok"));
  return;
}

/* /clear - wipe conversation history completely, including the initial
 * project scan. `/clear msg:SEL` removes only those messages.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdClear(prompt) {
  const { agent, saveSession } = runtime;
  const text = msgArg(prompt);

  if(text !== null) {
    const cut = await confirmPicked(text, "Remove");

    if(!cut) return;
    editContext(cut);
    return void console.log(note(`${cut.length} messages removed; /undo puts them back`, "ok"));
  }

  // Keep the system prompt (first message if it has role 'system')
  const systemPrompt = agent.messages[0]?.role === "system" ? agent.messages[0] : null;
  agent.messages.length = 0;
  if(systemPrompt) agent.messages.push(systemPrompt);
  agent.baseMessageCount = systemPrompt ? 1 : 0;
  agent.stats?.markCleared();
  clearChanges(); /* the diff pane (Alt-1) starts over too */
  endTask();
  saveSession();
  runtime.tui?.drawStatus();
  console.log(note("context cleared", "ok"));
  return;
}

/* moves every path the running session holds to the directory of `key`.
 *
 *   string  key  the new session key, its directory already renamed
 */
function repointSession(key) {
  const { agent, journal, repl } = runtime;

  runtime.cacheKey = runtime.usageSession = key;
  markRunning(key);
  if(agent?.store) agent.store.path = sessionFile(key, 'session.json');
  if(agent?.log) agent.log.path = sessionFile(key, 'session.log');
  if(agent?.fileExchange) agent.fileExchange.diffDir = `${sessionDir(key)}/diffs`;
  if(journal) journal.path = sessionFile(key, 'transcript.jsonl');
  if(repl) repl.historyPath = sessionFile(key, 'history');
}

/* /rename - rename the session.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdRename(prompt) {
  const { control, opts, tui } = runtime;
  /* no argument: a new funny name */
  const name = prompt.slice("/rename".length).trim() || funnyName(listSessions().map(s => s.name));
  if(!/^[\w.:@+-]+$/.test(name)) return void console.log(red("error: a session name is letters, digits and . _ : @ + - only"));
  if(listSessions().some(s => s.name === name && s.pid !== getpid())) return void console.log(red(`error: another session is already called "${name}"`));

  opts.name = name;
  control?.update({ name });
  tui?.drawStatus();

  /* G4: /rename moves the saved session files (state.json, session.log)
     so a restarted session under the new name picks up the same history. Refuse
     (keeping the old key) when the destination session dir already exists. */
  const { cacheKey, saveSession } = runtime;
  if(cacheKey && cacheKey !== sessionKey({ name, root: opts.root })) {
    const from = sessionDir(cacheKey);
    const to = sessionDir(sessionKey({ name, root: opts.root }));
    if(stat(to)[0]) return void console.log(red(`error: a session already exists at "${to}"; /rename would overwrite it`));
    if(rename(from, to) === 0) {
      /* the brief belongs to the project root, not to the session's name */
      const home = sessionKey({ root: opts.root });
      if(cacheKey === home && stat(`${to}/brief.json`)[0]) rename(`${to}/brief.json`, sessionFile(home, 'brief.json'));
      repointSession(sessionKey({ name, root: opts.root }));
      saveSession?.();
    }
  }

  return void console.log(note(`session name: ${name}${control ? "" : " - takes effect with /remote-control"}`));
}

/* /sessions - browse the saved sessions.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdSessions(prompt) {
  const { cacheKey, repl, saveSession } = runtime;
  const args = prompt.slice("/sessions".length).trim().split(/\s+/).filter(Boolean);

  /* the browser: a list and the details of the highlighted session, Enter loads it, i inspects it */
  if(!args.length && !piped && !runtime.remote) {
    const sessions = listSavedSessions();
    if(!sessions.length) return void console.log("(no saved sessions)");

    const running = new Map();
    for(const s of listSessions()) {
      if(s.pid === getpid()) continue;
      running.set(s.name, { pid: s.pid, name: s.name });
      if(s.root) running.set(sessionKey({ root: s.root }), { pid: s.pid, name: s.name });
    }

    const opened = repl.openSessionBrowser({
      sessions,
      live: key => running.get(key) ?? (runningPid(key) ? { pid: runningPid(key) } : null),
      ownKey: cacheKey,
      ownPid: getpid(),
      readSession,
      home: getenv("HOME") ?? "",
      onLoad: async key => {
        saveSession();
        console.log(note(`loading session ${key} ...`));
        console.log(red(await restartHook({ session: key, saved: loadSessionState(key) })));
      },
    });
    if(opened) return;
  }

  return void console.log(sessionsCommand(args[0] === "list" ? [] : args, cacheKey));
}

/* /restart - restart the harness with current session state.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdRestart(prompt) {
  const force = prompt === "/restart force";
  const check = harness.target ? "smoke.sh, about a minute" : "--help";
  console.log(waveNote(force ? "restarting now with the current session state (no check)" : `restarting with the current session state after a check (${check})`));
  /* only a refused restart returns; the web shows what is mirrored */
  const error = red(await restartHook(force ? { force } : undefined));
  mirror(error, "warn");
  console.log(error);
}

/* /last - everything known about the last request.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdLast(prompt) {
  const { agent } = runtime;
  const n = parseCount(prompt.slice(5)) || 0;
  const text = formatMeta(agent.stats.get(n));
  return void console.log(piped ? text : colorMeta(text));
}

/* /export - export the conversation.
 *
 *   string  prompt  `/export [-|FILE] [msg:SEL]`; `-` prints the text,
 *                   FILE is written, neither asks
 *                   `/export tools [N] [as=text|openai] [-|FILE]`: the tool
 *                   calls with their results only
 */
export async function cmdExport(prompt, send = false) {
  const { agent } = runtime;
  const text = msgArg(prompt);
  let messages = agent.messages.slice(agent.baseMessageCount);

  if(text !== null) {
    const { picked, error } = pickMessages(text, agent.messages);

    if(error) return void console.log(note(error, "warn"));
    messages = picked.map(i => agent.messages[i]);
  }

  /* what stands before msg: */
  const rest = prompt.slice('/export'.length).replace(/(^|\s)msg:[\s\S]*$/i, '').trim();
  const [first, ...words] = rest.split(/\s+/);

  if(first === "tools") {
    let n = 0,
      as = "text";
    const to = words.filter(w => {
      if(/^\d+$/.test(w)) n = +w;
      else if(/^as=(text|openai)$/.test(w)) as = w.slice(3);
      else return true;
      return false;
    });
    if(to.some(w => w.startsWith("as="))) return void console.log(note("/export tools: as=text or as=openai", "warn"));

    const calls = renderToolExport(messages, { n, as });

    if(!calls) return void console.log(note("no tool call to export; /export tools N takes the last N", "warn"));
    return deliver(calls, { to: to.join(" "), send, what: "Tool calls" });
  }

  return deliver(renderExport(messages) || "(empty conversation)", { to: rest, send, what: "Conversation" });
}

/* print, write, copy or save a document; asks only when `to` names nothing */
async function deliver(transcript, { to, send, what, suffix = "" }) {
  const { opts, repl } = runtime;

  if(to === '-') console.log(transcript);
  else if(to === "clip") return toClipboard(transcript, what), transcript;
  else if(to) saveExport(resolveDir('.', to), transcript);
  /* with to=ID and no place named there is nothing to ask */
  if(to || send) return transcript;

  const k = await repl.choose("Select export method", ["Copy to clipboard", "Save to file"]);

  /* a dismissed dialog exports nothing */
  if(k !== 0 && k !== 1) return;
  if(k === 0) return toClipboard(transcript, what);

  const ts = new Date().toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "");
  const name = sessionName(opts).replaceAll(/[:/]/g, "-");
  saveExport(`${getcwd()[0]}/${ts}-${name}${suffix}.txt`, transcript);
}

function toClipboard(text, what) {
  const tool = pickClipboardTool();
  if(!tool) return void console.log(red('(no clipboard tool found: install wl-clipboard (wl-copy), xclip, xsel or pbcopy, or pick "Save to file")'));

  const p = popen(tool === "wl-copy" ? "wl-copy" : tool === "xclip" ? "xclip -selection clipboard" : tool === "xsel" ? "xsel --clipboard --input" : "pbcopy", "w");
  p.puts(text);
  p.close();
  console.log(`\x1b[32m✓ ${what} copied to clipboard\u001b[0m (${tool})`);
}

/* /handoff for=planner [out=clip|FILE|-] [GOALS]: the planner's first
 * message, built by the harness, no model call */
async function cmdPlannerHandoff(arg, send) {
  const { opts } = runtime;
  let to = "";
  const goals = arg
    .replace(/(^|\s)for=planner(?=\s|$)/, " ")
    .replace(/(^|\s)out=(\S+)/, (_, lead, value) => ((to = value), lead))
    .trim();

  return deliver(await projectHandoff({ root: opts.root, model: opts.model, goals }), { to, send, what: "Planner handoff", suffix: "-planner" });
}

function saveExport(path, transcript) {
  const f = fopen(path, "w");
  if(!f) return void console.log(red(`(cannot write ${path})`));

  f.puts(transcript);
  f.close();
  console.log(`\x1b[32m✓ Conversation exported to:\u001b[0m ${path}`);
}

/* /files - dump this session's file exchange.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdFiles(prompt) {
  const { agent } = runtime;
  console.log(agent.fileExchange.dump());
  return;
}

/* replace only the picked messages with one summary of them */
async function compactPicked(text, named) {
  const { agent, opts } = runtime;
  const cut = await confirmPicked(text, "Summarize");

  if(!cut) return;

  const messages = cut.map(i => agent.messages[i]);
  const hopts = { model: named ?? opts.summarizeModel ?? opts.handoffModel ?? HANDOFF_MODEL, host: opts.host, port: opts.port, client: named ? undefined : opts.summarizeClient };
  const t = named ? await summaryClient(named, opts) : null;

  if(t) Object.assign(hopts, { model: t.model, client: t.client ? asSummarizer(t.client) : undefined });

  let summary;
  try {
    summary = await summarize(messages, hopts);
  } finally {
    t?.client?.destroy?.();
  }
  const ids = messages.map(m => m.id);

  editContext(cut, [{ role: "user", content: `[compacted] Messages ${selectionOfIds(ids)} were replaced by this summary of them (${summary ? `written by ${t?.client ? t.model : "a local model"}` : "a plain digest"}):\n\n${summary ?? digest(messages)}` }]);
  console.log(note(`${cut.length} messages replaced by a summary; /undo puts them back`, "ok"));
}

/* /compact - summarize the older turns now with a local model and keep the
 * last N; `/compact msg:SEL` summarizes only those messages, model=NAME
 * picks the model for this run, of any provider.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdCompact(prompt) {
  const { agent } = runtime;
  let model;
  const keep = prompt
      .slice("/compact".length)
      .replace(/(^|\s)model=(\S+)/, (_, lead, name) => ((model = name), lead))
      .trim(),
    text = msgArg(keep);
  const fault = model ? summaryTarget(model, runtime.opts).fault : "";

  if(fault) return void console.log(red(`error: ${fault}`));
  if(text !== null) return compactPicked(text, model);
  await compactHook(agent.messages, { force: true, keepTurns: keep ? parseCount(keep) : undefined, model });
  return;
}

/* /handoff - write a handoff summary of the conversation with the local model.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdHandoff(prompt, formed = false, send = false) {
  const { agent } = runtime;
  const arg = prompt.slice("/handoff".length).trim(),
    text = msgArg(arg);

  if(/(^|\s)for=planner(?=\s|$)/.test(arg)) {
    if(/(^|\s)model=/.test(arg)) return void console.log(note("for=planner calls no model: leave out model=", "warn"));
    return cmdPlannerHandoff(arg, send);
  }

  if(text !== null) {
    const { picked, error } = pickMessages(text, agent.messages);
    const options = arg.slice(0, arg.search(/(^|\s)msg:/i)).trim();

    if(error) return void console.log(note(error, "warn"));
    if(/\breplace=on\b/.test(options)) return void console.log(note("replace=on takes the whole conversation; /compact msg:... replaces a part", "warn"));
    return handoffHook(withPairs(agent.messages, picked).map(i => agent.messages[i]), options, { send });
  }

  if(!formed && (arg === "" || arg === "?")) {
    const line = await runForm("/handoff");

    if(line === null) return;
    if(line !== undefined) return cmdHandoff(line, true, send);
    if(arg === "?") return void (await handoffDialog());
  }
  return handoffHook(agent.messages, arg, { send });
}

/* /handoff-model - show or set the local ollama model that writes the
 * summaries of /handoff, /compact, /brief and the failover handoff.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdHandoffModel(prompt) {
  const { opts, saveSession } = runtime;
  const arg = prompt.slice("/handoff-model".length).trim();
  const now = opts.handoffModel ?? HANDOFF_MODEL;

  if(!arg)
    return void console.log(
      waveNote(
        `handoff model: ${now}${opts.handoffModel ? "" : " (default; /handoff local=on prefers lfm3)"} - it writes the summaries of /handoff, /compact, /brief and the failover handoff; /handoff-model NAME|default changes it, Tab completes the local ollama models`,
      ),
    );

  if(arg === "default") {
    opts.handoffModel = undefined;
    saveSession();
    return void console.log(waveNote(`handoff model: ${HANDOFF_MODEL} (default)`));
  }

  const have = ollamaModels();
  const fault = modelFault(arg, have);
  if(fault) return void console.log(red(`error: ${fault}`));

  opts.handoffModel = arg;
  saveSession();
  return void console.log(waveNote(`handoff model: ${arg}${have ? "" : " (ollama list did not answer, not checked)"}`));
}
