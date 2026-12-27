import { readClipboardImage, readAttachmentFile } from '../attach/clipboard.js';
import { setRestartHook, restartNow } from '../session/restart.js';
import { enforcePin } from '../commands/model-pin.js';
import { ollamaModels } from '../clients/ollama-client.js';
import { exit, getenv, loadFile, open as fopen, out as stdout } from 'std';
import { getcwd, signal } from 'quickjs:os';
import { Failover } from '../failover/failover.js';
import { buildHandoff, HANDOFF_MODEL, setHandoffHook, handoffNow } from '../failover/handoff.js';
import { ChatREPL } from '../tui/chat-repl.js';
import { maskValue } from '../session/session-env.js';
import { MODE_INFO, nextMode } from '../agent/modes.js';
import { sessionName } from '../session/session-name.js';
import { startLagWatch } from '../lag.js';
import { flushState } from '../session/persist.js';
import { sessionFile, loadSessionState } from '../session/session-cache.js';
import { note, gradientRule } from '../look.js';
import { piped, dim, red } from '../ansi.js';
import { ui } from '../session/ui-state.js';
import { completeArgs } from '../tui/complete-args.js';
import { abortSubAgents } from '../agent/spawn-agent.js';
import { setCompactHook, compactNow } from '../failover/compact-hook.js';
import { reportLine, reportBusy, flushLive, setMode } from '../tui/session-ui.js';
import { openControl } from '../agent/start-control.js';
import { removeSnapshot } from '../session/harness.js';
import { HELP_TEXT } from '../commands/help-text.js';
import { runLine } from '../commands/run-line.js';
import { updateCtxWindow } from '../commands/gateway.js';
import { runtime } from '../session/runtime.js';
import { activeSubClients, bgShells } from '../agent/state.js';
import { wakeOnShellExit } from '../agent/shell-turn.js';
import { peerRunsActive } from '../agent/peer.js';
import { phase, setVerbose } from '../session/state.js';

