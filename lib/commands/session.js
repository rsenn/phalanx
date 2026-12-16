import { undoJournal } from '../agent/tool-requests.js';
import { runCommand } from '../run-command.js';
import { note, waveNote } from '../look.js';
import { getcwd, getpid } from 'os';
import { listSessions } from '../agent/control-socket.js';
import { funnyName } from '../session/session-name.js';
import { piped, red } from '../ansi.js';
import { getenv, open as fopen, popen } from 'std';
import { sessionKey, loadSessionState, readSession, listSavedSessions } from '../session/session-cache.js';
import { formatMeta } from '../session/usage-stats.js';
import { pickClipboardTool } from '../attach/clipboard.js';
import { renderExport } from '../session/replay.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { HANDOFF_MODEL } from '../failover/handoff.js';

/* /exit - quit.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdExit(prompt, ctx) {
  const { flushState, repl } = ctx;
  flushState();
  return repl.exit(0);
}

/* /undo - restore every file the model changed during the last prompt.
 *
 *   string  prompt  the line the user typed
 */
export async function cmdUndo(prompt) {
  const undone = undoJournal();
  console.log(undone.length ? `(restored: ${undone.join(", ")})` : "(nothing to undo - no file was changed by the last prompt)");
  return;
}

/* /diff - git diff of the project.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdDiff(prompt, ctx) {
  const { opts } = ctx;
  const { output } = await runCommand("git diff --stat && git diff", { cwd: opts.root });
  console.log(output || "(no changes)");
  return;
}

/* /reset - clear conversation history.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdReset(prompt, ctx) {
  const { agent, saveSession } = ctx;
  agent.messages.length = agent.baseMessageCount;
  saveSession();
  console.log(note("conversation reset", "ok"));
  return;
}

/* /clear - wipe conversation history completely, including the initial
 * project scan.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdClear(prompt, ctx) {
  const { agent, saveSession } = ctx;
  // Keep the system prompt (first message if it has role 'system')
  const systemPrompt = agent.messages[0]?.role === "system" ? agent.messages[0] : null;
  agent.messages.length = 0;
  if(systemPrompt) agent.messages.push(systemPrompt);
  agent.baseMessageCount = systemPrompt ? 1 : 0;
  saveSession();
  console.log(note("context cleared", "ok"));
  return;
}

/* /rename - rename the session.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdRename(prompt, ctx) {
  const { control, opts, tui } = ctx;
  /* no argument: a new funny name */
  const name = prompt.slice("/rename".length).trim() || funnyName(listSessions().map(s => s.name));
  if(!/^[\w.:@+-]+$/.test(name)) return void console.log(red("error: a session name is letters, digits and . _ : @ + - only"));
  if(listSessions().some(s => s.name === name && s.pid !== getpid())) return void console.log(red(`error: another session is already called "${name}"`));

  opts.name = name;
  control?.update({ name });
  tui?.drawStatus();
  return void console.log(note(`session name: ${name}${control ? "" : " - takes effect with /remote-control"}`));
}

/* /sessions - browse the saved sessions.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdSessions(prompt, ctx) {
  const { cacheKey, repl, restartHook, saveSession, sessionsCommand } = ctx;
  const args = prompt.slice("/sessions".length).trim().split(/\s+/).filter(Boolean);

  /* the browser: a list and the details of the highlighted session, Enter loads it, i inspects it */
  if(!args.length && !piped) {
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
      live: key => running.get(key) ?? null,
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
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdRestart(prompt, ctx) {
  const { restartHook } = ctx;
  const force = prompt === "/restart force";
  console.log(waveNote(force ? "restarting now with the current session state (no check)" : "restarting with the current session state"));
  console.log(red(await restartHook(force ? { force } : undefined)));
  return;
}

/* /last - everything known about the last request.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdLast(prompt, ctx) {
  const { agent } = ctx;
  const n = +prompt.slice(5).trim() || 0;
  return void console.log(formatMeta(agent.stats.get(n)));
}

/* /export - export the conversation.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdExport(prompt, ctx) {
  const { agent, opts, repl, sessionName } = ctx;
  const transcript = renderExport(agent.messages.slice(agent.baseMessageCount)) || "(empty conversation)";

  const k = await repl.choose("Select export method", ["Copy to clipboard", "Save to file"]);

  if(k === 0) {
    const tool = pickClipboardTool();
    if(!tool) return void console.log(red('(no clipboard tool found: install wl-clipboard (wl-copy), xclip, xsel or pbcopy, or pick "Save to file")'));

    const p = popen(tool === "wl-copy" ? "wl-copy" : tool === "xclip" ? "xclip -selection clipboard" : tool === "xsel" ? "xsel --clipboard --input" : "pbcopy", "w");
    p.puts(transcript);
    p.close();
    console.log(`\x1b[32m✓ Conversation copied to clipboard\u001b[0m (${tool})`);
    return;
  }

  const ts = new Date().toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "");
  const name = sessionName(opts).replaceAll(/[:/]/g, "-");
  const path = `${getcwd()[0]}/${ts}-${name}.txt`;
  const f = fopen(path, "w");
  if(!f) return void console.log(red(`(cannot write ${path})`));

  f.puts(transcript);
  f.close();
  console.log(`\x1b[32m✓ Conversation exported to:\u001b[0m ${path}`);
  return;
}

/* /files - dump this session's file exchange.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdFiles(prompt, ctx) {
  const { agent } = ctx;
  console.log(agent.fileExchange.dump());
  return;
}

/* /compact - summarize the older turns now with a local model and keep the
 * last N.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdCompact(prompt, ctx) {
  const { agent, compactHook } = ctx;
  const keep = prompt.slice("/compact".length).trim();
  await compactHook(agent.messages, { force: true, keepTurns: keep ? +keep : undefined });
  return;
}

/* /handoff - write a handoff summary of the conversation with the local model.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdHandoff(prompt, ctx) {
  const { agent, handoffHook } = ctx;
  await handoffHook(agent.messages, prompt.slice("/handoff".length).trim());
  return;
}

/* /handoff-model - show or set the local ollama model that writes the
 * summaries of /handoff, /compact, /brief and the failover handoff.
 *
 *   string  prompt  the line the user typed
 *   Object  ctx     what `main` shares with it, see makeCtx in repl.js
 */
export async function cmdHandoffModel(prompt, ctx) {
  const { opts, saveSession } = ctx;
  const arg = prompt.slice("/handoff-model".length).trim();
  const now = opts.handoffModel ?? HANDOFF_MODEL;

  if(!arg)
    return void console.log(
      waveNote(
        `handoff model: ${now}${opts.handoffModel ? "" : " (default)"} - it writes the summaries of /handoff, /compact, /brief and the failover handoff; /handoff-model NAME|default changes it, Tab completes the local ollama models`,
      ),
    );

  if(arg === "default") {
    opts.handoffModel = undefined;
    saveSession();
    return void console.log(waveNote(`handoff model: ${HANDOFF_MODEL} (default)`));
  }

  const have = ollamaModels();
  if(have && !have.some(m => m === arg || m === `${arg}:latest`)) return void console.log(red(`error: "${arg}" is not installed in ollama (ollama list): ${have.join(", ") || "none"}`));

  opts.handoffModel = arg;
  saveSession();
  return void console.log(waveNote(`handoff model: ${arg}${have ? "" : " (ollama list did not answer, not checked)"}`));
}