export async function bootRepl() {
  const { agent, bridgeProc, cacheKey, client, envRestored, gateway, journal, journalN, keep, opts, restarting, restored, saveSession, tui, typeahead } = runtime;
runtime.repl = new ChatREPL(opts.model, reportLine, opts.root, () => (agent.abortRef.current?.() ?? false) || abortSubAgents(), sessionFile(cacheKey, "history"));
runtime.repl.onAttachClipboard = () => keep(readClipboardImage());

/* the suggestion survives a restart: kept in the session directory until the next prompt is sent or Tab takes it */
const suggestFile = sessionFile(cacheKey, "suggestion.txt");
runtime.repl.onPrefillChange = text => {
try {
  const f = fopen(suggestFile, "w");
  f?.puts(text);
  f?.close();
} catch(e) {}
};
const kept = (loadFile(suggestFile) ?? "").trim();
/* no saved suggestion (the yield came before they were saved): the last turn ended in yield_control, take its prompt */
const lastMsg = agent.messages.at(-1);
const yieldCall =
lastMsg?.role === "tool" && lastMsg.name === "yield_control"
  ? agent.messages.findLast(m => m.role === "assistant" && (m.toolCalls ?? m.tool_calls ?? []).some(tc => tc.id === lastMsg.toolCallId))
  : null;
const fromYield = String((yieldCall?.toolCalls ?? yieldCall?.tool_calls ?? []).find(tc => tc.id === lastMsg.toolCallId)?.args?.suggested_next_prompt ?? "").trim();
if(kept || fromYield) runtime.repl.setPrefill(kept || fromYield);
runtime.repl.onAttachPath = path => keep(readAttachmentFile(path), path.split("/").pop());

/* the model of the last /model command of this session, unless --model names one now (an uninstalled ollama model is dropped) */
const lastModel = loadSessionState(cacheKey).model;
if(lastModel && !opts.modelGiven && lastModel !== opts.model && (opts.provider !== "ollama" || (ollamaModels() ?? []).some(m => m === lastModel || `${m}:latest` === lastModel))) {
opts.model = client.model = lastModel;
runtime.repl.setPromptName(lastModel);
runtime.control?.update({ model: lastModel });
await updateCtxWindow();
console.log(note(`model: ${opts.provider}/${lastModel} - the last /model of this session`));
}

if(opts.failoverMask) {
  await enforcePin();
  await updateCtxWindow();
}

/* the /model pattern of the last run of this session */
const lastPattern = loadSessionState(cacheKey).modelPattern;
if(envRestored.length) console.log(note(`environment from the session (not set in this shell): ${envRestored.map(n => `${n}=${maskValue(n, getenv(n))}`).join(", ")}`, "resume"));
if(restored.length)
console.log(
  note(
    `settings of the last run of this session: ${restored.map(k => `${k}=${k === "verbose" ? ui.verbose : opts[k]}`).join(", ")} (the command line wins; /sessions lists the saved ones)`,
    "resume",
  ),
);
if(lastPattern) console.log(dim(`last /model pattern of this session: ${lastPattern} (/model ${lastPattern} cycles it)`));

/* commands that only flip a flag or show something do not wait for the running request: typed while the
 model works they act at once (output goes straight to the transcript, not into a panel, because a panel
 captures stdout and would swallow the streamed reply). Piped input keeps its order. */
if(!piped) {
const GATEWAY_VIEW = /^\/gateway(\s+(usage|providers|keys|forecast|quota|limits|limited|models))?(\s|$)/;
const INSTANT = [
  GATEWAY_VIEW,
  /^\/budget(\s|$)/,
  /^\/usage\s+history(\s|$)/,
  /^\/events(\s|$)/,
  /^\/(verbose|noattach)(\s|$)/,
  /^\/split(\s|$)/,
  /^\/(mouse|stream|diff|log|view|export|context)(\s|$)/,
  /^\/(remote-control|listen)(\s|$)/,
  /^\/run\s/,
  /^\/(model|provider)$/,
  /^\/(fallback|handoff-model)(\s|$)/,
  /^\/route(\s+list)?$/,
  /^\/brief\s+show$/,
  /^\/proxy(\s+(on|off|keyless))?$/,
  /^\/(help|keys|shortcuts|status|usage|about|uptime|tools|mode|last|requests)(\s|$)/,
  /^\/gateway(\s+(usage|providers|keys|forecast|quota|limits|limited|models)\b.*)?$/,
  /^\/standby(\s+(on|off))?$/,
  /^\/bounded(\s+(on|off|auto))?$/,
  /^\/delegate(\s+(on|off|add|remove|pin)\b.*)?$/,
  /^\/agents(\s|$)/,
  /^\/bg(\s+(list|logs|stop|prune)\b.*)?$/,
  /^\/config(\s+(set|unset)\b.*)?$/,
  /^\/skill(\s+loaded)?$/,
  /^\/rename(\s|$)/,
  /^\/queue(\s|$)/,
  /^\/(context|files)(\s|$)/,
  /^\/system$/,
  /^\/cd(\s|$)/,
  /^\/model\s+list\b/,
  /^\/model\s+health\b/,
  /^\/model\s+(skip|unskip)(\s|$)/,
  /^\/(theme|sessions|env)(\s|$)/,
];
runtime.instantSources = INSTANT.map(re => re.source);
runtime.repl.immediate = line => INSTANT.some(re => re.test(line.trim()));
/* a /gateway view typed while the model works goes to the background report, the rest runs as it is */
runtime.repl.onImmediate = line => (GATEWAY_VIEW.test(line.trim()) ? reportLine(line) : reportBusy(line));
runtime.repl.getModel = () => opts.model;
}

if(tui) {
runtime.repl.tui = tui;
runtime.repl.pagerHeader = (cols, label) => gradientRule(cols, label);
runtime.repl.addCleanupHandler(() => tui.close());
/* plain text only: a key command (Enter) before the REPL runs would call its null readline callback, left-over reply bytes are dropped */
if(/^[^\x00-\x1f\x7f]+$/.test(typeahead)) runtime.repl.insert(typeahead);
}

runtime.repl.argCompleter = completeArgs;
runtime.repl.commandNames = [
...new Set(
  [...HELP_TEXT.matchAll(/(?:^|, )(\/[a-z-]+)/gm)].map(m => m[1]),
  "/listen",
  "/quit",
),
].sort(); /* hyphenated names whole; the aliases the help only mentions */

/* a key press outside the TUI has no status line: say it in one line and draw the prompt again */
const keyNote = text => {
if(tui?.active) return tui.drawStatus();
console.log(`\n${dim(text)}`);
runtime.repl.readlinePrintPrompt();
runtime.repl.update();
};

/* a line typed on the TUI reaches the Web UI as a note: web-sent lines are echoed by the web itself */
runtime.repl.onTyped = text => {
const ev = { n: journalN(), note: true, text: `\x1b[38;2;45;212;191m❯\x1b[0m \x1b[1;97m${text}\x1b[0m`, kind: "info" };
runtime.control?.activity("note", ev);
journal?.add(ev);
};

runtime.repl.onCycleMode = () => {
setMode(nextMode(opts.mode));
keyNote(`(mode: ${opts.mode} - ${MODE_INFO[opts.mode]})`);
};

runtime.repl.onToggleVerbose = () => {
setVerbose(!ui.verbose);
keyNote(`(verbose: ${ui.verbose ? "on" : "off"})`);
};

/* everything the REPL prints (console.log goes through it too) is
 copied to the clients of the control socket, once one is open */
const puts = stdout.puts.bind(stdout);
stdout.puts = s => {
runtime.control?.output(s);
return puts(s);
};

/* a background shell that ends wakes the loop: idle runs the turn at once, busy queues it behind the running turn
   (piped runs have no idle prompt: the tool loop waits for the shells instead, lib/agent/tool-loop.js) */
if(!piped) wakeOnShellExit(bgShells, runtime.repl);
/* the session ends: its shells end with it, unless the user chose "move to background and exit" */
runtime.repl.addCleanupHandler(() => bgShells.detached || bgShells.killAll());
runtime.repl.shells = bgShells;
runtime.repl.onStopShell = id => bgShells.stop(id);
runtime.repl.onShellsPane = open => (runtime.shellsPaneOpen = open);

runtime.repl.onIdle = () => {
flushLive();
runtime.control?.activity("idle");
runtime.control?.event({ type: "ready" });
};
runtime.repl.onPrompt = (kind, text) => runtime.control?.event({ type: "waiting", kind, text });
runtime.repl.onPromptEvent = ev => runtime.control?.event(ev); // ask_open / ask_resolved
runtime.repl.onExit = flushState; // every way out (/exit bypass, Ctrl-D) saves the state first
runtime.repl.addCleanupHandler(() => runtime.repl.prompts.cancelAll("exit")); // nothing waits on a session that ends
runtime.repl.addCleanupHandler(() => runtime.control?.close());
runtime.repl.addCleanupHandler(() => restarting || removeSnapshot());

/* auto-compaction and /compact: replaces the older turns of a conversation by a summary
 (lib/failover/handoff.js, written by a local model) and keeps the last few verbatim. Auto only
 fires once the window is known and `compactAt` percent of it is in use, and not again
 until the conversation has grown noticeably, so a conversation that stays large
 (one huge recent turn) is not re-summarized every round. */

setCompactHook(compactNow);

/** writes text to <date>-<session>-<suffix>.txt in the working directory and says where */
runtime.saveText = (text, suffix, what) => {
const ts = new Date().toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "");
const path = `${getcwd()[0]}/${ts}-${sessionName(opts).replaceAll(/[:/]/g, "-")}-${suffix}.txt`;
const f = fopen(path, "w");
if(!f) return void console.log(red(`(cannot write ${path})`));

f.puts(text);
f.close();
console.log(`\x1b[32m✓ ${what} saved to:\u001b[0m ${path}`);
};

setHandoffHook(handoffNow);

setRestartHook(restartNow);

runtime.startControl = openControl;

/* a --listen that cannot be honoured ends the run: whatever should have attached would wait for nothing */
if(opts.listen !== undefined && !runtime.startControl(opts.listen || undefined)) exit(1);

/* over a chat-bridge, a pinned site that hits its limit hands the turn to the
 next available one by itself, with a compacted conversation (lib/failover/failover.js);
 auto is routed by the bridge */
if(gateway?.isBridge) {
const failover = new Failover(client);

runtime.failoverHook = {
  failover,
  handoff: async (msgs, callOpts) => {
    const base = msgs === agent.messages ? agent.baseMessageCount : msgs[0]?.role === "system" ? 1 : 0;
    if(!callOpts.quiet) console.log(note(`handoff: summarizing older turns with ${opts.handoffModel ?? HANDOFF_MODEL} ...`));

    const h = await buildHandoff(msgs, base, { keepTurns: opts.handoffTurns ?? 3, model: opts.handoffModel ?? HANDOFF_MODEL, host: opts.host, port: opts.port });
    if(!h) return;

    const before = msgs.length;
    msgs.splice(0, msgs.length, ...h.messages);
    if(msgs === agent.messages) saveSession();
    if(!callOpts.quiet) console.log(note(`handoff: ${before} -> ${msgs.length} messages, ${h.cut} older ones summarized by ${h.by}, the last turns kept`));
  },
  onSwitch: name => {
    opts.model = name;
    client.model = name;
    runtime.repl.setPromptName(name);
    runtime.control?.update({ model: name });
    updateCtxWindow();
  },
};
}

runtime.repl.addCleanupHandler(() => {
saveSession();
agent.log.close();
client.destroy();
bridgeProc?.stop();
});

runtime.repl.onStop = keys => {
runtime.stopRequested = true;
runtime.stopKeys = keys;
};
runtime.repl.pendingSubAgents = () => activeSubClients.size;
runtime.repl.pendingPeerRuns = peerRunsActive;

/* a kill (SIGTERM, a closed terminal) must not lose the 20 s quota snapshot, the 5 s cooldowns and the ratings */
for(const sig of [15, 1]) signal(sig, () => (flushState(), runtime.repl.exit(128 + sig)));

/* where the loop stalls: /events lag, ~/.cache/phalanx/lag.jsonl (lib/lag.js) */
startLagWatch({ describe: () => `${phase.name}${phase.tool ? ` ${phase.tool}` : ""}`, name: () => opts.name });
}
