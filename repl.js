#!/usr/bin/env qjsm
/**
 * A Claude-Code-style REPL that talks to a local Ollama model (default:
 * qwen2.5-coder, over a kept-alive HTTP connection - lib/clients/ollama-client.js,
 * built on the `httpClient` protocol adapter, lib/lws/protocols.js),
 * Google's Gemini API (lib/clients/gemini-client.js), or any OpenAI-compatible API
 * (lib/clients/openai-client.js, same `httpClient`-based structure as GeminiClient
 * - works with OpenAI, Mistral, Together, Groq, local servers, etc.) -
 * `--provider` selects which. All three clients expose the same
 * `chat()`/`chatStream()` shape, so everything below this point is
 * provider-agnostic.
 *
 * File/glob references typed into a prompt ("fix the bug in src/foo.js",
 * "review *.md") are detected, read, and attached to the outgoing message
 * (lib/project/file-refs.js); files the model sends back using the "File: path"
 * convention below are parsed out of its reply and written into the
 * project tree (lib/project/file-blocks.js), same as Claude Code applying an edit.
 *
 * Run (Ollama must already be running locally with the model pulled; for
 * `--provider gemini`, GEMINI_API_KEY must be exported instead, and for
 * `--provider openai`, OPENAI_API_KEY):
 *   qjsm repl.js [--provider ollama|gemini|openai|bridge] [--model NAME|list] [--host localhost] [--port 11434] [--root .]
 * Or, once installed (see CMakeLists.txt - installs to bin/phalanx,
 * lib/clients/ollama-client.js's cross-tree imports rewritten to the installed
 * `lws/*.js` module path):
 *   phalanx [--model ...] [...]
 *
 * `--failsafe` drops all of the above scaffolding: no system prompt, no
 * project scan, no file-ref attachment, no tool-calling loop, no
 * "File:" auto-write - just the conversation, sent to the model as-is, for
 * when the normal prompt/tooling machinery itself is what's under
 * suspicion (or simply unwanted).
 *
 * Three separate logs, not one - each answers a different question:
 *   - `session.log` in the session's cache dir (lib/session/session-log.js) - the conversation transcript
 *     (prompts/replies/tool calls/files written), always on.
 *   - `DATE-TIME-NAME-PROVIDER.log` in ~/.cache/phalanx/logs/ (lib/logger.js's `RequestLogger`, one
 *     per client) - the raw request/response JSON each provider actually
 *     sent/received, turned on by `-x`/`--debug` here or by setting the
 *     `DEBUG` env var to any non-empty value (not a numeric "level" -
 *     `DEBUG=1` and `DEBUG=anything` behave identically).
 *   - `TRAFFIC=<path>` (an env var, not a flag - read once by
 *     lib/lws/context.js, shared by every client) - native-level socket
 *     RX/TX bytes for the underlying HTTP connection itself (connects,
 *     writes, reads, closes), for when the JSON traffic above looks fine
 *     but something at the socket/HTTP layer is suspect. Setting `DEBUG`
 *     also prints lws's own ERR/WARN/USER lines straight to the terminal,
 *     independent of `TRAFFIC`.
 */

import { exit, getenv, getenviron, loadFile, open as fopen, popen, out as stdout, err as stderr } from 'std';
import { clearTimeout, exec, getcwd, getpid, isatty, kill, realpath, setTimeout, signal, stat, readdir, S_IFDIR, ttyGetWinSize } from 'os';
import { rmSync } from 'fs';
import { OllamaClient, ollamaModels } from './lib/clients/ollama-client.js';
import { GeminiClient } from './lib/clients/gemini-client.js';
import { OpenAIClient, PROVIDERS, resolveProvider } from './lib/clients/openai-client.js';
import { Failover, failoverNote, skipNote } from './lib/failover/failover.js';
import { ProviderFallback, classify, isGone } from './lib/clients/provider-fallback.js';
import { buildHandoff, buildKnowledge, HANDOFF_MODEL } from './lib/failover/handoff.js';
import { buildBrief, briefSize, lastBrief, storeBrief } from './lib/project/project-brief.js';
import { exploreProject } from './lib/project/explore.js';
import { briefFrom } from './lib/project/brief-from.js';
import { Estimator, barLine } from './lib/tui/fluent-progress.js';
import { startBridge, pickModel } from './lib/gateway/bridge-process.js';
import { attachLimits, extractFileRefs, formatFileBlocks, formatFileRefs, SOURCE_EXT, attachFiles } from './lib/project/file-refs.js';
import { saveAllBlocks, applyFileBlocks } from './lib/project/file-blocks.js';
import { ShellUi } from './lib/tui/shell-ui.js';
import { startShellUi } from './lib/tui/shell-ui-server.js';
import { astDetail, harnessAvailable } from './lib/agent/shell-ast.js';
import { directEdit } from './lib/agent/direct-edit.js';
import { elideOldTurns, elideToBudget } from './lib/agent/context-trim.js';
import { AttachStore } from './lib/attach/attachments.js';
import { readClipboardImage, readAttachmentFile } from './lib/attach/clipboard.js';
import { modalityOf, loadModalities, capabilitiesOf } from './lib/gateway/modalities.js';
import { Transcript } from './lib/session/transcript.js';
import { replayChunks, renderExport } from './lib/session/replay.js';
import { agentColor, agentConsole, agentLines, AGENT_INK } from './lib/agent-colors.js';
import { TOOLS, unboundedTools, capLines, executeTool, resetJournal, undoJournal, writeCount } from './lib/agent/tool-requests.js';
import { looksLikeBindingPrompt, bindingContext } from './lib/project/binding-context.js';
import { fileMode, SKIP_DIRS, modelGlobRe, isModelGlob } from './lib/match.js';
import { ChatREPL, PrintError } from './lib/tui/chat-repl.js';
import { queueCommand } from './lib/tui/queue-command.js';
import { ControlSocket, controlDir, listSessions } from './lib/agent/control-socket.js';
import { SessionLog } from './lib/session/session-log.js';
import { SessionStore } from './lib/session/session-store.js';
import { Agent } from './lib/agent/agent.js';
import { runCommand } from './lib/run-command.js';
import { collectIngestFiles, ingestPrompt, foldNotes } from './lib/agent/ingest.js';
import { isInterrupt, cooldownLeft } from './lib/failover/retry-gate.js';
import { readingPrompt, parseReading, buildTriageHandoff } from './lib/triage-handoff.js';
import { extractTextToolCalls } from './lib/clients/text-tool-calls.js';
import { formatUsage } from './lib/session/usage.js';
import { estimateCost } from './lib/clients/pricing.js';
import { ageText } from './lib/tui/session-browser.js';
import { shareSpinner } from './lib/tui/shared-spinner.js';
import { relevantEnv, captureEnv, restoreEnv, readEnvRecord, writeEnvRecord, forgetEnvRecord, envText, maskValue } from './lib/session/session-env.js';
import { UsageStats, emptyReplyNote, quotaData, routeLine, routeName, formatMeta, quotaText, formatTable, fitTable, fmtNum, fmtMs } from './lib/session/usage-stats.js';
import { MODES, DEFAULT_MODE, MODE_INFO, MODE_COLOR, PLAN_NOTE, nextMode, toolAllowed, needsApproval, describeWrite, WRITE_TOOLS } from './lib/agent/modes.js';
import { expandHome, toRelativePath, unquote } from './lib/paths.js';
import { Gateway, FREELLM_URL } from './lib/gateway/freellm.js';
import { pickNext, probeModel, isTransient } from './lib/failover/standby.js';
import { shouldAskAgain, withContinuation } from './lib/failover/continuation.js';
import { diagnose } from './lib/agent/diagnose.js';
import { modelHeadroom, platformShares } from './lib/gateway/headroom.js';
import { editRejection, isCommentOnly, repeatsChange, asksForChange } from './lib/agent/edit-check.js';
import { contextPaneLines } from './lib/tui/context-pane.js';
import { quotaPaneLines } from './lib/tui/quota-pane.js';
import { changedKeys, inspectPayload } from './lib/agent/inspect.js';
import { PROFILE_NOTES, profileFor, toolLimits } from './lib/agent/model-profiles.js';
import { COMPACT_HINT_TOKENS, CONTINUE_ROUNDS, FEW_TURNS, READ_ONLY, RUNTIME_NUDGE, WITHDRAWN_NOTE, callSig, composeBoundedTask, continueStatus, createBoundedInterceptor, createCoverage, createProgress, createReadStreak, createStopGate, isBareContinue, itemMissed, scratchFiles, shouldNudge, shouldRetryItem, stopGateText, stopLine, wantsChange } from './lib/agent/loop-control.js';
import { classifyRound, extendNote, isLoopWaste, isReadLimitRefusal, shouldExtendBudget, wasteLine } from './lib/agent/loop-budget.js';
import { deepBudget } from './lib/gateway/probe-context.js';
import { proxyLatency } from './lib/session/usage-baseline.js';
import { costText, Exploration, isTransientProbe, probeBrief, probeCells } from './lib/gateway/exploration.js';
import { funnyName } from './lib/session/session-name.js';
import { NetActivity } from './lib/tui/net-activity.js';
import { traceChat } from './lib/clients/trace-chat.js';
import { betterReason, stepText } from './lib/failover/takeover.js';
import { loadKeyData, parseKeyScope, modelsOfKeys, modelInfo } from './lib/gateway/key-models.js';
import { externalIp } from './lib/gateway/ip-check.js';
import { emit, showAlways, setSink, setNamer, eventLine, eventsText } from './lib/events.js';
import { startLagWatch, timed } from './lib/lag.js';
import { memoTtl } from './lib/memo.js';
import { contextUsage, renderContextUsage } from './lib/tui/context-usage.js';
import { messageText, messageSelection, summarizeMessages, summarizeToolCalls, isToolMessage, parseContextArgs } from './lib/tui/context-view.js';
import { appendEvent, appendUsage, readUsage, trimLogs, flushPersist, loadQuota } from './lib/session/persist.js';
import { hopLine, hopStyle } from './lib/failover/hop-line.js';
import { backoffSecs, exploreOrder as exploreOrderOf, earliestReset, makeModelName, routeFailure as routeFailureText, servedIds } from './lib/tui/transcript-text.js';
import { Ratings, setRater, setProviderRater, rateOf, ratingCell, sortByRating, modelStrength } from './lib/gateway/rating.js';
import { ipProxyTargets, ipProxyReleases, ipLimitedPlatforms, routedAll, anonProxy, ipCandidates, routedKeys, setKeyProxy, clearCooldowns, keylessExhausted, keylessLimited, exhaustedPlatforms as exhaustedByAddress } from './lib/gateway/ip-fix.js';
import { ipGroups, ipChangePanel, ipChangeParts } from './lib/tui/ip-pane.js';
import { netPaneLines, netCards, annotateRates, kindOf } from './lib/tui/net-pane.js';
import { SETTINGS, configDir, settingsPath, globalSettings, setSetting, unsetSetting, loadEnvFile, userSystemPrompt } from './lib/config.js';
import { sessionKey, sessionFile, sessionDir, loadSessionState, saveSessionState, setLogName, readSession, addRoot, adoptLegacySession, listSavedSessions, pruneSessions, pickSettings, applySettings } from './lib/session/session-cache.js';
import { scratchDir, ensureScratchDir, isInScratch } from './lib/session/scratchpad.js';
import { findPeers, askPeer, peerAnswer } from './lib/agent/peer.js';
import { listSkills, findSkill, skillMessage, skillMarker, skillDirs, skillNotes, SKILL_NOTES_HEAD } from './lib/agent/skills.js';
import { aboutRows as aboutRowsOf } from './lib/session/about-rows.js';
import { DelegateLocks } from './lib/agent/delegate-locks.js';
import { checkNote } from './lib/agent/delegate-check.js';
import { BackgroundAgents } from './lib/agent/background-agents.js';
import { Delegates, KINDS, DELEGATE_NOTES, discoverGateway, memoryLines, plainModel } from './lib/agent/delegates.js';
import { gatewayReport, reportText } from './lib/gateway/gateway-report.js';
import { releaseRecovered } from './lib/gateway/skips.js';
import { routingHealth } from './lib/gateway/routing-health.js';
import { repairTurn } from './lib/failover/turn-repair.js';
import { spentModels, spentPlatforms, TRAIL_SKIP_MS } from './lib/failover/fallback-trail.js';
import { skipSummary } from './lib/failover/skip-summary.js';
import { routeBreaker } from './lib/failover/breaker.js';
import { noteIpChange, saveCooldowns, loadCooldowns, loadAvailability, tightestLimit, kindsText, limitsText, limitedText, backText, untilText, recordLocalFailure, groupId, requestsLeftOf } from './lib/gateway/availability.js';
import { modelStatusTable } from './lib/gateway/model-status.js';
import { recordLatency } from './lib/gateway/latency.js';
import { Tui, listWidth } from './lib/tui/tui.js';
import { siblingsOf } from './lib/gateway/siblings.js';
import { loadRouteQueue } from './lib/gateway/route-queue.js';
import { namedFiles, namedSlices } from './lib/agent/attach-files.js';
import { paceWindows, recentRate, spanShort } from './lib/gateway/pace.js';
import { formatGatewayCanIKeepGoing, formatModelWhenDoesItComeBack, formatUsageWhichKeyRegainsQuota } from './lib/gateway/command-views.js';
import { exitAfterNewnym, exitIp, measure, newExit, proxied, proxySettings, setProxyEnabled, torHost } from './lib/gateway/proxy-probe.js';
import { createBackoff } from './lib/gateway/backoff.js';
import { PORT_NAMES, netState, ownSockets, pollDelay, processInfo } from './lib/project/resources.js';
import { MarkdownStream } from './lib/tui/markdown.js';
import { replyTrimmer, callHider } from './lib/reply-trim.js';
import { isHarnessError } from './lib/agent/harness-error.js';
import { done as doneQuip, slotQuip } from './lib/tui/quips.js';
import { setDisplayRoot, relPaths, paintMarks } from './lib/rel-path.js';
import { colorArgs, colorContent, colorResult, colorJson, colorMeta, colorReasoning, lastLines, fg, HEADER, HINT, THEME } from './lib/tui/rawcolor.js';
import { setNoteSink, quotaMark, dualMeter, quotaPanel, file, highlight, note, card, controlNote, remoteText, replyMark, remoteMark, waveNote, banner, gradientRule, helpPanel, numberedDiff, toolLine, toolCallLine, toolResult, meter, pctCell, modeBadge, panel, reportPanel, shortPath } from './lib/look.js';
import { stripAnsi } from 'terminal';
import { enableCapabilities, queryCapabilities } from 'terminal/capabilities';
import { keyValue, statusBar } from 'terminal/widgets';
import { piped, dim, red, green, wrapHanging, bgSgr, fgSgr } from './lib/ansi.js';
import { keySectionTitles, keysText } from './lib/tui/keys-help.js';
import { themeListLine } from './lib/tui/theme-editor.js';
import { ENTRIES as THEME_ENTRIES, TOOL_COLORS, getColor, loadTheme, panelTheme, saveTheme, ACCENT, ARROWS, STOPS, CYAN, ERROR, FILE, FUCHSIA, GREY, NUMBERS, OK, onThemeChange, SHELL_STRING, SHELL_VAR, SIZES, SLATE, SPENT, TIMES, TOKENS, WARN, WHITE } from './lib/palette.js';
import { wrapTask } from './lib/tui/rewrap.js';
import { localOllamaModels } from './lib/session/local-ollama-models.js';
import { isExhaustedError, isUpstreamFailure } from './lib/failover/gateway-errors.js';

/* rmSync throws on a missing file, os.remove did not */
const removeFile = path => rmSync(path, { force: true });

/* Bounds the tool-calling loop (see TOOLS/lib/tool-requests.js and
   runToolLoop() below) - a tool-call round costs a real network round trip
   to the model, so this caps both latency and (if the model gets stuck
   re-requesting) runaway cost, not just literal infinite loops. */
const DEFAULT_MAX_ROUNDS = 40;

/* Stale rounds in a row (no write, under 20% new result lines) after which the
   tools are withdrawn and the model answers from what it has, 0 = never. */
const DEFAULT_MAX_STALE = 4;

/* Maximum nudges sent when the model answers in prose instead of making
   changes - after this many nudges the harness stops and returns the
   response, even if no file was written. */
const MAX_NUDGES = 2;

const THINK_VALUES = ["detect", "on", "off", "true", "false", "auto", "low", "medium", "high"];

const USAGE = [
  "Usage: qjsm repl.js [OPTIONS]",
  "",
  "A Claude-Code-style REPL for a local Ollama model, Gemini, any OpenAI-compatible API or the chat-bridge.",
  "",
  "@Provider and model",
  [
    "--provider NAME",
    "freellm (default), ollama, gemini, openai, a curated OpenAI-compatible alias (cerebras, groq, mistral, together, openrouter), openai:NAME or bridge. An alias or openai:NAME reads NAME_API_KEY and NAME_API_URL (the URL defaults for curated ones) and needs --model. freellm is a freellmapi gateway (FREELLMAPI_URL, else http://localhost:3001/v1, key FREELLMAPI_KEY, else OPENAI_API_KEY), model auto. ollama without --model takes the first model `ollama list` shows. bridge starts examples/chat-bridge itself on a free port and uses it (models = the chat sites).",
  ],
  ["--model NAME", "model to talk to; with bridge one is picked in turn unless given."],
  ["--model list", "list the available chat models and exit (gemini, openai-compatible /models incl. chat-bridge; ollama via `ollama list`)."],
  ["--sessions", "list the saved sessions (key, age, messages, model, project, title) and exit."],
  ["--prune-sessions DAYS", "delete the saved sessions not used for DAYS days (default 30) and exit; one that is running is kept."],
  ["--host HOST", "API host (default localhost)."],
  ["--port PORT", "API port (default 11434)."],
  ["--root DIR", "project directory the model works in (default .)."],
  "",
  "@Conversation",
  ["--no-takeover", "the async exploration never offers a better model to take over the running task (it only logs it)."],
  [
    "--no-auto-proxy",
    "do not send the keys of keyless providers, and of providers with several keys while they are limited per IP address, through the socks proxy by itself (other keys go direct) (also /proxy auto off); it also keeps the exit address as it is when every keyless provider is exhausted (otherwise changed by itself, at most every 10 minutes).",
  ],
  ["--no-stream", "wait for the whole reply instead of printing it as it arrives (streaming is the default; also /stream off)."],
  ["--temperature T", "sampling temperature (default 0.2)."],
  ["--num-ctx N", "context window requested from Ollama (default 16384; Ollama itself defaults to 4096)."],
  [
    "--think [MODE]",
    'ollama: let the model think before answering. MODE is detect (default: on if `ollama show` lists the "thinking" capability, else off), on (default when the flag has no MODE), off, auto (send nothing, the model decides) or low|medium|high (gpt-oss). `on` errors on models without that capability; thinking is much slower on a model running partly on the CPU.',
  ],
  ["--max-rounds N", "tool-calling rounds per prompt (default 40)."],
  ["--shell-ui PORT", "serve the 3-pane view of shell_execute_harness (reasoning, AST with blocked nodes, execution) on http://127.0.0.1:PORT; display only, the y/n dialog stays in the terminal."],
  ["--max-stale N", "rounds in a row that bring nothing new (no write, under 20% new result lines) after which the tools are withdrawn and the model answers from what it has (default 4, 0 = off)."],
  [
    "--token-budget N",
    "prompt+completion tokens one run may spend, checked before every model round (default 1000000 for a direct hosted provider: cerebras, gemini, openai:NAME; 0 = no limit, and the default for ollama and the freellm gateway). /budget shows and changes it.",
  ],
  ["--no-system", "start without the built-in system prompt (tools and project scan stay); set one later with /system. For controllers that bring their own."],
  ["--no-tui", "plain scrolling output instead of the full-terminal interface (input box and status line at the bottom). The TUI is used only when stdin and stdout are a terminal."],
  ["--failsafe", "no system prompt, project scan, file attachment, tool loop or File: auto-write: just the bare conversation."],
  [
    "--bounded", "enable the bounded task guard (<=120 line read_file cap, cmd->command, bare /tmp guard)"],
  [
    "--mode MODE",
    `what the model may do without asking: ${MODES.join(", ")} (default ${DEFAULT_MODE}). plan: read-only, answers with a plan. auto: nothing asks. manual: every file change and command asks. edits: file changes run, commands ask. Shift-Tab (or Alt-Tab) cycles them.`,
  ],
  ["--yes, -y", "same as --mode auto: run_command and file changes without asking (unattended agents)."],
  ["--fallback-model NAME", "model to switch to when the current one fails (also /fallback)."],
  ["--resume FILE", "continue the session saved in FILE by /restart or the restart_harness tool (the file is deleted after loading)."],
  ["--verbose", "start with the verbose view on (Ctrl-O toggles it): full tool results, every request and response with the gateway headers."],
  "",
  "@Chat sites (--provider bridge)",
  [
    "--no-tools",
    "offer the model no tools: files named in the prompt are attached as text and the model answers with whole `File: path` blocks, which are written to disk. For chat sites that ignore tool calls (chatgpt, duck, deepai).",
  ],
  ["--scan", "also send the project scan at session start (off by default, the chat sites take limited messages)."],
  ["--allow-paid", "also use pay-as-you-go sites (openrouter); refused and skipped by default, they can cost money."],
  ["--cdp-host HOST", "browser to drive (default 127.0.0.1)."],
  ["--cdp-port PORT", "browser debugging port (default 9222)."],
  "",
  "@Failover (when a chat model hits its limit)",
  ["--no-failover", "stay on the chosen model instead of switching to another."],
  ["--local-model NAME", "local Ollama model as the last-resort failover when the endpoint refuses (bad key), is out of quota or down. Without it a failure never falls back to a local model."],
  ["--self-edit", "let the model change phalanx's own files (when it runs from the source tree) without asking, even in auto mode; without it every such edit asks and is never remembered."],
  [
    "--worker",
    "run as a worker for other phalanx instances: listens (--listen), never delegates itself; a session on the same --root may hand it tasks (spawn_agent kind ..., /delegate), so jobs can run on another --provider",
  ],
  ["--no-delegate", "do not tell the model it may hand documentation, build wiring, summaries and repetitive jobs to weaker sub-agent models (/delegate)"],
  ["--standby", "with a freellmapi gateway: keep the model the gateway would use next probed and warm, as a switch-over target and sub-agent model (/standby)"],
  [
    "--compact-at PCT",
    "compact the conversation (older turns summarized by a local model, as for a failover) when it uses this percent of the context window (default 80, 0 = never). /compact does it at once.",
  ],
  ["--first-token-timeout SECS", "a streamed request that shows no first token or reasoning within SECS seconds is cancelled and fails over like an error (default 90, 0 = off)."],
  ["--no-handoff", "replay the whole conversation to the next model instead of compacting it."],
  ["--handoff-turns N", "turns kept verbatim when compacting (default 3); older ones are summarized."],
  ["--handoff-model NAME", "local ollama model that writes the summary (default qwen3:4b-instruct)."],
  "",
  "@Control and debugging",
  ["--listen [PATH]", "open a control socket so another process (phalanx-ctl, Claude Code) can type into this session and read its output."],
  ["--name NAME", "session name for --listen (default: the model name, made unique); phalanx-ctl -s NAME picks it among several."],
  ["-x, --debug", "log raw request/response JSON to ~/.cache/phalanx/logs/DATE-TIME-NAME-PROVIDER.log (same as setting DEBUG=1)."],
  ["-h, --help", "show this help and exit."],
  "",
  "@Web console (phalanxd, a separate program)",
  [
    "phalanxd",
    'the web page for the --listen sessions of one user: a runit service that runs web/server.js on qjsm (127.0.0.1:8099 by default; `sv status phalanxd`, `sv restart phalanxd`); installed with the harness, see README "Web console".',
  ],
  "",
  "@Environment",
  ["DEBUG=1", "same as --debug; also prints lws ERR/WARN/USER lines to the terminal."],
  ["TRAFFIC=PATH", "log native socket-level RX/TX traffic to that file."],
  ["GEMINI_API_KEY", "API key for --provider gemini."],
  ["OPENAI_API_KEY", "API key for --provider openai (and freellm, unless FREELLMAPI_KEY is set)."],
  ["OPENAI_API_URL", "base URL for --provider openai."],
  ["NAME_API_KEY, NAME_API_URL", "key and base URL for --provider NAME (cerebras, groq, mistral, together, openrouter) or openai:NAME; the URL has a default for the listed ones."],
  ["FREELLMAPI_KEY, FREELLMAPI_URL", "unified key and base URL of a freellmapi gateway, for --provider freellm."],
  [
    "FREELLMAPI_DASHBOARD_TOKEN",
    "dashboard session token of the gateway; with it /gateway quota and the status line show per-model quotas (requests and tokens per minute/day, monthly budget). FREELLMAPI_EMAIL + FREELLMAPI_PASSWORD log in instead.",
  ],
  "",
  "@Examples",
  ["qjsm repl.js", "chat with the default local Ollama model."],
  ["qjsm repl.js --provider gemini --no-stream", "Gemini, the whole reply printed at once."],
  ["qjsm repl.js --provider freellm --model auto:smart", "free models behind a local freellmapi; /usage and /gateway show where each request went."],
  ["qjsm repl.js --provider bridge --no-tools", "free chat sites through chat-bridge."],
];

function parseArgs(argv) {
  loadEnvFile(); /* ~/.config/phalanx/env, before anything reads FREELLMAPI_* */
  const base = {
    ...{
      requestReserve: 3,
      waitOnLimit: true,
      maxWaitMs: 24 * 3600e3,
      mode: DEFAULT_MODE,
      provider: "freellm",
      model: undefined,
      host: "localhost",
      port: 11434,
      root: ".",
      stream: true,
      debug: false,
      failsafe: false,
      numCtx: 16384,
      temperature: 0.2,
      maxRounds: DEFAULT_MAX_ROUNDS,
      maxStale: DEFAULT_MAX_STALE,
      yes: false,
      listen: undefined,
      noSystem: false,
      name: undefined,
      think: "detect",
      resume: undefined,
      fallbackModel: undefined,
      compactAt: 80,
      sessionId: undefined,
    },
    ...globalSettings(),
  };
  /* the options the command line sets (not the defaults or settings.json): saved session settings never override them */
  const given = new Set();
  const opts = new Proxy(base, { set: (t, k, v) => (given.add(k), (t[k] = v), true) });
  let givenArgs;

  for(let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if(arg === "--provider") opts.provider = argv[++i];
    else if(arg === "--model")
      opts.model = argv[++i]?.trim(); // trim() also drops a pasted no-break space
    else if(arg === "--host") opts.host = argv[++i];
    else if(arg === "--port") opts.port = +argv[++i];
    else if(arg === "--root") opts.root = argv[++i];
    else if(arg === "--no-failover") opts.noFailover = true;
    else if(arg === "--local-model") opts.localModel = argv[++i];
    else if(arg === "--no-delegate") opts.noDelegate = true;
    else if(arg === "--worker") opts.worker = true;
    else if(arg === "--no-tools") opts.noTools = true;
    else if(arg === "--no-tui") opts.noTui = true;
    else if(arg === "--scan") opts.scan = true;
    else if(arg === "--allow-paid") opts.allowPaid = true;
    else if(arg === "--first-token-timeout") opts.firstTokenSecs = +argv[++i];
    else if(arg === "--no-handoff") opts.noHandoff = true;
    else if(arg === "--self-edit") opts.selfEdit = true;
    else if(arg === "--compact-at") opts.compactAt = +argv[++i];
    else if(arg === "--standby") opts.standby = true;
    else if(arg === "--handoff-turns") opts.handoffTurns = +argv[++i];
    else if(arg === "--handoff-model") opts.handoffModel = argv[++i];
    else if(arg === "--cdp-host") opts.cdpHost = argv[++i];
    else if(arg === "--cdp-port") opts.cdpPort = +argv[++i];
    else if(arg === "--stream") opts.stream = true;
    else if(arg === "--no-stream") opts.stream = false;
    else if(arg === "--no-takeover") opts.noTakeover = true;
    else if(arg === "--no-auto-proxy") opts.noAutoProxy = true;
    else if(arg === "-x" || arg === "--debug") opts.debug = true;
    else if(arg === "--failsafe") opts.failsafe = true;
    else if(arg === "--bounded") opts.bounded = true;
    else if(arg === "--no-system") opts.noSystem = true;
    else if(arg === "--name") opts.name = argv[++i]?.trim();
    else if(arg === "--think") {
      const v = argv[i + 1];
      if(v !== undefined && THINK_VALUES.includes(v)) i++;
      opts.think = v !== undefined && THINK_VALUES.includes(v) ? (v === "on" || v === "true" ? true : v === "off" || v === "false" ? false : v) : true;
    } else if(arg === "--num-ctx") opts.numCtx = +argv[++i];
    else if(arg === "--temperature") opts.temperature = +argv[++i];
    else if(arg === "--max-rounds") {
      opts.maxRounds = +argv[++i];
      opts.maxRoundsExplicit = true; /* honored as given, no auto-extension (loop-budget.js) */
    }
    else if(arg === "--request-reserve") opts.requestReserve = +argv[++i];
    else if(arg === "--no-wait-on-limit") opts.waitOnLimit = false;
    else if(arg === "--no-sibling-fallback") opts.siblingFallback = false;
    else if(arg === "--max-stale") opts.maxStale = +argv[++i];
    else if(arg === "--shell-ui") opts.shellUi = +argv[++i];
    else if(arg === "--token-budget") opts.tokenBudget = +argv[++i];
    else if(arg === "--yes" || arg === "-y") opts.mode = "auto";
    else if(arg === "--mode") opts.mode = argv[++i];
    else if(arg === "--verbose") ((ui.verbose = true), (opts.verbose = true));
    else if(arg === "--listen") opts.listen = argv[i + 1] && !argv[i + 1].startsWith("-") ? argv[++i] : "";
    else if(arg === "--resume") opts.resume = argv[++i];
    else if(arg === "--fallback-model") opts.fallbackModel = argv[++i];
    else if(arg === "--sessions") opts.listSessions = true;
    else if(arg === "--prune-sessions") opts.pruneSessions = +argv[++i] || 30;
    else if(arg === "--help" || arg === "-h") {
      console.log(formatUsage(USAGE));
      exit(0);
    }
  }

  givenArgs = new Set(given);

  /* openai, a curated alias (cerebras) or openai:NAME: an OpenAI-compatible
     endpoint reading NAME_API_KEY / NAME_API_URL (see lib/clients/openai-client.js) */
  const alias = ["ollama", "gemini", "freellm", "bridge"].includes(opts.provider) ? null : resolveProvider(opts.provider);
  if(alias) {
    opts.provider = "openai";
    if(alias.name !== "openai") {
      opts.label = alias.name;
      opts.apiKeyEnv = alias.apiKeyEnv;
      opts.apiUrlEnv = alias.apiUrlEnv;
      opts.defaultBaseUrl = alias.defaultBaseUrl;
    }
  } else if(!["ollama", "gemini", "freellm", "bridge"].includes(opts.provider)) {
    console.log(
      red(
        `error: --provider must be "ollama", "gemini", "openai", "openai:NAME", ${Object.keys(PROVIDERS)
          .filter(n => n !== "openai")
          .map(n => `"${n}"`)
          .join(", ")}, "freellm" or "bridge", got "${opts.provider}"`,
      ),
    );
    exit(1);
  }

  if(!MODES.includes(opts.mode)) {
    console.log(red(`error: --mode must be one of ${MODES.join(", ")}, got "${opts.mode}"`));
    exit(1);
  }

  if(opts.worker) {
    opts.noDelegate = true;
    opts.listen ??= "";
    opts.name ??= `worker-${opts.provider}`;
  }

  opts.modelGiven = opts.model !== undefined;
  if(opts.resume) opts.resume = expandHome(opts.resume);

  /* freellm: an OpenAI-compatible endpoint, found out to be a gateway in main() */
  if(opts.provider === "freellm") {
    opts.provider = "openai";
    opts.label = "freellm";
    opts.baseUrl = getenv("FREELLMAPI_URL") ?? FREELLM_URL; // OPENAI_API_URL may name another service
    if(getenv("FREELLMAPI_KEY")) opts.apiKeyEnv = "FREELLMAPI_KEY";
    opts.model ??= "auto";
  }

  /* bridge: undefined = picked from the bridge's models, see main() */
  if(opts.provider === "openai" && opts.label && opts.label !== "freellm" && !opts.model) {
    console.log(red(`error: --provider ${opts.label} has no default model: pass --model NAME (or --model list)`));
    exit(1);
  }

  /* a hosted provider reached directly has no gateway pool behind it: its quota is the user's own, so a run is bounded by default */
  opts.direct = opts.provider === "gemini" || (opts.provider === "openai" && opts.label !== "freellm");
  opts.tokenBudget ??= opts.direct ? DIRECT_TOKEN_BUDGET : 0;

  opts.model ??= opts.provider === "gemini" ? "gemini-flash-latest" : opts.provider === "openai" ? "gpt-4o-mini" : opts.provider === "bridge" ? undefined : (ollamaModels() ?? [])[0];

  if(opts.provider === "ollama" && !opts.model) {
    console.log(red("error: no model: `ollama list` shows none, pull one (ollama pull MODEL) or pass --model NAME"));
    exit(1);
  }

  base.given = givenArgs;
  return base;
}

const NOTOOLS_PROMPT = `You are a coding assistant that changes the code in the user's project.
You have no tools and cannot run anything. The files the user names are
attached to their message; work only from those.

To change or create a file, answer with the COMPLETE new content of that
file in this exact form, and nothing else inside the block:

File: path/to/file.js
\`\`\`js
...whole file...
\`\`\`

Rules: one File: block per changed file, the path exactly as the user
wrote it. Keep everything you were not asked to change exactly as it was
(same indentation, comments, order). Do not add explanations before the
block; one short sentence after it is fine. If you cannot do the task from
the attached files, say what is missing.`;

/* a chat site takes one message at a time and some cap it (duck.ai: 16000
   characters): the long default prompt and the project scan would eat that,
   so --provider bridge starts with this short one and no scan (--scan
   brings the scan back) */
const BRIDGE_PROMPT = `You are a coding assistant working in the user's project directory. Act with
the tools you are given instead of describing changes: read_file a file
before you change it, change it with edit_file (exact old text) or
insert_above, keep the existing style, change only what was asked, and end
with one short sentence saying what you did.`;

const BUILTIN_SYSTEM_PROMPT = `You are a coding assistant that maintains and refactors the code in the
current project directory, like Claude Code. You act through tools: you do
not just describe changes, you make them.

Path Conventions:
~ refers to your home directory (e.g., ~/config.json).
./ refers to the project root (current working directory). The project root is currently: [INSERT_ROOT_HERE].
Absolute paths (e.g., /home/user/project/src/foo.js) are allowed but will be shown to you as relative paths (e.g., ./src/foo.js) if they fall within the project root.
When calling tools (read_file, edit_file, etc.), prefer ./ relative paths. You may use ~ for homedir files.
Never use .. to escape the project root.

*Implementation note:* Since \`opts.root\` can change via \`/cd\`, the root is injected dynamically when the prompt is built, but the above rules are always in effect.

Tools: list_directory, read_file (optionally start/end lines, or ranges), grep (context=N lines around a match),
insert_above (add lines above an existing line), edit_file (replace exact
existing text), write_file (new files),
for_each (same task over a list of items), run_command (shell; the user
approves it), ask_user, yield_control.

MULTI-STEP TASKS: If a user asks for something that requires batches, sub-agents, or multiple steps, you MUST call the yield_control tool after completing each logical step. Do not chain into the next step automatically. Let the user review the result first.

If a file is too large for read_file, you must use run_command (like head or grep) instead of delegating to a sub-agent. Do not assume the sub-agent can read files that you cannot.

How to work:
- Look before you change anything: read_file the file you will edit and
  any file whose contents you need to know. Never guess what code does -
  read it. Attached files in the user's message are already read.
- Change files with insert_above (adding lines, e.g. a comment above a
  function) or edit_file (replacing text), in small steps, one change per
  call, with anchor/old_string copied exactly from what you just read.
  The result of an edit already shows the changed lines: do not read the
  file again to check it.
- Several independent calls may go in one message (read two files, grep
  and read_file, several edits); they run in order. Do that instead of
  one call per round.

- A job that repeats over many things is ALWAYS a for_each call, never
  something you do yourself one by one: you only list the items and
  write the task once, for_each does the work. Example - "document every
  function in lib/foo.h from lib/foo/<name>.c": read lib/foo.h (if not
  attached), then call for_each(items=["foo_a", "foo_b", ...], task="In
  lib/foo.h add a 1-2 line comment above the declaration of {item}, based
  on what its source lib/foo/{item}.c does").
- Make only the change that was asked for. Keep the existing code and
  its style as it is: same indentation, same comment style as the
  neighbouring code, no reformatting, no renaming.
- If an edit_file call returns an error, read the file again and retry
  with corrected text.
- Failure recovery: never repeat a failed tool call unchanged. Read the
  error and change the call. "not found": one list_directory (or grep -l)
  of the parent directory gives the real path - do not guess a second
  path. "too large" or a cut output: read_file with start/end, or
  run_command with head, tail, sed -n, grep -n - never the whole file
  again. A command that timed out or failed the same way twice: change
  the approach (smaller scope, or tell the user to run slow gates like
  ./smoke.sh directly) - \`timeout N\` inside run_command cannot raise the
  20s harness kill limit. If the
  same tool fails 3 times in a row, stop and tell the user what blocked you.
- \`run_command\` uses plain POSIX \`sh\` (no \`\${var//a/b}\` bash substitutions -
  use \`sed\`, \`tr\`, or \`awk\`); test batch scripts against a single file
  rather than a whole directory.
- When finished, check with run_command (\`git diff\`, build, tests) if
  that is possible, then reply with a short summary of what you changed.
  Do not paste the whole file into your reply.
- Ask the user (ask_user) only if something genuinely cannot be found out
  by looking.

Attached file contents in the user's messages look like:

File: path/to/file.ext
\`\`\`language
...current contents...
\`\`\`
(imports/includes: ../lib/foo.js - read_file any of these you actually need)

The project's top-level layout and README are given below, gathered when
the session started.`;

/* ~/.config/phalanx/system.md replaces the built-in prompt */
const SYSTEM_PROMPT = userSystemPrompt() ?? BUILTIN_SYSTEM_PROMPT;

/* Only appended for QuickJS projects (see main()) - it is noise, and costs
   context a small model needs, anywhere else. */
const QJS_NOTES = `

This project runs on QuickJS (qjs/qjsm), not Node.js - don't assume Node's
globals, module system ("require", "node_modules"), or built-ins ("path",
"crypto", "buffer", "process.nextTick") are available. Before writing code
that touches the filesystem, environment, process, or child processes,
check (read_file/run_command - e.g. grep for "from 'process'"/"from 'fs'"/
"from 'util'"/"from 'child_process'") whether the file/project you're
editing already imports one of qjs-modules' own built-ins (process/fs/
util/child_process) - if so, match that existing convention; otherwise
default to QuickJS's own std/os modules, since those are always present
with no extra dependency (quickjs.md, one read_file away, is the
reference). This only constrains code meant to run inside qjs/qjsm itself
- write ordinary browser-side JS when that's what's actually being asked
for.

Writing a new native (C) QuickJS binding is a common request here - when
one of examples/fib.c, examples/point.c, and the quickjs-binding-api.md
cheat sheet are attached below, they're the reference for it, already
picked for you; otherwise read_file an existing one for the real shape of
the boilerplate (a sibling "qjs-*" project's own .c file, or
list_directory one of them if you don't know which - qjs-ffi and
qjs-modules are the most representative), and read_file quickjs.h for any
exact JS_* signature the cheat sheet doesn't cover, rather than recalling
it from memory. Before writing any C, sketch the JS-facing API in one or
two lines as plain text (argument/return types, sync vs. async, e.g.
\`deflate(data: ArrayBuffer|Uint8Array): ArrayBuffer\`) - catches a bad
shape before code exists for it, and gives the human a checkpoint to
redirect at. Verify the binding compiles/links and a quick JS-side smoke
test actually works via run_command - compile it standalone, not through
this project's own build (that pulls in libwebsockets and a multi-minute
link for something that needs none of it):
\`gcc -shared -fPIC -I<quickjs-source-dir> -o binding.so binding.c
-DJS_SHARED_LIBRARY [-lwhatever]\`, then \`qjsm -e '<smoke test importing
./binding.so>'\` - before presenting it as done, don't just describe code that should work.`;

/** @returns {{ text: string, attached: string[] }} */
const NUDGE = `You have not changed anything yet. Do not print file contents or code in your reply - make the change with a tool call now: for_each if the job repeats over many things, otherwise insert_above or edit_file (read_file first if you need to see the code).`;

/* Least privilege for a batch item: a task that is only about adding comments
   gets insert_above but not edit_file/write_file. Measured with qwen3.5:4b:
   given edit_file it "inserts" by replacing a multi-line span and silently
   drops or duplicates the declarations in it (path_parentlen/path_dirlen
   vanished from a header); insert_above cannot destroy anything. */
function omitToolsFor(task) {
  return isCommentOnly(task) ? ["edit_file", "write_file", "run_command", "yield_control"] : ["yield_control"];
}

/** Absolute, normalised directory for `/cd arg`: ~ is the home directory, a relative arg is taken from the current root (not the process cwd), . and .. are folded. */
function resolveDir(root, arg) {
  arg = expandHome(unquote(arg));

  const cwd = getcwd()[0];
  const base = root.startsWith("/") ? root : root === "." ? cwd : `${cwd}/${root}`;
  const parts = [];

  for(const part of (arg.startsWith("/") ? arg : `${base}/${arg}`).split("/")) {
    if(part === "" || part === ".") continue;
    if(part === "..") parts.pop();
    else parts.push(part);
  }

  return "/" + parts.join("/");
}

/** True if the project's top-level build files mention QuickJS. */
function isQuickJsProject(root) {
  for(const f of ["CMakeLists.txt", "README.md", "package.json"]) {
    const text = loadFile(root === "." ? f : `${root}/${f}`);
    if(text && /quickjs|qjsm?\b/i.test(text)) return true;
  }
  return false;
}

/* Unicode "quadrant" block glyphs (U+2596/2598/259D/2597 - each literally
   named QUADRANT LOWER-LEFT/UPPER-LEFT/UPPER-RIGHT/LOWER-RIGHT in the
   Unicode block-elements table), cycled to animate a spinner while
   waiting for the model - stopped the moment there's something to show
   for it (the first streamed token, or the whole non-streamed reply). */
const SPINNER_FRAMES = ["▘", "▝", "▗", "▖"];
const SPINNER_MS = 120;

/** "1m 5s"/"42s" - only shown once a call has been running long enough
    (see startSpinner() below) that knowing it's still alive, not stuck,
    actually matters. */
function formatElapsed(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

/* How long a call runs before the spinner starts showing elapsed time -
   the TCP connection can legitimately sit open and idle for minutes
   (Ollama cold-loading a model, a long generation) with nothing else to
   show for it; below this, "Thinking..." alone is enough and a timer
   would just be noise for the common fast-reply case. Same idea as
   Claude Code's own "still working" indicator. */
const SPINNER_ELAPSED_THRESHOLD_MS = 60_000;

/** Starts an animated "<glyph> Thinking...(1m 5s)" line - the elapsed-time
    suffix only appears past SPINNER_ELAPSED_THRESHOLD_MS - and returns a
    function that stops it and clears the line. */
function plainSpinner(label) {
  const t0 = Date.now();
  const nextQuip = slotQuip();
  let timer;
  let lastLen = 0;
  let lastText = "";

  const tick = () => {
    const elapsed = Date.now() - t0;
    const suffix = elapsed >= SPINNER_ELAPSED_THRESHOLD_MS ? ` (${formatElapsed(elapsed)})` : "";
    const text = `${SPINNER_FRAMES[Math.floor(elapsed / SPINNER_MS) % SPINNER_FRAMES.length]} ${label ?? nextQuip(phase.name, elapsed)}...${suffix}`;

    /* \r and clear-to-end-of-line: the frame is overwritten in place, only when it differs */
    if(text !== lastText) {
      stdout.puts(`\r${text}\x1b[K`);
      stdout.flush();
      lastText = text;
    }
    lastLen = text.length;
    timer = setTimeout(tick, SPINNER_MS);
  };

  tick();

  /* Idempotent - safe to call more than once (chatRound() below always
     calls this in a `finally`, on top of whichever call site already
     stopped it on success) - a second call is a harmless no-op instead
     of re-clearing an already-cleared timer or re-printing the blank
     line. Without this, a failed chat()/chatStream() call (the timer was
     never explicitly stopped on that path) left the tick() loop running
     forever - confirmed directly: it kept overwriting the terminal with
     "\r<glyph> Thinking..." every SPINNER_MS, right through the next
     prompt and whatever the user typed into it, garbling both. */
  return () => {
    if(timer == null) return;

    clearTimeout(timer);
    timer = null;
    stdout.puts(`\r${" ".repeat(lastLen)}\r`);
    stdout.flush();
  };
}

/* requests that run at the same time (sub-agents, /each) share one spinner: their own timers took turns writing the one
   status line and flickered (lib/tui/shared-spinner.js) */
const spinners = shareSpinner(label => (tui?.active ? tuiSpinner(label) : plainSpinner(label)));
function startSpinner(label) {
  return spinners(label);
}

/* the TUI shows the spinner in the rule above the input, elapsed time always */
/* what the session does right now: the rule above the input says it, the status pane shows it */
const phase = { name: "idle", since: Date.now(), meta: null, tool: null };

function setPhase(name, extra = {}) {
  Object.assign(phase, { name, since: Date.now(), tool: null }, extra);
  paneSoon();
}

/* the status pane is redrawn at most every PANE_MS: a fast model changes the phase several times a second */
const PANE_MS = 250;
const PANE_WAIT_MS = 1000; /* waiting for the first token nothing but the clock moves */
let paneAt = 0;
let paneTimer = null;
function paneSoon() {
  if(!tui || paneTimer) return;

  const wait = paneAt + (phase.name === "waiting" ? PANE_WAIT_MS : PANE_MS) - Date.now();
  const run = () => {
    paneTimer = null;
    paneAt = Date.now();
    tui?.drawPane();
  };

  if(wait <= 0) run();
  else paneTimer = setTimeout(run, wait);
}

/** 900 -> '900B', 12345 -> '12.1KB' */
const fmtBytes = n => (n == null ? "-" : n < 1024 ? `${n}B` : n < 1048576 ? `${(n / 1024).toFixed(1)}KB` : `${(n / 1048576).toFixed(1)}MB`);

/** "sub-agent: MODEL @ endpoint" while a sub-agent runs (spawnAgent), else '': every phase text carries it */
let subAgentInfo = "";

/** the phase in words, null when idle */
function phaseText() {
  const t = phaseTextBase();
  return subAgentInfo ? (t ? `${t} · ${subAgentInfo}` : subAgentInfo) : t;
}

function phaseTextBase() {
  const m = phase.meta ?? {};
  const secs = Math.max(0.001, (Date.now() - phase.since) / 1000);

  switch (phase.name) {
    case "sending":
      return `sending the request, ${fmtBytes(m.bytesOut)}`;
    case "waiting":
      return `waiting for the model${proxyInfo.settings?.active ? ", upstream through the proxy" : ""}`;
    case "headers":
      return `waiting for the first token (headers in, ${m.status ?? "-"}${m.routedVia ? ` from ${m.routedVia}` : ""})`;
    case "receiving":
      return `receiving the reply${m.routedVia ? ` from ${m.routedVia}` : ""}`;
    case "reasoning":
      return `model reasoning, ${fmtBytes(m.bytesIn)} in`;
    case "streaming":
      return `streaming the reply, ${m.chunks} chunks ${(m.chunks / secs).toFixed(1)}/s, ${fmtBytes(m.bytesIn)} in`;
    case "tool-call":
      return `receiving a tool call, ${fmtBytes(m.bytesIn)} in`;
    case "tool":
      return `running ${phase.tool}`;
    case "sub-agent":
      return phase.tool;
    case "you":
      return "waiting for you";
  }

  return null;
}

/* the rule says a quip for the phase (see lib/tui/quips.js), then what really happens */
function tuiSpinner(label) {
  const t0 = Date.now();
  const nextQuip = slotQuip();
  let timer;
  let facts = "";
  let factsAt = -Infinity;
  let lastText = "";

  const tick = () => {
    const now = Date.now();
    const elapsed = now - t0;

    /* the facts (rates, byte counts) are rebuilt twice a second, not on every frame */
    if(now - factsAt >= 500) {
      facts = phaseText() ?? label;
      factsAt = now;
    }

    /* waiting for the user: no animation, no quip; the time is how long the question has been open */
    const text =
      phase.name === "you"
        ? `✎ waiting for you · ${formatElapsed(now - phase.since)}`
        : `${SPINNER_FRAMES[Math.floor(elapsed / SPINNER_MS) % SPINNER_FRAMES.length]} ${nextQuip(phase.name, elapsed)}…${facts ? ` · ${facts}` : ""} ${formatElapsed(elapsed)}`;

    if(text !== lastText) {
      lastText = text;
      tui.setActivity(text);
    }
    timer = setTimeout(tick, SPINNER_MS);
  };

  tick();
  tui.drawStatus();

  return () => {
    if(timer == null) return;

    clearTimeout(timer);
    timer = null;
    tui.setActivity("");
    tui.drawStatus();
  };
}

/**
 * One chat() or chatStream() call, printed the same way either way -
 * shows a spinner (startSpinner() above) until the first sign of a reply
 * (the first token, or the whole reply for non-streaming), then a
 * quip-and-time line ("Made it so in 3.2s", lib/tui/quips.js) once it's completely done. `abortRef.current` is
 * set to the active client's abort() for the duration of the call (and
 * cleared after) - see main()'s ChatREPL construction below, whose Ctrl-C
 * handler calls it to cancel the in-flight request instead of quitting.
 * The reply line (`<provider>> ...`) is only printed when there's actual
 * text content - a tool-only turn (see runToolLoop() below) has none, and
 * printing an empty "<provider>> " line for it would just be noise.
 * `chatOptions` (`{ tools, toolChoice }` - see doc/ARCHITECTURE.md section 8) is passed straight
 * through to client.chat()/chatStream().
 * @returns {Promise<{content: string, toolCalls?: object[]}>}
 */
/* set by main() when the endpoint is a chat-bridge: { failover, handoff, onSwitch }; used for a pinned site only */
let failoverHook = null;

/* set by main(): { client(), skip(error) }. A gateway that ran out of models ("All models exhausted") makes the
   round run /model skip itself and ask again, up to AUTO_SKIPS times a round; skipError is the error that command
   works from (the stats may not hold it yet) */
let autoSkipHook = null;
let siblingHook = null; /* set by main(): { client(), pick(model, tried), switchTo(id) } */
let skipError = null;
let skipRetryMs = null; /* how long the gateway says it stays dry, from skipError's Retry-After / retryAtMs */
const AUTO_SKIPS = 8;

/* Esc three times (lib/tui/chat-repl.js): the whole turn stops. Every loop of the turn looks at this and ends; it is
   cleared when a turn starts and when it ends (doc/ARCHITECTURE.md, "Interrupting") */
let stopRequested = false;
/* round kinds of the tool loop that ran last (loop-budget.js): the turn's waste is judged from them */
let turnRounds = [];
let stopKeys = "Esc ×3 or Ctrl-C ×2"; /* what ended the loop, for the closing line */

/** throws the interrupt that ends a stopped turn (the turn says "stopped", not an error) */
function checkStop() {
  if(stopRequested) throw Object.assign(new Error("interrupted"), { stopped: true });
}

/* which try of its round the request now being made is (chatRound), written into the usage row by the main client's onMeta */
let usageAttempt = 0;

/* the control socket (--listen, /remote-control), set by startControl(); module level because chatRound() and runToolLoop() publish activity on it */
let control = null;
/* { ip, at } of the last automatic exit change, shown in the status bar */
let lastExit = null;
let instantSources = []; /* the sources of the INSTANT patterns (commands that run at once while the model works), told to the web console */

/* lib/tui/tui.js layout, set by main() on a terminal unless --no-tui */
let tui = null;

/* view switches: verbose (Ctrl-O) shows reasoning, full tool results and
   every request/response */
const ui = { verbose: false };

/* background events (lib/events.js) in the verbose view: one line each, kept in the transcript tagged verbose-only, so Ctrl+O shows the past ones too */
setNamer(id => (id && !/\s/.test(id) ? strengthColor(tierOf(id)) : null));
setSink(ev => {
  appendEvent(ev); /* quota, failover and proxy events outlive the session (events.jsonl) */
  const always = showAlways(ev);
  if(tui?.active) tui.write(`${eventLine(ev)}\n`, always ? 0 : 1);
  else if(always || ui.verbose) console.log(eventLine(ev));
  /* the web console shows them too, except the chatter of the exploration and the lag log */
  if(control && !["explore", "lag", "rating"].includes(ev.kind)) control.event({ type: "bg", kind: ev.kind, level: ev.level, text: ev.text, at: ev.at, always });
});

/* set by main(): asks the user to allow a file change (manual mode) */
let approveWrite = null;

/* set by main(): asks before a change to the harness's own files, never remembered */
let approveSelf = null;
/* asked when shish's AST filter intercepts a script (shell_execute_harness) */
let confirmAst = null;
/* the 3-pane web view (--shell-ui), the current run in it, and the round's reasoning for its left pane */
let shellUi = null;
let shellRun = 0;
let shellLeft = "";

/* context window of the model that answers (tokens), set by main(); undefined when unknown */
let ctxWindowNow;

/* set by main(): pre-fills the input line when the turn ends (yield_control) */
let prefillHook = null;

/* set by main(): compacts a conversation when it nears the window (or at once with force) */
let compactHook = null;
let handoffHook = null;

/** drops the turn that began with `turnMsg` (an aborted or failed one); a no-op when compaction already folded it away */
function rollbackTurn(messages, turnMsg) {
  const i = messages.indexOf(turnMsg);
  if(i >= 0) messages.length = i;
}

/** tokens a conversation will cost the next request: characters / 3.5 plus the tool schemas */
const estimateTokens = msgs => Math.round(totalChars(msgs) / 3.5) + 1500;

/* the gateway's upstream proxy: settings (dashboard), last measure(), whether one runs */
const proxyInfo = { settings: null, probe: null, measuring: false, exits: [] };

/** the /proxy report: settings, the last measurement, time to first byte per platform */
export function proxyText(stats) {
  const p = proxyInfo.settings;
  if(!p) return "(proxy settings need a dashboard session: /gateway login)";

  const out = [
    `proxy:     ${p.url || "(none)"} ${p.active ? "active" : p.enabled ? "enabled, not active" : "off"}${p.mode && p.mode !== "forward" ? ` (${p.mode})` : ""}`,
    `bypassed:  ${p.bypass.length ? p.bypass.join(", ") : "(no platform, all go through it)"}`,
  ];

  if(p.keyProxies.size) out.push(`own proxy: ${[...p.keyProxies].map(([k, u]) => `${k} ${u}`).join(", ")}`);
  if(proxyInfo.exits.length) out.push(`exit:      ${proxyInfo.exits.join(" -> ")}`);

  const m = proxyInfo.probe;
  if(m) {
    const row = (name, t) => [name, ...(t ? [fmtMs(t.connect), fmtMs(t.tls), fmtMs(t.ttfb), fmtMs(t.total)] : ["failed", "", "", ""])];
    out.push(
      "",
      `measured ${new Date(m.at).toTimeString().slice(0, 8)} against ${m.url}:`,
      formatTable([["", "connect", "tls", "first byte", "total"], row("direct", m.direct), row("proxy", m.proxy)]),
    );
    if(m.overhead != null) out.push(`overhead:  ${signedMs(m.overhead)} to the first byte of each request (proxy connect is the hop to the proxy, the circuit shows in tls)`);
  } else out.push("", proxyInfo.measuring ? "(measuring...)" : "(not measured yet: /proxy probe)");

  /* what the requests of this session saw, per platform */
  const groups = new Map();
  for(const r of stats.records) if(r.platform && r.ttfbMs != null) (groups.get(r.platform) ?? groups.set(r.platform, []).get(r.platform)).push(r);
  if(groups.size) {
    out.push("", "this session, time to the response headers:");
    out.push(
      formatTable([
        ["platform", "proxied", "requests", "median", "max"],
        ...[...groups].map(([k, rs]) => [k, proxied(p, k) ? "yes" : "no", rs.length, fmtMs(median(rs.map(r => r.ttfbMs))), fmtMs(Math.max(...rs.map(r => r.ttfbMs)))]),
      ]),
    );
  }

  /* what the proxy added, from the usage of the last 7 days: the same platform proxied and direct */
  try {
    const cost = proxyLatency(readUsage({ origin: gatewayRef?.enabled ? gatewayRef.origin : undefined, sinceMs: Date.now() - 7 * 86400e3 }));
    if(cost.length)
      out.push(
        "",
        "what the proxy adds per platform (usage of the last 7 days, median time to the response headers):",
        formatTable([["platform", "direct", "proxied", "added", "requests"], ...cost.map(c => [c.platform, fmtMs(c.direct), fmtMs(c.proxied), signedMs(c.added), `${c.nDirect} / ${c.nProxied}`])]),
      );
  } catch(e) {}

  return out.join("\n");
}

const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** 520 -> '+520ms', -90 -> '-90ms' */
const signedMs = ms => (ms < 0 ? "-" : "+") + fmtMs(Math.abs(ms));

/* every file change of the session, newest last, for the diff pane */
const changes = [];

/* the right-hand pane (/split): mode diff, git, status or net, and what it shows */
const split = { mode: null, git: "", sockets: [], timer: null };

/**
 * the log of a long local-model job (/brief): one pane titled `title`, a line per step (a file condensed, an explore
 * round) streamed into it, without the "brief: " prefix. The running step's line ends in a bar that fills by an
 * estimate (lib/tui/fluent-progress.js) and freezes into a plain line when the step ends. Outside the TUI the
 * lines are printed. `onStep` and `add` go to briefFrom, buildBrief, exploreProject; `close()` freezes the last line.
 */
function stepLog(title) {
  const est = new Estimator({ rate: 400 });
  const lines = []; /* finished lines */
  let running = null; /* the text of the running step */
  let pane = null;
  let timer = null;
  const strip = t => String(t).replace(/^brief:\s*/, "");

  const body = () => [...lines.map(l => dim(l)), ...(running !== null ? [barLine(running, est, Math.max(20, tui.width - 8), ARROWS)] : [])].join("\n");

  const paint = () => {
    if(!tui?.active) return;
    if(pane) pane.update(title, body());
    else pane = livePanel(title, body(), { tail: true });
  };

  const freeze = () => {
    clearTimeout(timer);
    timer = null;
    if(running === null) return;
    est.end();
    lines.push(running);
    running = null;
  };

  return {
    /** a plain line */
    add(text) {
      lines.push(strip(text));
      if(tui?.active) paint();
      else console.log(dim(text));
    },

    onStep(ev) {
      freeze();
      if(ev.type === "end") return void paint();

      running = strip(ev.text);
      est.begin(ev.weight);
      if(!tui?.active) return void console.log(dim(ev.text));

      paint();
      timer = setTimeout(function tick() {
        paint();
        timer = setTimeout(tick, 250);
      }, 250);
    },

    close() {
      freeze();
      paint();
      if(pane) flushLive();
    },
  };
}

/* the HTTP requests in flight or just done, for the network pane (/split net) */
const net = new NetActivity();

/* running work projection: context of the routed model x prompts finished x a 20% overhead, shown against
   the route's tightest day window; the prompt count resets when the routed model changes */
const projFactor = 1.2;
let projTurns = 0; /* prompts finished while the routed model stayed */
let projRoute = null; /* the routed model the count belongs to */

/**
 * the traffic of a local-model call the REPL does not drive itself (/brief) as verbose panels: in the TUI always
 * written, tagged verbose-only, so Ctrl+O shows them later; outside it printed while verbose is on
 */
function localTrace(label) {
  return ev => {
    const n = ev.messages?.length;

    if(ev.dir === "out") {
      const title = `→ ${ev.model} (${label}) · ${n} messages, ${fmtNum(totalChars(ev.messages))} chars`;
      if(tui?.active) showPanel(title, messagesText(ev.messages), { type: "request", kind: 1 });
      else if(ui.verbose) console.log(dim(`${title}\n${stripAnsi(messagesText(ev.messages))}`));
      return;
    }

    const title = `← ${ev.model} (${label}) · ${fmtMs(ev.ms)}${ev.error ? " · failed" : ""}`;
    const text = ev.error ? `\x1b[31m${ev.error}\x1b[0m` : colorContent(ev.content || "(empty)");
    if(tui?.active) showPanel(title, text, { type: ev.error ? "error" : "request", kind: 1 });
    else if(ui.verbose) console.log(dim(`${title}\n${stripAnsi(text)}`));
  };
}

/** a client reports to the network pane: OpenAI clients by their phases, the others by wrapping their calls */
let usageSession = null; /* the session key of the usage rows, set by main() */
let usageProvider = ""; /* the provider name of the rows of a direct (no gateway) run, set by main() */

/* a request goes into usage.jsonl whichever way it went: through the gateway (its origin), or straight to a provider
   (cerebras, gemini, a local ollama: the endpoint of the client as origin, the provider name as platform), so /usage history
   and the spend of a session on a direct provider can be read back */
function logUsage(client, session, meta, label) {
  if(!session) return;
  if(gatewayRef?.enabled) return void appendUsage(gatewayRef.origin, session, meta, label);

  const origin = client.baseUrl ?? (client.host ? `ollama://${client.host}:${client.port}` : usageProvider);
  appendUsage(origin, session, meta.platform ? meta : { ...meta, platform: usageProvider }, label);
}

function watchNet(client, label) {
  /* the other clients (explore, standby, sub-agent) log their requests too, with the label; the main client's onMeta does it itself */
  if(label !== "main" && label !== "local fallback" && "onMeta" in client) {
    const prev = client.onMeta;
    client.onMeta = meta => {
      prev?.(meta);
      logUsage(client, usageSession, meta, label);
    };
  }
  if("onPhase" in client) {
    const prev = client.onPhase;
    const lend = new Map(); /* meta -> stop of the spinner this request started */
    const own = !["main", "sub-agent"].includes(label); /* the main client and sub-agents show their own phase and spinner */
    client.onPhase = (name, meta) => {
      prev?.(name, meta);
      net.phase(label, name, meta);

      /* local-model work outside a turn (/brief, exploration, standby): the same spinner and quips as a turn */
      if(own && tui?.active) {
        if(name === "idle") {
          lend.get(meta)?.();
          lend.delete(meta);
          if(phase.meta === meta) setPhase("idle");
        } else {
          if(!lend.has(meta)) lend.set(meta, startSpinner());
          if(phase.name === "idle" || phase.meta === meta) setPhase(name, { meta });
        }
      }
      if(split.mode === "net") tui?.drawPane();
    };
  } else net.wrap(client, label);
  return client;
}

/**
 * how a connection of the network pane leaves: a socket to the SOCKS proxy itself is socks; a request the gateway serves
 * through a platform goes the way the gateway's proxy settings send that platform (a key's own proxy, else the global
 * one unless bypassed); a connection to the gateway without a request says what its platforms do in general; anything
 * else (a local model, the browser) is direct. null when the proxy settings are not known (no dashboard session).
 */
function netRoute(sock, rec) {
  const st = proxyInfo.settings;
  const socksPort = /:(\d+)\/?$/.exec(st?.url ?? "")?.[1] ?? "9050";
  const peerPort = /:(\d+)$/.exec(sock?.peer ?? "")?.[1];
  if(peerPort && /^socks/.test(st?.url ?? "socks") && peerPort === socksPort) return "socks";

  const platform = rec?.meta?.platform ?? rec?.meta?.routedVia?.split("/")[0];
  if(st && platform) {
    const p = proxied(st, platform);
    if(p != null) return p ? "socks" : "direct";
  }

  const url = rec?.meta?.url ?? "";
  const gatewayPort = /:(\d+)/.exec(gatewayRef?.origin ?? "")?.[1];
  if(!(peerPort && peerPort === gatewayPort) && !(url && gatewayPort && url.includes(`:${gatewayPort}`))) return "direct";
  if(!st) return null;
  return st.active || st.keyProxies.size ? (st.active && !st.bypass.length && !st.keyProxies.size ? "socks" : "mixed") : "direct";
}

/** lines of the pane, width cells wide (Tui clips them) */
/* the pane is drawn from several places in a burst (poll, phase change, resize): one build serves them for 300 ms */
const paneLinesMemo = memoTtl(
  (...args) => timed("paneLines", () => paneLinesNow(...args)),
  (width, height) => [split.mode, width, height, phase.name, phase.tool, changes.length, split.git, split.sockets, paneAgent, subAgentInfo],
  300,
  2,
);
const paneLines = (...args) => paneLinesMemo(...args);
function paneLinesNow(width, height) {
  const head = t => `\x1b[1;38;2;45;212;191m${t}\x1b[0m`;

  if(split.mode === "diff") {
    if(!changes.length) return [head("changes"), "", "\x1b[2m(no file changed yet in this session)\x1b[0m"];
    return [
      head(`changes (${changes.length}), newest first`),
      ...changes
        .slice()
        .reverse()
        .flatMap(c => ["", `\x1b[1m${c.title}\x1b[0m \x1b[2m${new Date(c.at).toTimeString().slice(0, 8)}\x1b[0m`, ...c.diff.split("\n")]),
    ];
  }

  if(split.mode === "git") return [head("git diff"), ...(split.git ? split.git.split("\n") : ["", "\x1b[2m(no changes)\x1b[0m"])];

  if(split.mode === "context" && paneAgent) {
    const u = inspectPayload({
      messages: paneAgent.messages,
      baseMessageCount: paneAgent.baseMessageCount,
      tools: TOOLS.filter(x => toolAllowed(paneOpts?.mode ?? opts.mode, x.name)),
      window: ctxWindowNow ?? 0,
      compactAt: paneOpts?.compactAt ?? opts.compactAt,
      last: paneAgent.stats?.last(),
    });
    return contextPaneLines(width, u.context);
  }

  if(split.mode === "quota") return [...routingLines(width), ...quotaPaneLines(width, gatewayRef?.enabled ? gatewayRef.quotaData() : null, routeMeta()?.routedVia ?? null)];

  if(split.mode === "net") return netPaneLines(width, split.sockets, net.records, Date.now(), netRoute);

  return statusPane(width);
}

/* the status pane uses the highlight roles of the theme (TIMES, SIZES, TOKENS, NUMBERS, FILE), as the transcript does */
const tint = (hex, text) => `${fgSgr(hex)}${text}\x1b[0m`;
const time = text => tint(TIMES, text);
const size = text => tint(SIZES, text);
const num = text => tint(NUMBERS, text);
const toks = text => tint(TOKENS, text);
const head = (glyph, title) => `\x1b[1m${glyph} ${title}\x1b[0m`;

/* context window and session totals for the status pane: the meter, the messages, the requests so far */
function contextLines(width, kv) {
  const stats = paneAgent?.stats;
  if(!stats) return [];

  const last = stats.last();
  const t = stats.totals();
  const msgs = paneAgent.messages ?? [];
  const win = ctxWindowNow ?? paneAgent.ctxWindow;
  const used = last?.usage ? (last.usage.prompt ?? 0) + (last.usage.completion ?? 0) : Math.round(totalChars(msgs) / 4);
  const out = [head("▤", "context")];

  out.push(
    win
      ? kv("window", `${meter(used / win, Math.max(10, Math.min(28, width - 34)))} ${num(`${Math.round((100 * used) / win)}%`)} ${toks(fmtNum(used))}\x1b[2m/${fmtNum(win)}\x1b[0m`)
      : kv("window", `${last?.usage ? "" : "~"}${toks(fmtNum(used))} tok \x1b[2m(window ?)\x1b[0m`),
  );
  out.push(kv("messages", `${num(msgs.length)} \x1b[2m(~${fmtNum(estimateTokens(msgs))} tok next request)\x1b[0m`));
  if(win && paneOpts?.compactAt) out.push(kv("compact", `at ${num(`${paneOpts.compactAt}%`)} \x1b[2m(${fmtNum(Math.round((win * paneOpts.compactAt) / 100))} tok)\x1b[0m`));

  out.push("", head("◈", "session"));
  out.push(kv("name", `\x1b[1m${paneOpts?.name ?? usageSession ?? "-"}\x1b[0m`));
  out.push(kv("pid", num(getpid())));
  out.push(kv("up", time(fmtMs(Date.now() - SESSION_T0))));
  out.push(kv("requests", `${num(t.requests)}${t.failed ? ` ${tint(ERROR, `(${t.failed} failed)`)}` : ""}${t.fallbacks ? ` \x1b[2m${t.fallbacks} fallbacks\x1b[0m` : ""}`));
  out.push(kv("tokens", `${toks(`↑ ${fmtNum(t.prompt)}`)}  ${toks(`↓ ${fmtNum(t.completion)}`)}${t.cached ? ` \x1b[2m${fmtNum(t.cached)} cached\x1b[0m` : ""}`));
  return out;
}

/** an agent's id on its own colour, as a chip: agent-3 in dark ink on the agent's pastel */
const agentChip = id => `${bgSgr(agentColor(/\d+/.exec(id)?.[0]))}${fgSgr(AGENT_INK)} ${id} \x1b[0m`;

/* sub-agents for the status pane: the one running in the foreground, then the background ones (newest 5) */
function subAgentLines(kv, width = 40) {
  const rows = bgAgents.list();
  if(!subAgentInfo && !rows.length) return [];

  const out = ["", head("☍", "sub-agents")];
  /* the colour of the sub-agent cards of the net pane (theme key net.sub), not the green of "running" below */
  if(subAgentInfo) out.push(`${fgSgr(getColor("PANEL.net.sub"))}● ${subAgentInfo}\x1b[0m`);

  for(const r of rows.slice(-5).reverse()) {
    const state = r.state === "running" ? `${fgSgr(OK)}● running\x1b[0m` : r.ok ? `${fgSgr(OK)}✓ done\x1b[0m` : `${fgSgr(ERROR)}✗ failed\x1b[0m`;
    out.push(
      `${agentChip(r.id)} \x1b[2m${r.kind}\x1b[0m ${state} \x1b[38;2;251;191;36m${fmtMs(r.ms)}\x1b[0m`,
      ...paintMarks(wrapTask(relPaths(r.task, true), width - 2, 2), `\x1b[22;${fgSgr(FILE).slice(2, -1)}m`, "\x1b[39;2m").map(l => `  \x1b[2m${l}\x1b[0m`),
    );
  }

  if(rows.length > 5) out.push(`\x1b[2m(${rows.length - 5} older: /agents)\x1b[0m`);
  return out;
}

/* where the next request goes and who comes after (lib/gateway/route-queue.js), refreshed in the background */
let routeQueue = null;

/** the route the status views use: the last request's, else the one the gateway is expected to use for the pinned model */
const routeMeta = () => statsRef?.last() ?? (routeQueue?.route ? { platform: routeQueue.route.platform, routedVia: routeQueue.route.routedVia, model: routeQueue.model } : null);

/**
 * the day's request window of the routed model: { used, limit, route }, null when the route has no request limit (then
 * the guard and the attach-first rule below stay off)
 */
function requestWindow() {
  const last = routeMeta();
  const q = gatewayRef?.enabled && last ? gatewayRef.modelQuota(last) : null;
  return q?.rpd?.limit > 0 ? { used: q.rpd.used, limit: q.rpd.limit, route: last.routedVia ?? last.model } : null;
}

let chooseRef = null; /* main()'s repl.choose, for the request guard in the tool loop */

/** the routing block of the status and quota panes: where the next request goes, and the queue behind it */
function routingLines(width) {
  const rq = routeQueue;
  if(!rq) return [];

  const grey = s => `\x1b[2m${s}\x1b[0m`;
  const kv = (k, v) => `\x1b[38;2;156;163;175m${k.padEnd(10)}\x1b[0m ${v}`;
  const out = [head("🧭", "routing")];

  out.push(kv("model", `\x1b[1m${rq.model}\x1b[0m${rq.route ? ` → ${rq.route.routedVia}${statsRef?.last() ? "" : grey(" (expected)")}` : grey(" (the gateway picks per request)")}`));
  rq.queue.forEach((x, i) =>
    out.push(
      kv(
        i === 0 ? "queue" : "",
        `${grey(`${i + 1}`)} ${(x.name ?? x.id).slice(0, Math.max(10, width - 24))} ${x.q ? quotaMark(x.q) : ""}${x.state === "limited" ? " \x1b[33m⏸ limited\x1b[0m" : ""}`.trimEnd(),
      ),
    ),
  );
  if(!rq.queue.length) out.push(kv("queue", grey("(nothing known yet)")));
  out.push("");

  return out;
}

/* the direct trials of keyless providers (main()'s map), for the status pane */
let directTrials = null;

/**
 * the background mechanisms as blocks of the status pane: exploration (progress, who is asked, what is live), the
 * quota of the routed model, standby, skipped models, and the proxy (exit address, direct trials)
 */
function workLines(width, kv) {
  const out = [];
  const grey = s => `\x1b[2m${s}\x1b[0m`;
  const bar = f => meter(Math.max(0, Math.min(1, f)), 10);

  if(exploration) {
    const live = exploration.liveSummary();
    if(exploration.pending.size) {
      const f = exploration.total ? exploration.done / exploration.total : 0;
      const ids = [...exploration.pending].slice(0, 3);
      out.push(head("🔎", "exploration"), kv("◌ probing", `${bar(f)} ${exploration.done}/${exploration.total} ${grey(`${Math.round(100 * f)}%`)}`));
      for(const id of ids) out.push(`  \x1b[36m◌\x1b[0m ${id.slice(0, Math.max(10, width - 6))}`);
      if(exploration.pending.size > ids.length) out.push(grey(`  … ${exploration.pending.size - ids.length} more`));
      if(live.verified) out.push(kv("✔ live", `${tint(OK, String(live.usable))}${grey(` of ${live.verified} verified`)}`));
      out.push("");
    } else if(live.verified)
      out.push(
        head("🔎", "exploration"),
        kv("✔ live", `${tint(OK, String(live.usable))}${grey(` of ${live.verified} verified`)}${live.at ? grey(`, looked ${fmtMs(Date.now() - live.at)} ago`) : ""}`),
        "",
      );
  }

  const q = gatewayRef?.enabled ? gatewayRef.modelQuota(routeMeta()) : null;
  const wins = q ? paceWindows(q, recentRate(statsRef?.records ?? [])) : [];
  if(wins.length) {
    out.push(head("◔", "quota of the route"));
    wins.forEach((w, i) => out.push(kv(`${w.tag}${i === 0 ? " ▲" : ""}`, `${bar(w.f)} ${Math.round(100 * w.f)}%${w.hit ? grey(` ⏱${spanShort(w.ttxMs)}`) : ""}`)));
    out.push("");
  }

  const bits = [];
  if(standby.on)
    bits.push(
      kv(
        "⏻ standby",
        standby.state === "ready" ? `${standby.id} ${tint(OK, "✓")} ${grey(fmtMs(standby.ms))}` : standby.state === "probing" ? "\x1b[36mprobing…\x1b[0m" : `\x1b[33m${standby.state}\x1b[0m`,
      ),
    );
  if(skippedModels.size) bits.push(kv("⏸ skipped", `${skippedModels.size} model${skippedModels.size > 1 ? "s" : ""} ${grey("/model unskip")}`));
  if(lastExit) bits.push(kv("🧅 exit", `${lastExit.ip} ${grey(`${fmtMs(Date.now() - lastExit.at)} ago`)}`));
  /* running work projection: context of the routed model x prompts finished x 1.2 overhead, against
     the route's tightest day window; the count resets when the routed model changes */
  {
    const rm = routeMeta();
    if(rm?.model && rm.model === projRoute) {
      const ctx = modelInfo(rm.model, gatewayRef).ctx;
      if(ctx && projTurns > 0) {
        const projected = Math.round(ctx * projTurns * projFactor);
        const win = requestWindow();
        bits.push(kv("📊 proj", `~${fmtNum(projected)} tok ${win ? `(${Math.min(999, Math.round((projected / win.limit) * 100))}% rpd)` : grey("no day limit")}`));
      }
    }
  }
  if(directTrials?.size) bits.push(kv("↪ direct", `${[...directTrials.keys()].join(", ")} ${grey("without the proxy")}`));
  if(bits.length) out.push(head("🛰", "mechanisms"), ...bits, "");

  return out;
}

/**
 * the next likely candidate in the status pane's key pool: the candidate with the lowest month used
 * (the most headroom, so the one most likely to be picked next) and its month pct, { model, pct };
 * null when no candidate has a month cap. rest maps modelKey -> { used, month }
 */
function tightestLimitModel(rest) {
  if(!rest) return null;

  let best = null;
  for(const [model, cap] of Object.entries(rest)) {
    if(cap.month == null || cap.month <= 0) continue; /* no month cap: no pct, not a candidate */
    const pct = Math.round(((cap.used ?? 0) / cap.month) * 100);
    if(best == null || pct < best.pct) best = { model, pct };
  }
  return best;
}
/** the status pane: what happens now, the current request, the sockets and their traffic */
function statusPane(width) {
  const m = phase.meta;
  const p = processInfo();
  const color = { idle: "2", you: "33", tool: "35" }[phase.name] ?? "32";
  const kv = (k, v) => `\x1b[38;2;156;163;175m${k.padEnd(10)}\x1b[0m ${v}`;
  const sgr = phase.name === "sub-agent" ? `\x1b[1m${fgSgr(getColor("PANEL.net.sub"))}` : `\x1b[1;${color}m`;
  const glyph = phase.name === "idle" ? "◌" : phase.name === "you" ? "✎" : phase.name === "tool" ? "⚒" : "◉";
  const out = [`${sgr}${glyph} ${phaseText() ?? "idle"}\x1b[0m`, kv("⏱ for", time(fmtMs(Date.now() - phase.since))), ""];

  if(m) {
    out.push(kv("⇄ request", `\x1b[1m${m.requested ?? "?"}\x1b[0m${m.routedVia ? ` ${tint(ARROWS, "→")} ${m.routedVia}` : ""}`));
    out.push(kv("⇅ traffic", `${size(`↑ ${fmtBytes(m.bytesOut)}`)}  ${size(`↓ ${fmtBytes(m.bytesIn)}`)}  \x1b[2m${m.chunks ?? 0} chunks\x1b[0m`));
    if(m.ttfbMs != null) out.push(kv("⚡ headers", `after ${time(fmtMs(m.ttfbMs))}${m.firstTokenMs != null ? `, first token ${time(fmtMs(m.firstTokenMs))}` : ""}`));
    if(m.proxied != null)
      out.push(kv("⛨ proxy", m.proxied ? `${tint(OK, "yes")}${proxyInfo.probe?.overhead != null ? `, ${time(signedMs(proxyInfo.probe.overhead))} measured` : ""}` : tint(GREY, "no")));
    out.push("");
  }

  /* local-model work in flight (/brief, compaction, exploration): what it is and how long, no bar */
  const jobs = net.active.filter(r => !["main", "sub-agent"].includes(r.label));
  if(jobs.length) {
    out.push(head("⚙", "local work"));
    for(const r of jobs) {
      const k = kindOf(/:(\d+)/.exec(r.meta.url ?? "")?.[1], r.label);
      out.push(`${fgSgr(getColor(`PANEL.net.${k}`))}● \x1b[1m${r.label}\x1b[0m ${r.phase ?? "waiting"} \x1b[1m${r.meta.requested ?? "?"}\x1b[0m ${time(fmtMs(Date.now() - r.t0))}`);
      if(r.meta.subject) out.push(...paintMarks(wrapTask(relPaths(r.meta.subject, true), width - 4, 2), `\x1b[22;${fgSgr(FILE).slice(2, -1)}m`, "\x1b[39;2m").map(l => `  \x1b[2m↑ ${l}\x1b[0m`));
    }
    out.push("");
  }

  out.push(...routingLines(width), ...workLines(width, kv));
  out.push(...contextLines(width, kv), ...subAgentLines(kv, width));
  out.push("", head("▦", "process"), kv("memory", size(p.rssKB ? fmtBytes(p.rssKB * 1024) : "-")), kv("fds", num(p.fds ?? "-")));
  /* per‑key breakdown: monthly cap utilization of each active key */
  if(phase.name === "you" && rest) {
    out.push(head("🔑", "keys & route"));
    for(const [k, cap] of Object.entries(rest)) {
      const used = cap.used ?? 0;
      const pct = Math.round((used / cap.month) * 100);
      out.push(kv(k, `${pct}% quota (${fmtBytes(used)}/${fmtBytes(cap.month)})`));
    }
    /* next likely candidate model and its tightest limit */
    const next = tightestLimitModel(rest);
    if(next) out.push(kv("next", `${next.model} (${next.pct}% month)`));
    /* ratings block */
    if(ratings) out.push(kv("rating", ratings.current));
  }
  return out;
}

/* the panels shown in the TUI, full text kept for /view N */
const panels = [];

/** keeps text for the pager, returns its number */
const keepPanel = (title, text) => panels.push({ title: stripAnsi(title), text });

/** the columns a table has inside a panel of the TUI (0 = no limit) */
const panelInner = () => (tui?.active ? tui.width - 5 : 0);

/* what the web console gets of the TUI log: `activity` phases 'panel' and 'note' on the control socket, and the same
   lines in transcript.jsonl (lib/session/transcript.js) for its history; verbose-only panels are always sent, the web
   decides by its own verbose switch */
/* title and text keep their SGR colours: the web paints them like the TUI */
let journal = null;
let journalN = () => 0;
let panelSeq = 0;
const processTag = Date.now().toString(36); /* ids stay unique across restarts: the transcript keeps the last line of an id */
const livePending = new Map(); /* id -> the journal line of a live panel's latest text, written at idle */

const panelEvent = (title, text, kind, id) => ({ n: journalN(), ...(id ? { id } : {}), title: String(title), text: String(text), vonly: kind === 1 });

/** a finished panel: sent and kept */
function mirrorPanel(title, text, kind = 0) {
  const ev = panelEvent(title, text, kind);
  control?.activity("panel", ev);
  journal?.add(ev);
}

/** a live panel's state: sent at most every 250 ms (the latest wins), kept when the turn is idle */
function mirrorLive(id, title, text, kind) {
  const ev = panelEvent(title, text, kind, id);
  const sending = livePending.has(id) && livePending.get(id).sending;
  livePending.set(id, { ev, sending });
  if(sending) return;

  livePending.get(id).sending = true;
  setTimeout(() => {
    const e = livePending.get(id);
    if(!e) return;
    e.sending = false;
    control?.activity("panel", e.ev);
  }, 250);
  control?.activity("panel", ev);
}

/** writes the live panels' last states to the journal (the turn is over) */
function flushLive() {
  for(const [id, e] of livePending) {
    control?.activity("panel", e.ev);
    journal?.add(e.ev);
  }
  livePending.clear();
  control?.endLive();
}

/* notes and cards are copied as 'note' activity, except while a report command's output is captured into its own panel */
let capturing = false;
setNoteSink((text, kind) => {
  if(capturing) return;
  const ev = { n: journalN(), note: true, text, kind };
  control?.activity("note", ev);
  journal?.add(ev);
});

/** a panel at most half the screen high into the transcript, the full text kept */
function showPanel(title, text, { kind = 0, mirror = true, ...opts } = {}) {
  const n = keepPanel(title, text);
  if(mirror) mirrorPanel(title, text, kind);
  /* no transcript to replay from outside the TUI: verbose-only panels print only while verbose is on */
  if(!tui?.active && kind === 1 && !ui.verbose) return;
  const render = () => panel(title, text, tui.width, { max: Math.max(6, Math.floor(tui.rows / 2) - 4), more: k => `… ${k} more lines · /view ${n} shows all`, ...opts });

  if(!tui?.active) return void inKind(kind, () => console.log(render()));

  /* a live panel: drawn again at the new width when the side pane opens or the terminal resizes */
  tui.onPanelWidth(tui.openPanel(render(), kind), render);
}

/**
 * the models most likely to work now, best first: the warm standby, then the ones with a high rating that passed the
 * exploration lately (or answered in this session). `list` are getFilteredModels() entries that are usable now.
 *
 * @returns {{name: string, label: string}[]}
 */
/** what is left of a model: a limit that is on now (with its end), or the share of its monthly token budget */
function leftCell(id, now = Date.now()) {
  const e = availability?.byModel.get(id);
  if(e?.blocked) return fgHex(ERROR, `⏸ ${kindsText(e)}${e.until != null ? `, back in ${fmtAgo(Math.max(0, e.until - now))}` : ""}`);
  if(e?.until != null) return fgHex(WARN, `◔ cooling, ${fmtAgo(Math.max(0, e.until - now))}`);

  const i = modelInfo(id, gatewayRef);
  if(i.budget > 0) {
    const left = Math.max(0, 1 - i.used / i.budget);
    return fgHex(
      left > 0.3 ? OK : left > 0.1 ? WARN : ERROR,
      `${fgHex(WARN, `${Math.round(left * 100)}%`)}${"\x1b[38;2;" + (left > 0.3 ? "74;222;128" : left > 0.1 ? "251;191;36" : "248;113;113") + "m"} tokens left (${fmtNum(Math.max(0, i.budget - i.used))})`,
    );
  }
  return dim("no token cap known");
}

/**
 * the picks of /model next and /model skip: warm standby first, then by rating; the short list (default) holds the
 * models rated well or verified lately, `all` every candidate (the chooser scrolls)
 */
const likelyMemo = memoTtl(
  (...args) => likelyModelsNow(...args),
  (list, limit = 8, now, all = false, reserve = 3) => [list.map(m => m.name).join("\n"), limit, all, reserve, availability, exploration, standby.id, standby.state],
  1500,
);
const likelyModels = (...args) => timed("likelyModels", () => likelyMemo(...args).slice());
function likelyModelsNow(list, limit = 8, now = Date.now(), all = false, reserve = 3) {
  const capCache = loadModalities();

  return (
    list
      .map(m => {
        const e = exploration?.get(m.name);
        const warm = standbyReady() && standby.id === m.name && !standby.bad.has(m.name);
        const seenAt = e?.ok ? (e.live?.servedAt ?? e.at) : 0;
        const info = modelInfo(m.name);
        const caps = [...(e?.toolOk || m.tools === true || info.tools === true ? ["tools"] : []), ...capabilitiesOf(capCache, m.name).filter(t => t === "img" || t === "aud")];
        const entry = availability?.byModel.get(m.name);
        return {
          m,
          e,
          warm,
          caps,
          ctx: m.inputTokens || info.ctx,
          rating: rateOf(m.name),
          seenAt,
          recent: !!seenAt && now - seenAt < 24 * 3600e3,
          q: availability ? tightestLimit(availability, entry) : null,
          left: availability ? requestsLeftOf(availability, entry) : null,
        };
      })
      .filter(x => all || x.warm || x.recent || (x.rating ?? 0) >= 55)
      /* a route whose freest key is nearly out of its day requests is not suggested (the warm standby stays) */
      .filter(x => x.warm || x.left == null || x.left > reserve)
      .sort((a, b) => b.warm - a.warm || (b.rating ?? -1) - (a.rating ?? -1) || a.m.name.localeCompare(b.m.name))
      .slice(0, limit)
      .map(x => ({
        name: x.m.name,
        /* the same as plain data, for the web table (models event) */
        row: {
          name: x.m.name,
          rating: x.rating ?? null,
          warm: x.warm,
          seenAt: x.seenAt || null,
          ctx: x.ctx || null,
          platforms: availability?.byModel.get(x.m.name)?.platforms ?? [],
          caps: x.caps,
          tier: x.m.strength,
          likely: x.warm || x.recent || (x.rating ?? 0) >= 55,
        },
        /* the same as columns, for the chooser to align */
        cells: [
          `\x1b[1m${fgHex(strengthColor(x.m.strength), x.m.name)}\x1b[0m`,
          x.rating != null ? ratingCell(x.rating) : "",
          (x.warm ? fgHex(ACCENT, "warm standby") : x.seenAt ? fgHex(OK, `verified ${fgHex(WARN, fmtAgo(now - x.seenAt))}\x1b[38;2;74;222;128m ago`) : fgHex(SPENT, "not verified")) +
            (x.q ? ` ${quotaMark(x.q)}` : ""),
          leftCell(x.m.name, now),
          x.ctx ? dim(`ctx ${fmtNum(x.ctx)}`) : "",
          /* the providers that serve it, the first column to go when the terminal is narrow */
          dim((availability?.byModel.get(x.m.name)?.platforms ?? []).join(",") || "-"),
          /* what it can do besides text, the last column: tools (declared or seen working), img, aud */
          fgHex(ACCENT, x.caps.join(" ")),
        ],
        /* the name in its strength colour (the rainbow of /model list), the rating by its level, verified green, not verified orange */
        label: [
          `\x1b[1m${fgHex(strengthColor(x.m.strength), x.m.name)}\x1b[0m`,
          x.rating != null ? `rating ${ratingCell(x.rating).trim()}` : "",
          x.warm ? fgHex(ACCENT, "warm standby") : "",
          x.seenAt ? fgHex(OK, `verified ${fgHex(WARN, fmtAgo(now - x.seenAt))}\x1b[38;2;74;222;128m ago${x.e.toolOk ? ", tools" : ""}`) : fgHex(SPENT, "not verified"),
          leftCell(x.m.name, now),
          x.ctx ? dim(`ctx ${fmtNum(x.ctx)}`) : "",
          x.caps.length ? fgHex(ACCENT, x.caps.join(" ")) : "",
        ]
          .filter(Boolean)
          .join(dim(" · ")),
      }))
  );
}

const fmtAgo = ms => (ms < 90e3 ? `${Math.round(ms / 1e3)}s` : ms < 5400e3 ? `${Math.round(ms / 60e3)}m` : `${Math.round(ms / 3600e3)}h`);

/**
 * a panel that changes after it is shown (TUI only): update(title, text) replaces its lines in the transcript, where
 * it was written, and the text `/view N` shows. `tail`: a text longer than the panel shows its last lines (a growing
 * reasoning is read at its end), else the first ones.
 */
function livePanel(title, text, { kind = 0, tail = false, ...opts } = {}) {
  const n = keepPanel(title, text);
  const max = () => Math.max(6, Math.floor(tui.rows / 2) - 4);
  /* the first line shown: null follows the end of a tail panel, else a line number (the wheel moves it) */
  let off = tail ? null : 0;
  let total = 0;
  let last = [title, text];
  const render = (t, x, o = {}) => {
    last = [t, x, o];
    const lines = String(x).replace(/\n+$/, "").split("\n");
    const m = max();
    total = lines.length;
    if(lines.length <= m) return panel(t, x, tui.width, { max: Infinity, ...opts, ...o });

    const top = Math.max(0, Math.min(off ?? Infinity, lines.length - m));
    const above = top ? [`${fg(HINT)}… ${top} earlier lines · wheel scrolls · /view ${n} shows all`] : [];
    const below = top + m < lines.length ? [`${fg(HINT)}… ${lines.length - top - m} more lines · wheel scrolls · /view ${n} shows all`] : [];
    return panel(t, [...above, ...lines.slice(top, top + m), ...below].join("\n"), tui.width, { max: Infinity, ...opts, ...o });
  };
  const id = tui.openPanel(render(title, text), kind);
  const pid = `p${processTag}-${++panelSeq}`;
  mirrorLive(pid, title, text, kind);
  /* the side pane or a resize changes the width: draw it again */
  tui.onPanelWidth(id, () => render(...last));

  /* the wheel over the panel scrolls its lines; false at either end hands the wheel to the transcript */
  tui.onPanelScroll(id, d => {
    const m = max();
    if(total <= m) return false;

    const cur = Math.max(0, Math.min(off ?? Infinity, total - m));
    const next = Math.max(0, Math.min(total - m, cur + d));
    if(next === cur) return false;

    off = tail && next === total - m ? null : next;
    tui.updatePanel(id, render(...last));
    return true;
  });

  return {
    n,
    id,
    close() {
      tui?.closePanel(id);
    },
    update(t, x, o) {
      panels[n - 1] = { title: stripAnsi(t), text: x };
      mirrorLive(pid, t, x, kind);
      tui.updatePanel(id, render(t, x, o));
    },
  };
}

/** runs `fn` with what it writes to the TUI transcript tagged: 1 shown in the verbose view only, 2 outside it only (Tui.kind) */
function inKind(kind, fn) {
  return !tui?.active || !kind ? fn() : tui.inKind(kind, fn);
}

/** the verbose switch, applied to the transcript already written, too (the TUI keeps the verbose panels either way) */
function setVerbose(on) {
  ui.verbose = on;
  tui?.setVerbose(on);
}

/* how many messages of a conversation the verbose request panel has shown */
const shownMessages = new WeakMap();

const ROLE_COLOR = { system: ACCENT, user: WARN, assistant: ARROWS, tool: SHELL_VAR };
onThemeChange(() => Object.assign(ROLE_COLOR, { system: ACCENT, user: WARN, assistant: ARROWS, tool: SHELL_VAR }));

/** messages as text for a panel: a colored role line, then the content */
/** a tool call's arguments, one "→ key: value" each: a command in ``` ```, a long or multi-line text in a fenced block, else the value */
function callText(tc) {
  const args = tc.args ?? tc.function?.arguments ?? {};
  const arrow = k => `\x1b[38;2;192;132;252m→ ${k}:\x1b[0m`;
  const lime = s => `\x1b[38;2;163;230;53m${s}\x1b[0m`;
  if(typeof args !== "object" || args === null) return `${arrow("arguments")} ${colorJson(JSON.stringify(args))}`;

  const entries = Object.entries(args);
  if(!entries.length) return `${arrow("(no arguments)")}`;

  return entries
    .map(([k, v]) => {
      if(typeof v !== "string") return `${arrow(k)} ${colorJson(JSON.stringify(v))}`;
      if(k === "command" && !v.includes("\n")) return `${arrow(k)} ${lime(`\`\`\`${v}\`\`\``)}`;
      if(v.includes("\n") || v.length > 120) return `${arrow(k)}\n${lime(`\`\`\`\n${v}\n\`\`\``)}`;
      return `${arrow(k)} ${lime(v)}`;
    })
    .join("\n");
}

function messagesText(msgs) {
  return msgs
    .map(m => {
      const head = `\x1b[1;38;2;${(ROLE_COLOR[m.role] ?? WHITE)
        .match(/\w\w/g)
        .map(h => parseInt(h, 16))
        .join(";")}m${m.role}${m.name ? ` ${m.name}` : ""}\x1b[0m`;
      const calls = (m.toolCalls ?? m.tool_calls ?? []).map(callText);
      /* the system prompt is long and known: dim; everything else by what each line is */
      const body =
        typeof m.content == "string"
          ? m.role === "system"
            ? `\x1b[2m${m.content}\x1b[0m`
            : colorContent(m.content, { code: m.role === "tool" && m.name === "read_file" })
          : m.content
            ? colorJson(JSON.stringify(m.content))
            : null;
      /* an assistant turn that calls tools needs no "assistant" label: its text, then the calls, then the results */
      return [...(m.role === "assistant" && calls.length ? [] : [head]), ...(body === null ? [] : [body]), ...(calls.length && body !== null ? [""] : []), ...calls].join("\n");
    })
    .join("\n\n");
}

/** a path the model gave, relative to root */
const underRoot = (root, p) => (String(p ?? "").startsWith("/") ? p : `${root}/${p}`);

/* set by main(): { keys(client), label(client), pf: ProviderFallback, next(tried), switched(candidate) }, see lib/clients/provider-fallback.js */
let providerHook = null;
let providerNoted = "";

/**
 * A failure no other model of the same endpoint can make up for(a bad key, a spent quota, an outage, a
 * dead connection): cool the route down and return the client of the next viable provider, null when none is left.
 */
async function providerFallback(e, active, tried, attempts, opts) {
  const fail = classify(e);
  if(!providerHook || !fail) return null;

  const [endpoint, route] = providerHook.keys(active);
  const from = providerHook.label(active);
  providerHook.pf.mark(fail.kind === "auth" ? endpoint : route, fail);
  attempts.push([from, fail.reason]);
  tried.add(endpoint);
  tried.add(route);

  const to = await providerHook.next(tried);
  emit("failover", to ? `${from} failed (${fail.reason}): provider fallback to ${to.label}` : `${from} failed (${fail.reason}): no other provider to fall back to`, to ? "warn" : "bad");
  if(!to) return null;

  providerHook.announce(from, fail.reason, to, opts);
  return to.client;
}

/* sleeps until the exact epoch ms (a model's cooldown end), honouring abort; true when the time arrived, false when aborted */
async function waitUntil(untilMs, abortRef) {
  return new Promise(resolve => {
    let timer;
    abortRef.current = () => {
      clearTimeout(timer);
      resolve(false);
    };
    timer = setTimeout(
      () => {
        abortRef.current = null;
        resolve(true);
      },
      Math.max(0, untilMs - Date.now()),
    );
  });
}

/* waits between the retries of a round whose every route failed; Esc / Ctrl-C ends the wait, false then */
const BACKOFF_SECS = [30, 45, 60];

function backoff(secs, abortRef) {
  return new Promise(resolve => {
    let timer;
    abortRef.current = () => {
      clearTimeout(timer);
      resolve(false);
    };
    timer = setTimeout(() => resolve(true), secs * 1000);
  });
}

async function chatRound(client, messages, opts, abortRef, chatOptions = {}) {
  const tried = new Set([client.model]);
  const attempts = []; /* [route, reason] of every route that failed this round */
  let skips = 0;
  let backoffs = 0;
  let pass = 0;
  let dropRetried = false;
  let carried = ""; /* the answer text already shown by failed attempts of this round */
  let lastFailAt = 0;

  for(;;) {
    checkStop();

    /* a retry comes at least MIN_RETRY_MS after the failure: an instant refusal is not asked again back to back */
    const gap = cooldownLeft(lastFailAt);
    if(gap > 0 && !(await waitUntil(Date.now() + gap, abortRef))) throw Object.assign(new Error("interrupted"), { stopped: true });

    /* a route that is cooling down is not asked again: go straight to the next one */
    if(providerHook && providerHook.keys(client).some(k => providerHook.pf.cooling(k))) {
      const to = await providerHook.next(new Set(providerHook.keys(client)));
      if(to) {
        providerHook.announce(providerHook.label(client), providerHook.pf.cooling(providerHook.keys(client).find(k => providerHook.pf.cooling(k)))?.reason ?? "unviable", to, opts);
        client = to.client;
      }
    }

    usageAttempt = pass++; /* 0 = the first try of the round, n = the n-th retry (a skip, a wait, a standby or failover switch) */

    try {
      const result = await chatRoundOnce(client, messages, opts, abortRef, carried ? { ...chatOptions, continuation: carried } : chatOptions);
      return carried ? { ...result, content: carried + (result.content ?? "") } : result;
    } catch(e) {
      if(stopRequested || isInterrupt(e)) throw e; /* no failover, no wait, no retry: the user stopped it */
      lastFailAt = Date.now();
      if(e?.partial) carried += e.partial; /* kept: the next attempt continues after it */

      /* the connection was cut in the middle of the reply (lib/lws/protocols.js "dropped after N ms"): the same route is
         asked once more, continuing after the partial reply (D9); not past the token budget, a second cut falls through to the failover */
      if(shouldAskAgain(e, { asked: dropRetried, spent: spentTokens(), budget: opts.tokenBudget })) {
        dropRetried = true;
        if(!opts.quiet) console.log(note(`${client.model}: ${e.message}, asking once more${carried ? " (continuing the reply)" : ""}`, "skip"));
        continue;
      }
      if(ui.verbose && e.headers && !opts.quiet) console.log(dim(`${e.message}\nheaders: ${JSON.stringify(e.headers, null, 2)}\nbody: ${e.body ?? ""}`));

      /* nothing can serve the request on this route: skip the spent model(s), switch to the next ready one, retry */
      const text = `${e.message ?? ""}\n${e.detail ?? ""}\n${e.body ?? ""}`;
      const fail = classify(e);
      if(fail?.kind === "limit" || fail?.kind === "upstream" || fail?.kind === "network") {
        recordLocalFailure(client.model, e);
      }

      /* a rate-limited model whose limit ends soon: wait on it, reusing the prefix cache, instead of switching models and
         re-sending everything. A model the user pinned (not auto) with every key at its limit is waited for up to
         opts.maxWaitMs (a day limit ends at 00:00 UTC): the work stays on one model; Esc cancels the wait */
      if(fail?.kind === "limit" && !opts.quiet) {
        const now = Date.now();
        const entry = availability?.byModel.get(client.model);
        let back = null;
        try {
          back = JSON.parse(e.body ?? "{}")?.error?.retryAtMs ?? null; /* the gateway: "N keys are paused ... first back in ..." */
        } catch(err) {}
        const until = back ?? entry?.until ?? null;
        const pinned = !/^auto(:|$)/.test(client.model);
        const limit = opts.waitOnLimit && pinned ? opts.maxWaitMs : 120000;

        /* a day-long limit on a pinned model: a sibling of the same family on the same provider takes the turn before any wait */
        if(pinned && opts.siblingFallback !== false && until != null && until - now > 120000 && siblingHook && client === siblingHook.client()) {
          const sib = siblingHook.pick(client.model, tried);
          if(sib) {
            const from = client.model;
            tried.add(sib.id);
            console.log(
              note(`${from} is at its limit on every key: continuing on its sibling ${sib.id} (same provider ${sib.platform}${sib.left != null ? `, ${sib.left} requests left today` : ""})`, "skip"),
            );
            emit("failover", `${from} at its limit on every key: sibling ${sib.id} on ${sib.platform} takes the turn`, "warn");
            siblingHook.switchTo(sib.id);
            continue;
          }
        }

        if(until != null && until - now > 0 && until - now <= limit) {
          const waitMs = until - now;
          const when = new Date(until).toTimeString().slice(0, 5);
          const left =
            waitMs >= 3600e3 ? `${Math.floor(waitMs / 3600e3)}h ${Math.round((waitMs % 3600e3) / 60e3)}min` : waitMs >= 90e3 ? `${Math.round(waitMs / 60e3)}min` : `${Math.round(waitMs / 1000)}s`;
          console.log(note(`${client.model} is at its limit on every key, back at ${when} (${left}) - waiting on the same model, Esc cancels (/model switches)`, "skip"));
          if(waitMs > 120000) emit("quota", `${client.model}: every key at its limit, waiting until ${when} (${left}) instead of switching models`, "warn");
          if(await waitUntil(until, abortRef)) continue;
          if(waitMs > 120000) throw Object.assign(new Error("interrupted"), { stopped: true }); /* Esc ends the turn, it does not switch the model */
        }
      }

      if(
        autoSkipHook &&
        skips < AUTO_SKIPS &&
        !opts.quiet &&
        client === autoSkipHook.client() &&
        (isExhaustedError(text) || isUpstreamFailure(text) || isGone(e) || e.code === "timeout" || fail?.kind === "limit")
      ) {
        const from = client.model;
        skips++;
        if((await autoSkipHook.skip(text, e)) && client.model !== from) continue;
      }

      /* a gateway model that fails with a limit or an outage: the warm standby takes the turn */
      if(!failoverHook && standbyHook && standbyReady() && isTransient(e) && !tried.has(standby.id) && client === standbyHook.client()) {
        const to = standby.id;
        tried.add(to);
        if(!opts.quiet)
          console.log(
            waveNote(
              `${client.model} failed (${String(e.detail ?? e.message)
                .split("\n")[0]
                .slice(0, 80)}), the standby ${to} takes over`,
            ),
          );
        emit("failover", `${client.model} failed, the standby ${to} takes the turn`, "warn");
        standbyHook.switchTo(to);
        continue;
      }
      /* a pinned site fails over here; auto is routed by the bridge, and when that ran out nothing is left to pick */
      if(failoverHook && Failover.applies(e) && !/^auto(:|$)/.test(client.model) && !isExhaustedError(text)) {
        const to = await failoverHook.failover.next(tried);

        if(to) {
          /* the refusal came back before any reply text, so nothing was
             printed for this attempt: switch and ask the same question again */
          if(!opts.quiet) console.log(note(failoverNote(e, client.model, to), "skip"));
          tried.add(to);
          /* the next site starts from nothing: send it a compacted conversation, not all of it */
          if(failoverHook.handoff && !opts.noHandoff) await failoverHook.handoff(messages, opts);
          failoverHook.onSwitch(to);
          continue;
        }
      }

      /* the endpoint refuses (bad key), is out of quota or down: the next provider, finally the local model */
      const next = await providerFallback(e, client, tried, attempts, opts);
      if(next) {
        client = next;
        continue;
      }

      /* everything failed: a limit or an outage is waited out, a few times, before the error is surfaced */
      if(providerHook && fail && ["limit", "upstream", "network"].includes(fail.kind) && !opts.quiet && backoffs < BACKOFF_SECS.length) {
        const secs = backoffSecs(attempts, BACKOFF_SECS[backoffs++]);
        const lines = attempts.length ? attempts.map(([r, why]) => routeFailure(r, why)) : [fail.reason];
        const earliest = earliestReset(attempts);
        if(earliest) lines.push(`\x1b[2m${earliest}\x1b[0m`);
        const title = `every route failed · waiting ${secs}s · retry ${backoffs}/${BACKOFF_SECS.length}`;
        if(tui?.active) console.log(panel(title, lines.join("\n"), tui.width, { type: "warn" }));
        else console.log(card("⤼", `every route failed: waiting ${secs}s, retry ${backoffs}/${BACKOFF_SECS.length}`, lines, ARROWS));
        if(await backoff(secs, abortRef)) {
          providerHook.pf.release(["limit", "upstream", "network"]);
          tried.clear();
          tried.add(client.model);
          attempts.length = 0;
          skips = 0;
          continue;
        }
      }

      /* one line naming each route and why */
      if(attempts.length > 1) throw Object.assign(new Error(`every route failed: ${attempts.map(([r, why]) => `${r} ${why}`).join(", ")}`), { status: e.status, cause: e });
      throw e;
    }
  }
}

async function chatRoundOnce(client, messages, opts, abortRef, chatOptions = {}) {
  //console.log('chatRound');
  const t0 = Date.now();
  const stopSpinner = piped || opts.quiet ? () => {} : startSpinner();
  /* closing line of a round: time, and with a gateway's metadata where it went and the tokens */
  const cogitated = result => opts.quiet || console.log(highlight(`${doneQuip((Date.now() - t0) / 1000)}${result?.meta ? ` - ${routeLine(result.meta)}` : ""}`, { fg: GREY }) + "\n");

  abortRef.current = () => client.abort();

  /* in the TUI the verbose panels are always written, tagged: the verbose view shows the ones of the past, too */
  const panes = !!tui?.active && !opts.quiet;
  const verbose = ui.verbose && !opts.quiet;

  control?.activity("request", { model: client.model, messages: messages.length });

  /* TUI verbose: what goes out, the messages new since the last request */
  const from = shownMessages.get(messages) ?? 0;
  shownMessages.set(messages, messages.length);

  if(panes) {
    /* a round of tool calls is titled by them, the stats of a plain request are in the title otherwise */
    const called = [...new Set(messages.slice(from).flatMap(m => (m.toolCalls ?? m.tool_calls ?? []).map(tc => tc.name ?? tc.function?.name)))];
    showPanel(
      called.length
        ? `→ ${client.model} · tool call ${called.map(n => `\`${n}\``).join(", ")}`
        : `→ ${client.model} · ${messages.length} messages, ${fmtNum(totalChars(messages))} chars, ${chatOptions.tools?.length ?? 0} tools${from ? `, ${messages.length - from} new` : ""}`,
      messagesText(messages.slice(from)) || "(nothing new)",
      { type: "request", kind: 1, mirror: false },
    );
  } else if(verbose)
    console.log(
      dim(
        `-> ${client.model}: ${messages.length} messages, ${fmtNum(totalChars(messages))} chars, ${chatOptions.tools?.length ?? 0} tools${opts.stream ? ", streamed" : ""}${chatOptions.toolChoice ? `, tool_choice ${chatOptions.toolChoice}` : ""}`,
      ),
    );

  /* verbose: reasoning text as it streams, dim, before the reply */
  let thinking = false;
  let reasoning = "";

  /* TUI: the reasoning as one panel, before the reply (kind 0: not verbose only); it grows while the model thinks */
  let liveReasoning = null;
  const showReasoning = () => {
    if(reasoning) {
      const body = colorReasoning(reasoning.trim());
      if(liveReasoning) liveReasoning.update("◌ reasoning", body);
      else showPanel("◌ reasoning", body, { type: "thinking" });
    }
    reasoning = "";
    liveReasoning = null;
  };

  let reasonAt = 0;
  if(panes && opts.stream)
    chatOptions = {
      ...chatOptions,
      onReasoning: text => {
        reasoning += text;
        control?.activity("reasoning", { text });
        /* the panel shows the tail: colouring all of it on every chunk made a long reasoning block the loop (350 KB: 400 ms
           per chunk); the whole text is coloured once when the reply starts (showReasoning) */
        if(!liveReasoning) liveReasoning = livePanel("◌ reasoning", colorReasoning(lastLines(reasoning).trim()), { type: "thinking", tail: true });
        else if(Date.now() - reasonAt >= 100) liveReasoning.update("◌ reasoning", colorReasoning(lastLines(reasoning).trim()));
        reasonAt = Date.now();
      },
    };
  else if(!piped && opts.stream)
    chatOptions = {
      ...chatOptions,
      onReasoning: text => {
        control?.activity("reasoning", { text });
        if(!thinking) {
          if(!tui?.active) stopSpinner();
          stdout.puts(dim("\nthinking: "));
          thinking = true;
        }

        stdout.puts(dim(text));
        stdout.flush();
      },
    };

  /* verbose: what came back, with every gateway header; the panel is there from the start and shows the progress until the answer is complete */
  let liveResponse = panes ? livePanel("← waiting for the first token", dim("request sent"), { type: "request", kind: 1 }) : null;
  let responseAt = 0;
  const progress = (chars, chunks) => {
    if(!liveResponse || Date.now() - responseAt < 150) return;
    responseAt = Date.now();
    liveResponse.update(`← streaming · ${fmtMs(Date.now() - t0)}`, dim(`${fmtNum(chars)} chars in ${chunks} chunks${reasoning ? `, ${fmtNum(reasoning.length)} chars of reasoning` : ""}`));
  };
  const response = result => {
    const m = result?.meta;
    if(!m) return;
    if(panes) {
      const title = `← ${m.status ?? "-"} ${routeName(m)}${m.provider ? ` via ${m.provider}` : ""} · ${fmtMs(m.ms)}`;
      const body = colorMeta(formatMeta({ ...m, reasoning: result.reasoning }));
      if(liveResponse) liveResponse.update(title, body);
      else showPanel(title, body, { type: "request", kind: 1 });
      liveResponse = null;
      return;
    }
    if(verbose)
      console.log(
        dim(
          [
            `<- ${m.status ?? "-"} ${routeName(m)}${m.provider ? ` (${m.provider})` : ""} ${fmtMs(m.ms)}, finish ${m.finish ?? "-"}${m.usage ? `, ${m.usage.prompt}+${m.usage.completion} tok` : ""}`,
            ...Object.entries(m.headers ?? {}).map(([k, v]) => `   ${k}: ${v}`),
          ].join("\n"),
        ),
      );
  };

  // `finally` (not just the explicit stopSpinner() calls below, which only
  // cover the success path) - client.chat()/chatStream() throwing (a
  // timeout, a dropped connection, ...) must never leave the spinner's
  // timer running; stopSpinner() is idempotent, so this is a harmless
  // no-op on top of an already-stopped spinner.
  /* a request that shows no token (nor reasoning) within firstTokenSecs is cancelled: a stuck route fails over like an error */
  const waitSecs = opts.firstTokenSecs ?? 90;
  let stalled = false;
  let partial = () => "";
  let watchdog = null;
  const disarm = () => {
    if(watchdog !== null) clearTimeout(watchdog);
    watchdog = null;
  };

  if(opts.stream && waitSecs > 0) {
    watchdog = setTimeout(() => {
      stalled = true;
      client.abort();
    }, waitSecs * 1000);

    const onReasoning = chatOptions.onReasoning;
    chatOptions = {
      ...chatOptions,
      onReasoning: text => {
        disarm();
        onReasoning?.(text);
      },
    };
  }

  try {
    if(opts.stream) {
      let first = true;
      const trim = replyTrimmer(!!chatOptions.continuation);
      /* a call written as XML text is not printed: it runs (or is refused with a note) as a tool line */
      const hide = callHider();
      let answered = "";
      let chars = 0;
      let chunks = 0;
      const md = piped ? null : new MarkdownStream();

      const sent = withContinuation(messages, chatOptions.continuation);
      partial = () => answered;
      const result = await client.chatStream(sent, chatOptions, token => {
        disarm();
        answered += token;
        chars += token.length;
        progress(chars, ++chunks);
        control?.activity("answer", { text: token });
        const visible = hide.push(token);
        /* blank tokens before the text (a model that opens with "\n" and then calls a tool) draw nothing: no lone reply mark */
        if(first && !visible.trim()) return;
        if(first) {
          if(panes) showReasoning();
          if(!tui?.active) stopSpinner(); // in the TUI it runs on in its own row until the round is done
          if(thinking) stdout.puts("\n");
          /* a continuation goes on right after the text already shown: no new reply mark */
          if(!chatOptions.continuation) stdout.puts(`\n${piped ? `${opts.label ?? opts.provider}> ` : replyMark()}`);
          first = false;
        }

        /* the reply starts on the mark's line and ends at its last word */
        const shown = trim(visible);
        if(!shown) return;
        stdout.puts(md ? md.push(shown) : shown);
        stdout.flush();
      });

      const held = !first ? trim(hide.flush()) : "";
      if(held) stdout.puts(md ? md.push(held) : held);
      if(md && !first) stdout.puts(md.end());

      if(first) stopSpinner(); // no text token ever arrived to stop it (empty or tool-only reply)
      if(panes) showReasoning();

      if(!first) {
        stdout.puts("\n\n");
        stdout.flush();
      }

      response(result);
      cogitated(result);
      recordLatency(client.model, Date.now() - t0);
      if(!opts.quiet && emptyReplyNote(result)) console.log(note(emptyReplyNote(result), "warn"));
      return result;
    }

    const result = await client.chat(messages, chatOptions);
    stopSpinner();
    if(result.reasoning) control?.activity("reasoning", { text: result.reasoning });
    if(result.content) control?.activity("answer", { text: result.content });
    if(panes) {
      reasoning = result.reasoning ?? "";
      showReasoning();
    } else if(!piped && result.reasoning) console.log(dim(`\nthinking: ${result.reasoning}`));
    if(result.content?.trim() && !opts.quiet)
      console.log(`\n${piped ? `${opts.label ?? opts.provider}> ` : replyMark()}${piped ? result.content : new MarkdownStream().push(result.content.trim() + "\n")}\n`);
    response(result);
    cogitated(result);
    recordLatency(client.model, Date.now() - t0);
    if(!opts.quiet && emptyReplyNote(result)) console.log(note(emptyReplyNote(result), "warn"));
    return result;
  } catch(e) {
    liveResponse?.update(`← failed · ${fmtMs(Date.now() - t0)}`, `\x1b[31m${String(e.detail ?? e.message ?? e).split("\n")[0]}\x1b[0m`, { border: ERROR });
    liveResponse = null;
    if(stalled) throw Object.assign(new Error(`no response after ${waitSecs}s (no first token)`), { code: "timeout" });
    if(partial() && e && typeof e === "object") e.partial = partial(); /* the answer text shown before the failure, see chatRound */
    throw e;
  } finally {
    liveResponse?.update(`← ${fmtMs(Date.now() - t0)} · no metadata`, dim("the endpoint reported none"));
    liveResponse = null;
    disarm();
    abortRef.current = null;
    stopSpinner();
  }
}

/* the running harness (script as a realpath, directory, whether that is the source tree: smoke.sh sits next to it,
   the installed copy in bin/ has none), and its `target`: the source tree edits and restarts are about. That is
   the running one when it is a source tree, else the examples/phalanx found at or above the project root
   (the installed copy is run from a checkout to work on it). `snap` is the startup snapshot. */
const harness = { script: "", dir: "", source: false, target: null, snap: null, snapDir: null };

const isSourceTree = dir => stat(`${dir}/smoke.sh`)[1] === 0 && stat(`${dir}/repl.js`)[1] === 0 && stat(`${dir}/lib`)[1] === 0;

/** the source tree of the harness at or above `root`, or null */
function findSourceTree(root) {
  for(let dir = realpath(root)[0] ?? root; dir; dir = dir.replace(/\/[^/]*$/, "")) {
    if(isSourceTree(dir)) return dir;
    if(isSourceTree(`${dir}/examples/phalanx`)) return `${dir}/examples/phalanx`;
    if(!dir.includes("/", 1)) break;
  }

  return null;
}

function initHarness(root) {
  harness.script = realpath(scriptArgs[0])[0] ?? scriptArgs[0];
  harness.dir = harness.script.replace(/\/[^/]*$/, "") || ".";
  harness.source = isSourceTree(harness.dir);
  retargetHarness(root);
}

/** also called after /cd: the tree the edits and restarts concern */
function retargetHarness(root) {
  setDisplayRoot(root, realpath(root)[0]);
  harness.target = harness.source ? harness.dir : findSourceTree(root);
}

/**
 * Copies what runs (source: repl.js, ctl.js and lib/ next to .phalanx-snap-PID beside the harness
 * directory, the same depth so lib/'s ../../../quickjs/qjs-lws/lib imports still resolve; installed: the script and its
 * lib/ into the control directory) as the version a restart falls back to when the edited one dies at
 * startup. Snapshots of dead processes are removed.
 */
function snapshotHarness() {
  purgeSnapshots();

  /* installed: bin/phalanx imports ../lib/phalanx, so the copy keeps that shape (snap/bin/phalanx, snap/lib/phalanx) */
  const snap = harness.source ? `${harness.dir.replace(/\/[^/]*$/, "") || "."}/.phalanx-snap-${getpid()}` : `${controlDir()}/snap-${getpid()}`;
  const libDir = `${harness.dir}/../lib/phalanx`;
  const copy = harness.source
    ? `cp -r '${harness.dir}/repl.js' '${harness.dir}/ctl.js' '${harness.dir}/lib' '${snap}/'`
    : `mkdir -p '${snap}/bin' '${snap}/lib' && cp '${harness.script}' '${snap}/bin/' && cp -r '${libDir}' '${snap}/lib/'`;
  const pipe = popen(`mkdir -p '${snap}' && ${copy} 2>&1`, "r");
  if(!pipe) return;
  pipe.readAsString();

  if(pipe.close() === 0) {
    harness.snapDir = snap;
    harness.snap = harness.source ? `${snap}/repl.js` : `${snap}/bin/${harness.script.replace(/^.*\//, "")}`;
  }
}

/** removes the snapshots of processes that are gone (a crash does not clean up) */
function purgeSnapshots() {
  for(const [dir, re] of [
    [harness.dir.replace(/\/[^/]*$/, "") || ".", /^\.phalanx-snap-(\d+)$/],
    [controlDir(), /^snap-(\d+)$/],
  ]) {
    const [names] = readdir(dir);

    for(const n of names ?? []) {
      const pid = +(re.exec(n)?.[1] ?? 0);
      if(pid && pid !== getpid() && kill(pid, 0) !== 0) rmSync(`${dir}/${n}`, { recursive: true, force: true });
    }
  }
}

function removeSnapshot() {
  if(harness.snapDir) rmSync(harness.snapDir, { recursive: true, force: true });
  harness.snap = harness.snapDir = null;
}

/** an absolute path without . and .. segments (the file need not exist) */
function normalizePath(path) {
  const out = [];
  for(const part of path.split("/"))
    if(part === "..") out.pop();
    else if(part && part !== ".") out.push(part);
  return `/${out.join("/")}`;
}

/** whether a write tool call would change a file of the running harness (only when it runs from source) */
function touchesHarness(root, args) {
  if(!harness.target || typeof args?.path !== "string") return false;

  const full = normalizePath(args.path.startsWith("/") ? args.path : `${realpath(root)[0] ?? root}/${args.path}`);
  return full === harness.target || full.startsWith(`${harness.target}/`);
}

/** whether the project the model works in contains the harness (it is then told how to restart it safely) */
function editsHarness(root) {
  if(!harness.target) return false;

  const r = realpath(root)[0] ?? root;
  return harness.target === r || harness.target.startsWith(`${r}/`) || r.startsWith(`${harness.target}/`);
}

const SELF_NOTES = () => `

The program that runs you is part of this project: ${harness.target}. Changes to it take effect only after a restart. After editing it, run \`sh ${harness.target}/smoke.sh\` (it must end with "smoke ok") and fix what it reports, then call restart_harness. A restart is refused when that check fails, so a broken edit never costs the session. Change it with edit_file or insert_above in small steps; a write_file that truncates a file breaks the next start.`;

/* how a freellmapi gateway reads the `model` of a request (server/src/services/router.ts, resolveRoutingChain):
   auto = its active fallback chain, auto:AXIS = every enabled model sorted by one axis, auto:NAME = a named
   profile (chain), anything else = that one model, pinned */
const ROUTE_AXES = [
  ["smart", "most capable first (intelligence)"],
  ["fast", "fastest first (latency, tokens/s)"],
  ["cheap", "budget-leaning, all of it is free tier anyway"],
  ["reliable", "models that fail least first"],
  ["balanced", "a blend of all axes"],
];

/** `/route` argument -> the model string sent: smart -> auto:smart, auto -> auto, profile NAME -> auto:NAME */
function routeTarget(arg) {
  const a = arg.trim();
  if(a === "auto" || a === "fusion") return a;
  if(ROUTE_AXES.some(([name]) => name === a)) return `auto:${a}`;
  if(a.startsWith("profile ")) return `auto:${a.slice(8).trim()}`;
  return a;
}

/** QUICKJS notes and, when the harness itself is in the project, how to change it safely */
/* the memory of which sub-agent models did well (lib/agent/delegates.js), and whether the primary is told it may delegate */
const delegates = new Delegates();
let delegateNotesOn = false;
/** whether the system prompt names the skills (load_skill is offered): not in failsafe, no-system or no-tools runs */
let skillNotesOn = false;
const skillsApply = o => !o.failsafe && !o.noSystem && !o.noTools;
/** whether this run tells the model it may delegate (and routes spawn_agent by kind): not in failsafe, no-system or no-tools runs */
const delegationApplies = o => !o.noDelegate && !o.failsafe && !o.noSystem && !o.noTools && (o.provider === "openai" || o.provider === "ollama");
let statsRef = null; /* main()'s stats, for the helpers outside it */
let paneAgent = null; /* main()'s agent and options, for the status pane */
let paneOpts = null;
const SESSION_T0 = Date.now();
let lastDelegate = null; /* { id, kind } of the newest delegated run, for /delegate good|bad */
let delegateCache = { at: 0, ids: [] };

/** per-session scratchpad note: inserted once into the system prompt */
let scratchPadDir = "";
let SCRATCH_NOTE = ""; /* set in main() once the session's scratchpad is known */

const systemNotes = (root, model) =>
  (isQuickJsProject(root) ? QJS_NOTES : "") +
  (editsHarness(root) ? SELF_NOTES() : "") +
  (delegateNotesOn && delegates.enabled ? delegateNote() : "") +
  (profileFor(model)?.notes ?? "") +
  (skillNotesOn ? skillNotes() : "") +
  SCRATCH_NOTE +
  `\n\n${RUNTIME_NUDGE}`;

/** Replace [INSERT_ROOT_HERE] placeholder with actual root in SYSTEM_PROMPT */
const formatSystemPrompt = root => SYSTEM_PROMPT.replace("[INSERT_ROOT_HERE]", root);

/**
 * Whether a system message is exactly the built-in prompt for `root`, untouched by /system.
 * Only the built-in notes may follow it: a /system +text addition must survive.
 */
const isDefaultSystem = (m, root) =>
  m?.role === "system" &&
  m.content.startsWith(formatSystemPrompt(root)) &&
  ![QJS_NOTES, SELF_NOTES(), DELEGATE_NOTES, ...PROFILE_NOTES, SCRATCH_NOTE, `\n\n${RUNTIME_NUDGE}`, RUNTIME_NUDGE]
    .reduce((rest, n) => rest.replace(n, ""), m.content.slice(formatSystemPrompt(root).length).split(SKILL_NOTES_HEAD)[0])
    .trim();

/**
 * A custom /system text replaces the built-in prompt, and with it the note that a sub-agent may take a job (DELEGATE_NOTES)
 * and the model's profile note (work style): the model then does everything itself.
 * While delegation is on, both follow a custom text (once); off removes them.
 */
const withDelegateNote = (text, model) => {
  const on = delegateNotesOn && delegates.enabled;
  const bare = [DELEGATE_NOTES, ...PROFILE_NOTES, SCRATCH_NOTE].reduce((t, n) => t.replace(n, ""), String(text ?? ""));

  return on ? `${bare.trimEnd()}${delegateNote()}${profileFor(model)?.notes ?? ""}${SCRATCH_NOTE}` : bare;
};

/** the delegation note: the permission (optional) */
const delegateNote = () => DELEGATE_NOTES;

/** the memory's key of a model: the provider keeps a gateway's name apart from an Ollama one */
const delegateKey = (opts, id) => `${opts.label ?? opts.provider}:${id}`;

/** models that may take a delegated job, best discovered first (cached 10 minutes): the gateway's reliable and fast ones, or the installed Ollama models that are no stronger than the primary */
async function delegateCandidates(opts) {
  if(Date.now() - delegateCache.at < STANDBY_TTL_MS && delegateCache.provider === opts.provider) return delegateCache.ids;

  let ids = [];
  const exclude = [opts.model, statsRef?.last()?.routedVia, statsRef?.last()?.model].filter(Boolean);

  try {
    if(opts.provider === "openai" && gatewayRef?.enabled) {
      if(gatewayRef.hasLimits) availability = await loadAvailability(gatewayRef).catch(() => availability);
      ids = await discoverGateway(gatewayRef, gatewayRef.hasLimits ? availability : null, { exclude });
    } else if(opts.provider === "ollama") {
      const mine = modelStrength(opts.model).tier;
      ids = (ollamaModels() ?? []).filter(m => m !== opts.model && !/embed/i.test(m) && modelStrength(m).tier >= mine);
    }
  } catch(e) {}

  delegateCache = { at: Date.now(), provider: opts.provider, ids };
  return ids;
}

/**
 * Prepares a restart: validates the harness (`qjsm SCRIPT --help`), writes
 * the session state to a temp file and builds the command line of the new
 * process - the arguments this one was started with (minus an earlier
 * --resume, and --model when the provider changes) plus `overrides`
 * (e.g. { provider: 'gemini' }) and --resume FILE.
 *
 * @returns {Promise<string | { argv: string[] }>} an error message, or the argv for qjsm
 */
async function prepareRestart(opts, messages, baseMessageCount, overrides = {}) {
  /* the source tree (running, or found next to the project when the installed copy runs): the real check, the
     REPL starts and runs commands (smoke.sh); with no source tree the running script only has to load */
  const script = harness.target ? `${harness.target}/repl.js` : harness.script;
  const check = harness.target ? `sh '${harness.target}/smoke.sh' '${script}'` : `qjsm '${script}' --help`;
  /* force: no check, a harness that fails at startup is replaced by the previous version (restartHook) */
  const { output, status } = overrides.force ? { output: "", status: 0 } : await runCommand(check, { cwd: opts.root, timeout: harness.target ? 180000 : 10000 });
  if(status !== 0) return `error: the harness failed its check (${harness.target ? "smoke.sh" : "--help"}), so it was not restarted and this session is unchanged:\n${output}`;

  const tempPath = `${getenv("TMPDIR") || "/tmp"}/phalanx-resume-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
  const now = Date.now();
  const skipped = [];
  for(const [name, info] of skippedModels) if(info.until > now) skipped.push({ name, until: info.until, reason: info.reason });

  /* the original command line decides provider, endpoint and options again;
     the state only carries what changed while running */
  const providerChange = overrides.provider !== undefined;
  const state = {
    messages,
    model: providerChange ? undefined : opts.model,
    fallbackModel: opts.fallbackModel,
    root: opts.root,
    mode: opts.mode,
    temperature: opts.temperature,
    numCtx: opts.numCtx,
    maxRounds: opts.maxRounds,
    stream: opts.stream,
    think: opts.think,
    noSystem: opts.noSystem,
    noTools: opts.noTools,
    noFailover: opts.noFailover,
    noHandoff: opts.noHandoff,
    handoffTurns: opts.handoffTurns,
    handoffModel: opts.handoffModel,
    scan: opts.scan,
    allowPaid: opts.allowPaid,
    cdpHost: opts.cdpHost,
    cdpPort: opts.cdpPort,
    baseMessageCount,
    sessionName: opts.name,
    sessionId: opts.sessionId,
    skippedModels: skipped,
  };

  const f = fopen(tempPath, "w");
  if(!f) return `error: cannot write temp file ${tempPath}`;
  f.puts(JSON.stringify(state, null, 2));
  f.close();

  /* the new process deletes its --resume file once it has loaded it; this copy is for the fallback */
  const backup = `${tempPath}.bak`;
  const g = fopen(backup, "w");
  g?.puts(JSON.stringify(state, null, 2));
  g?.close();

  const args = [];
  const given = scriptArgs.slice(1);
  for(let i = 0; i < given.length; i++) {
    if(given[i] === "--resume" || (providerChange && (given[i] === "--model" || given[i] === "--provider"))) i++;
    else args.push(given[i]);
  }
  if(providerChange) args.push("--provider", overrides.provider);
  const rest = args.slice();
  args.push("--resume", tempPath);

  return {
    argv: ["qjsm", script, ...args],
    moved: script !== harness.script ? script : null,
    /* the startup snapshot, resuming from the backup: when the edited harness dies right away */
    fallback: harness.snap ? ["qjsm", `${harness.snap}/repl.js`, ...rest, "--resume", backup] : null,
    backup,
  };
}

/* set by main(): ends this process and runs the restarted one in its place;
   resolves only with an error message (success never returns) */
/** writes what waits for a timer: ratings, the quota snapshot, the cooldowns (exit, /restart, SIGTERM) */
function flushState() {
  try {
    ratings?.flush();
    flushPersist();
    saveCooldowns();
  } catch(e) {}
}
/**
 * The command line of a process that continues session `key` (the session browser's load): the arguments this one
 * was started with, minus --resume, --name and --root (the key is the name, the saved settings bring the root back),
 * with --model replaced by the saved model when the saved provider is the one running now (a provider that wants
 * --model needs it on the command line, the saved one is only read later), plus --name KEY. No harness check: the
 * code did not change. Same shape as prepareRestart's result.
 */
function prepareSwitch(opts, key, saved = {}) {
  const script = harness.target ? `${harness.target}/repl.js` : harness.script;
  const sameProvider = saved.provider && saved.model && saved.provider === (opts.label ?? opts.provider);
  const args = [];
  const given = scriptArgs.slice(1);
  let hadModel = false;

  for(let i = 0; i < given.length; i++) {
    if(given[i] === "--resume" || given[i] === "--name" || given[i] === "--root") i++;
    else if(given[i] === "--model" && sameProvider) {
      args.push("--model", saved.model);
      hadModel = true;
      i++;
    } else args.push(given[i]);
  }

  if(sameProvider && !hadModel) args.push("--model", saved.model);
  args.push("--name", key);
  return { argv: ["qjsm", script, ...args], moved: script !== harness.script ? script : null, fallback: null, backup: `${getenv("TMPDIR") || "/tmp"}/phalanx-switch-${getpid()}.none` };
}

let restartHook = null;
const RESTART_EXIT = 75;

/** the pid of this process's parent (os has no getppid): the PPid line of /proc/self/status */
function parentPid() {
  try {
    const f = fopen("/proc/self/status", "r");
    const text = f.readAsString();
    f.close();
    return +/^PPid:\s*(\d+)/m.exec(text)[1];
  } catch(e) {
    return 0;
  }
}
let restarting = false;

/**
 * Spawns a sub-agent with isolated conversation history.
 * Returns the sub-agent's final summary.
 */
/**
 * Ingest: the sub-agent's model reads the files one request each, without tools (doc/ARCHITECTURE.md, "Ingest"); the answers
 * come back as `path: notes` lines. Progress goes into subAgentInfo for the status text.
 */
async function ingestRun(client, task, paths, root, abortRef, base) {
  const { files, skipped, more } = collectIngestFiles(paths, root);
  const notes = [];

  for(const [i, file] of files.entries()) {
    checkStop();
    subAgentInfo = `${base} · ingest ${i + 1}/${files.length}`;
    abortRef.current = () => client.abort();

    let answer = "";
    try {
      answer = (await client.chat([{ role: "user", content: ingestPrompt(task, file) }], { max_tokens: 300 }))?.content ?? "";
    } catch(e) {
      if(/interrupted/i.test(e.message)) throw e;
      answer = ""; /* one file the model cannot answer is a file with nothing */
    }

    notes.push({ path: file.path, answer });
  }

  abortRef.current = null;
  return { ...foldNotes(notes), skipped, more };
}

/** the clients of the running sub-agents: a stop (Ctrl-C, Esc x3, phalanx-ctl cancel) closes every one of their connections */
const activeSubClients = new Set();
/** the `cancel()` handles of tasks running on another phalanx instance (askPeer) */
const activePeerHandles = new Set();

/** aborts every running sub-agent request (the stream too: the local server stops generating); whether there was one */
function abortSubAgents() {
  let any = false;

  for(const h of activePeerHandles) {
    h.cancel?.();
    any = true;
  }

  activePeerHandles.clear();

  for(const c of activeSubClients) any = c.abort?.() || any;

  activeSubClients.clear();

  /* the background agents end now, whatever they wait on (a request, a command, a confirmation): their locks are freed
     and a loop still running behind them stops at its next round */
  const ended = bgAgents.stopAll();
  for(const id of ended) {
    stoppedAgents.add(id);
    delegateLocks.release(id);
  }

  if(ended.length) subAgentInfo = "";
  return any || ended.length > 0;
}

/** ids of sub-agents that /stop ended; their loops look here at every round */
const stoppedAgents = new Set();

/** puts the results of finished background sub-agents into the conversation as one user message; true when it added one */
function deliverBackground(messages, spawnable, opts) {
  if(!spawnable) return false;

  const done = bgAgents.takeDone();
  if(!done.length) return false;

  const text = done
    .map(r => `[harness] background sub-agent ${r.id} (${r.kind}, ${(r.ms / 1000).toFixed(0)}s) ${r.ok ? "finished" : "did not finish"} the task "${r.task.slice(0, 80)}":\n\n${r.text}`)
    .join("\n\n");
  messages.push({ role: "user", content: text });
  if(!opts.quiet) console.log(note(`${done.length} background sub-agent result${done.length === 1 ? "" : "s"} delivered`));
  return true;
}

/** the most lines a sub-agent sees of one tool result */
const SUB_LINE_CAPS = { list_directory: 100, run_command: 50 };

/* what a docs sub-agent is told on top of the task: find the files, batch them, return a summary, never the text */
const DOCS_BRIEF = `Documentation job. Find the files yourself: list_directory lists the Markdown files and README* of a directory recursively (run_command with find . -name '*.md' also works). Use targeted paths (one directory, grep -m, head): never list or grep the whole repository, results are cut and commands time out. Your task is to read the specified documentation files and return a concise summary of the project's architecture, purpose, and key modules. DO NOT return the raw contents of the files. Maximize information density. With more than 5 files, summarize them with one for_each call (one item per file, the task asks for 3 lines on that file), then merge the lines into the answer. Keep the final answer under 300 words.`;

/** the automatic check for the kinds that return notes: cited files must exist */
const notesCheck = (kind, text, root) => (kind === "docs" || kind === "summary" ? checkNote(text, root) : "");

const delegateLocks = new DelegateLocks();
/** sub-agents started with `background: true`; their results reach the parent as a message (runToolLoop) */
const bgAgents = new BackgroundAgents();

/** a write-capable sub-agent owns its `files` (or the whole project) while it runs; another one that would touch them is refused */
async function spawnAgent(parentClient, parentMessages, opts, log, confirmRun, askUser, abortRef, forEach, args) {
  if(args.read_only === true) return spawnAgentRun(parentClient, parentMessages, opts, log, confirmRun, askUser, abortRef, forEach, args);

  const id = args.agentId ?? bgAgents.nextId();
  args = { ...args, agentId: id };
  const hit = delegateLocks.claim(id, Array.isArray(args.files) ? args.files.filter(p => typeof p === "string") : []);
  if(hit) return `Sub-agent not run: ${hit.id} is still changing ${hit.path} - wait for it, give this task other files, or do it yourself.`;

  try {
    return await spawnAgentRun(parentClient, parentMessages, opts, log, confirmRun, askUser, abortRef, forEach, args);
  } finally {
    delegateLocks.release(id);
  }
}

/**
 * The directory a sub-agent works in: `files` holding exactly one entry that is a directory.
 *
 *   Array   files  paths from spawn_agent, relative to `root` or absolute
 *   string  root   the session root
 *
 *   returns  the directory (absolute where `root` is), else null
 */
function subAgentDir(files, root) {
  if(!Array.isArray(files) || files.length !== 1 || typeof files[0] !== "string") return null;
  const p = expandHome(files[0]);
  const dir = p.startsWith("/") || root === "." ? p : `${root.replace(/\/$/, "")}/${p.replace(/^\.\//, "")}`;
  return fileMode(dir) === S_IFDIR ? dir.replace(/(.)\/+$/, "$1") : null;
}

/**
 * The directory the task text itself names, when `files` does not already scope the sub-agent:
 * the only directory in the task that exists under `root` (absolute or `~/...` paths, a path
 * with a slash, or a bare word naming an existing project directory - ordinary words that are
 * not directories are ignored). A bare `README.md` the sub-agent then reads resolves inside it,
 * not at the session root.
 *
 *   Array   files  paths from spawn_agent - any entry wins, the task's are ignored
 *   string  task   the task text
 *   string  root   the session root
 *
 *   returns  the directory (absolute where `root` is), else null - nothing that
 *   exists as a directory, more than one (ambiguous), or `files` was given
 */
function taskDir(files, task, root) {
  if(Array.isArray(files) && files.length) return null;
  const cands = [];
  const re = /~\/[\w.@-]+(?:\/[\w.@-]+)*|\/[\w.@-]+(?:\/[\w.@-]+)*|[\w.@-]+(?:\/[\w.@-]+)*/g;
  let m;
  while((m = re.exec(task))) {
    const p = expandHome(m[0].replace(/[.,;]$/, ""));
    if(!p || !/\w/.test(p)) continue;
    const dir = (p.startsWith("/") || root === "." ? p : `${root.replace(/\/$/, "")}/${p}`).replace(/(.)\/+$/, "$1");
    cands.push({ dir, bare: !p.includes("/") });
  }
  let found = cands.filter(c => fileMode(c.dir) === S_IFDIR);
  /* when a path with a slash names a directory, the bare words in the task are ordinary English
     words, not references (`src` in "Document the src/lib layout" is not a second directory) */
  if(found.some(c => !c.bare)) found = found.filter(c => !c.bare);
  return found.length === 1 ? found[0].dir : null;
}

async function spawnAgentRun(parentClient, parentMessages, opts, log, confirmRun, askUser, abortRef, forEach, args) {
  const { task, max_turns = 10, read_only = false } = args;
  const kind = KINDS.includes(args.kind) ? args.kind : "other";
  /* "standby" names the warm standby model, when there is one */
  let subModel = args.model === "standby" ? (standbyReady() ? standby.id : undefined) : typeof args.model === "string" ? plainModel(args.model) : args.model;
  let chosen = null;
  /* `ollama/MODEL` (or a delegate keyed `ollama:MODEL`) runs on the local Ollama server whatever the primary's provider */
  let viaOllama = typeof args.model === "string" && /^ollama\//.test(args.model) && opts.provider !== "ollama";

  let peer = null;

  /* no model named: the one that worked best for this kind of job, among the discovered and the set ones;
     workers (other phalanx instances, maybe on another provider) come first in the order of discovery */
  if((!subModel || subModel === "auto") && delegates.enabled && delegateNotesOn) {
    const prefix = delegateKey(opts, "");
    const peers = findPeers({ root: opts.root, selfPid: getpid() }).filter(p => !p.busy);
    const ranked = delegates
      .rank(kind, [...peers.map(p => `peer:${p.name}`), ...(await delegateCandidates(opts)).map(id => delegateKey(opts, id))])
      .filter(r => r.id.startsWith(prefix) || r.id.startsWith("peer:") || (opts.provider !== "ollama" && r.id.startsWith("ollama:")));
    const best = ranked[0]?.id;

    if(best?.startsWith("peer:")) peer = peers.find(p => `peer:${p.name}` === best) ?? null;
    else if(best && !best.startsWith(prefix) && best.startsWith("ollama:")) {
      viaOllama = true;
      subModel = best.slice("ollama:".length);
      chosen = best;
    } else subModel = best?.slice(prefix.length);
    if(subModel && !viaOllama && subModel !== opts.model) chosen = delegateKey(opts, subModel);
  } else if(typeof subModel === "string" && subModel.startsWith("peer:")) {
    peer = findPeers({ root: opts.root, selfPid: getpid(), all: true }).find(p => `peer:${p.name}` === subModel);
    if(!peer) return `Sub-agent failed: no phalanx session "${subModel.slice(5)}" listens on this project (phalanx-ctl list)`;
  } else if(viaOllama) chosen = `ollama:${subModel}`;
  else if(subModel && subModel !== opts.model) chosen = delegateKey(opts, subModel);
  if(subModel === "auto") subModel = undefined;

  /* a name the gateway does not list but the local Ollama server has: asked of Ollama directly, never sent to the gateway
     (it would hang there, the model is not in its catalog) */
  if(!viaOllama && !peer && subModel && opts.provider === "openai" && gatewayRef?.enabled && !gatewayRef.modelsCached().some(m => m.id === subModel) && (ollamaModels() ?? []).includes(subModel)) {
    viaOllama = true;
    chosen = `ollama:${subModel}`;
  }

  const t0 = Date.now();

  /* another phalanx instance does the job: its own provider, model and tools, isolated by /reset when it is a worker */
  if(peer) {
    const id = `peer:${peer.name}`;
    if(tui?.active) setPhase("sub-agent", { tool: `spawn_agent via ${peer.name}: ${task.slice(0, 40)}` });

    try {
      const pre = [...(peer.worker ? ["/reset"] : []), ...(read_only && peer.mode !== "plan" ? ["/mode plan"] : [])];
      const line = `[task delegated by phalanx ${opts.name ?? "primary"}: do it yourself, never delegate it further, finish with a short summary of what you did and changed] ${read_only ? "(read-only: change nothing) " : ""}${task}`;
      const handle = {};
      activePeerHandles.add(handle);
      const r = await askPeer(peer, pre, line, { timeoutMs: (max_turns * 90 + 120) * 1000, handle }).finally(() => activePeerHandles.delete(handle));
      if(read_only && peer.mode !== "plan") await askPeer(peer, [], `/mode ${peer.mode}`, { timeoutMs: 20000 });

      /* the peer waiting for its user, or busy: not the model's fault, nothing is remembered */
      if(r.waiting || r.busy) return `Sub-agent not run (${peer.name}): ${r.error}. Do the task yourself or use another model.`;

      const answer = peerAnswer(r.text);
      const ok = r.ok && answer.length > 0;
      delegates.record(id, kind, { ok, ms: Date.now() - t0 });
      lastDelegate = { id, kind };
      if(!ok) return `Sub-agent failed (${peer.name}): ${r.error ?? "empty answer"}`;
      return `Sub-agent (${peer.name}: ${peer.provider}/${peer.model}, ${kind}, ${((Date.now() - t0) / 1000).toFixed(0)}s) completed task "${task}":\n\n${answer}\n\n(Another instance did this, possibly a weaker model: check it before relying on it.)${notesCheck(kind, answer, opts.root)}`;
    } finally {
      if(tui?.active) setPhase("idle");
    }
  }

  // Create a new client for the sub-agent (or reuse parent if same model)
  let subClient = parentClient;
  let originalModel = opts.model;

  if(subModel && (viaOllama || subModel !== opts.model)) {
    // Need to create a new client with the specified model
    const subOpts = { ...opts, model: subModel };
    if(viaOllama) subClient = new (await import("./lib/clients/ollama-client.js")).OllamaClient({ ...subOpts, host: "localhost", port: 11434 });
    else if(opts.provider === "gemini") subClient = new (await import("./lib/clients/gemini-client.js")).GeminiClient(subOpts);
    else if(opts.provider === "openai") subClient = new (await import("./lib/clients/openai-client.js")).OpenAIClient(subOpts);
    else subClient = new (await import("./lib/clients/ollama-client.js")).OllamaClient(subOpts);
    watchNet(subClient, "sub-agent");
  }

  const trackedSub = subClient !== parentClient;
  if(trackedSub) activeSubClients.add(subClient);

  /* one directory in `files`: the sub-agent works inside it, so its relative paths are the project's;
     no `files` but the task names exactly one directory: the same, so its bare `README.md` resolves inside it */
  const projectDir = subAgentDir(args.files, opts.root) ?? taskDir(args.files, task, opts.root);

  // Build isolated messages for sub-agent
  const systemPrompt = parentMessages[0]?.role === "system" ? parentMessages[0].content : SYSTEM_PROMPT + systemNotes(opts.root, opts.model);

  const subMessages = [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: `You are a sub-agent handling this task: ${task}\n\n${projectDir ? `Your working directory is ${projectDir}: relative paths (README.md, src/...) are inside it.\n\n` : Array.isArray(args.files) && args.files.length ? `Start from these paths: ${args.files.join(", ")}\n\n` : ""}${kind === "docs" ? DOCS_BRIEF + "\n\n" : ""}${read_only ? "You are in READ-ONLY mode. You may only use inspection tools (list_directory, read_file, grep). Do not make any changes." : "You have full access to all tools. Complete the task and provide a summary."}`,
    },
  ];

  // Filter tools if read_only
  const subOpts = {
    ...opts,
    root: projectDir ?? opts.root,
    maxRounds: max_turns,
    autoExtend: false,
    agentId: args.agentId,
    /* a small model drowns in a long result: list_directory is cut at 100 lines, run_command at 50 */
    lineCaps: SUB_LINE_CAPS,
    /* a sub-agent never spawns agents or restarts the harness itself */
    omitTools: [
      "spawn_agent",
      "restart_harness",
      "yield_control",
      "load_skill",
      ...(read_only ? ["edit_file", "write_file", "insert_above", "run_command", ...(kind === "docs" ? [] : ["for_each"]), "ask_user"] : []),
    ],
  };

  // Update status to show sub-agent activity
  /* the status names the sub-agent's model and the endpoint it is really asked at, so a local model is seen not to go through the gateway */
  const where = subClient.baseUrl ? subClient.baseUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "") : `${subClient.host ?? "localhost"}:${subClient.port ?? 11434}`;
  subAgentInfo = `sub-agent: ${subModel ?? opts.model} @ ${where}`;
  if(tui?.active) setPhase("sub-agent", { tool: `${subAgentInfo} - ${task.slice(0, 40)}` });

  try {
    /* `stateless` with `files`: no tools, one plain request per file, the harness folds the answers (doc/ARCHITECTURE.md, "Ingest") */
    if(args.stateless === true && Array.isArray(args.files) && args.files.length) {
      const got = await ingestRun(
        subClient,
        task,
        args.files.filter(p => typeof p === "string"),
        opts.root,
        abortRef,
        subAgentInfo,
      );
      if(chosen) {
        delegates.record(chosen, kind, { ok: got.read > 0, ms: Date.now() - t0 });
        lastDelegate = { id: chosen, kind };
      }
      if(!got.read) return `Sub-agent ingest (${subModel ?? opts.model}): no readable file in ${JSON.stringify(args.files)}${got.skipped.length ? `: ${got.skipped.join(", ")}` : ""}`;
      return `Sub-agent (${subModel ?? opts.model} @ ${where}, ${kind}, ${((Date.now() - t0) / 1000).toFixed(0)}s) read ${got.read} files for "${task}" - ${got.found} had findings${got.more ? `, ${got.more} more files were left out (limit)` : ""}${got.skipped.length ? `, skipped: ${got.skipped.slice(0, 5).join(", ")}` : ""}:\n\n${got.text || "(nothing found)"}\n\n(A small model read the files without tools. Do not redo the search or the reading yourself; read at most one cited file to spot-check.)${notesCheck(kind, got.text, opts.root)}`;
    }

    const reply = await runToolLoop(subClient, subMessages, subOpts, log, confirmRun, askUser, abortRef, forEach);
    /* a model that finished and said something did its job; whether the work was good is for the user's /delegate good|bad */
    if(chosen) {
      delegates.record(chosen, kind, { ok: String(reply ?? "").trim().length > 0, ms: Date.now() - t0 });
      lastDelegate = { id: chosen, kind };
    }
    return `Sub-agent (${subModel ?? opts.model}, ${kind}, ${((Date.now() - t0) / 1000).toFixed(0)}s) completed task "${task}":\n\n${reply}${chosen ? "\n\n(A weaker model did this: check it before relying on it.)" : ""}${notesCheck(kind, reply, opts.root)}`;
  } catch(e) {
    if(chosen) {
      delegates.record(chosen, kind, { ok: false, ms: Date.now() - t0 });
      lastDelegate = { id: chosen, kind };
    }
    return `Sub-agent failed (${subModel ?? opts.model}): ${e.message}`;
  } finally {
    subAgentInfo = "";
    activeSubClients.delete(subClient);
    // Restore original model if we switched
    if(subClient !== parentClient) {
      subClient.destroy();
    }
    if(tui?.active) setPhase("idle");
  }
}

/* tools whose repeat is never short-circuited by the duplicate-call guard: they act on the session */
const NEVER_CACHED = new Set(["restart_harness", "spawn_agent"]);

/* tokens one run may spend on a direct hosted provider unless --token-budget says otherwise, see doc/ARCHITECTURE.md "Spend on direct providers" */
const DIRECT_TOKEN_BUDGET = 1000000;

/** the tokens (prompt + completion) this run has spent, from the usage stats */
const spentTokens = () => statsRef?.totals().total ?? 0;

/* rounds made only of already-seen tool calls before tools are withdrawn */
const MAX_REPEAT_ROUNDS = 2;
/* extra rounds granted when a model that hit the round limit still wrote a call as text (doc/ARCHITECTURE.md, round-limit grace) */
const ROUND_GRACE = 3;

/**
 * Drives the tool-calling loop (see SYSTEM_PROMPT/TOOLS): runs one
 * chat round with TOOLS (lib/agent/tool-requests.js) offered, and if the reply
 * asks for one or more tool calls, executes each one (executeTool()) and
 * feeds its result back as a `tool`-role message, then repeats - up to
 * MAX_TOOL_ROUNDS - until a reply with no tool calls (or the round cap) is
 * reached. On the capping round, `tools` is omitted and `toolChoice:
 * 'none'` passed instead, forcing a real text answer rather than silently
 * dropping a request the model still wanted to make. `messages` is mutated
 * in place (a user turn, then one assistant turn - and any `tool` turns -
 * per round); callers that want to roll back an aborted turn should
 * snapshot `messages.length` before calling this.
 *
 * @returns {Promise<string>} the final reply shown to the user
 */
async function runToolLoop(client, messages, opts, log, confirmRun, askUser, abortRef, forEach) {
  /* a sub-agent's lines carry its gutter (agentConsole); this shadows the global console for the whole function, per call, so agents running at once do not mix */
  const console = agentConsole(opts.agentId);
  const callLine = text => (opts.agentId ? globalThis.console.log(agentLines(opts.agentId, text, { tag: true })) : console.log(text));
  const tagWidth = opts.agentId ? String(opts.agentId).length + 3 : 0;

  if(opts.noTools) {
    /* chat-only model: one plain round, the reply carries File: blocks */
    const result = await chatRound(client, messages, opts, abortRef, {});
    messages.push({ role: "assistant", content: result.content });
    log.reply(result.content, client.model);
    return result.content;
  }

  const profileNow = () => profileFor(statsRef?.last()?.routedVia ?? client.model ?? opts.model);
  const boundedNow = () => opts.bounded ?? !!profileNow()?.bounded;
  const toolSet = boundedNow() ? TOOLS : unboundedTools(TOOLS);
  const tools = (forEach ? toolSet : toolSet.filter(t => t.name !== "for_each" && t.name !== "ask_user")).filter(
    t => !opts.omitTools?.includes(t.name) && toolAllowed(opts.mode, t.name) && (t.name !== "shell_execute_harness" || harnessAvailable()),
  );

  let nudges = 0;
  let graceUsed = 0;
  let reserveAsked = false;
  /* loop guard: calls already made this turn (name+args -> times seen) and
     how many rounds in a row consisted only of repeats */
  const seenCalls = new Map();
  /* cache of tool call results (sig -> { output, round }) for returning on duplicates */
  const toolCache = new Map();
  let repeatRounds = 0;
  const writesAtStart = writeCount; // this loop's own changes, not an earlier item's
  const progress = createProgress({ limit: opts.maxStale ?? DEFAULT_MAX_STALE });
  /* the family of the model that answers (a gateway route names it in routedVia) can tighten the limits, see lib/agent/model-profiles.js */
  let stopNoted = false;
  const coverage = createCoverage();
  /* circuit breaker: the same tool failing 3 times in a row ends the turn (lib/agent/loop-control.js) */
  const gate = createStopGate();
  /* 3 read-only rounds in a row get one line telling the model to write the plan or the change */
  const streak = createReadStreak();
  let compactNoted = false;
  let gateTripped = null;
  /* the pre-write rules of lib/agent/edit-check.js: the request of this turn, whether for_each was used, whether it was asked for */
  const request = messages.findLast(m => m.request)?.request;
  const canForEach = tools.some(t => t.name === "for_each");
  let usedForEach = false;
  let forEachNudged = false;
  let yielded = null; // { summary, next } once the model calls yield_control
  const spawnable = tools.some(t => t.name === "spawn_agent");

  let boundedInterceptor = null;
  /* the round cap follows progress unless the user fixed it (lib/agent/loop-budget.js) */
  let maxRounds = opts.maxRounds;
  const roundKinds = [];
  let editRounds = 0;
  const extendable = opts.autoExtend !== false && !opts.maxRoundsExplicit;
  if(!opts.agentId) turnRounds = roundKinds;
  for(let round = 0; ; round++) {
    checkStop();
    if(opts.agentId && stoppedAgents.has(opts.agentId)) throw Object.assign(new Error("interrupted"), { stopped: true });
    deliverBackground(messages, spawnable, opts);
    /* a takeover candidate is being assessed (considerTakeover): the running model pauses at this step */
    await takeoverHook?.hold(messages);
    const stalled = progress.stalled(opts.maxStale ?? profileNow()?.maxStale ?? DEFAULT_MAX_STALE);
    const wasted = isLoopWaste({ recent: roundKinds, bounded: boundedNow() });
    const extended = extendable && round >= maxRounds - 1 + graceUsed && !stalled && repeatRounds < MAX_REPEAT_ROUNDS && !wasted ? shouldExtendBudget({ rounds: round, maxRounds, recent: roundKinds, edits: editRounds }) : 0;
    if(extended) {
      maxRounds = extended;
      if(!opts.quiet) console.log(note(extendNote(extended, roundKinds, editRounds)));
      emit("loop", extendNote(extended, roundKinds, editRounds), "info");
    }
    const final = round >= maxRounds - 1 + graceUsed || repeatRounds >= MAX_REPEAT_ROUNDS || stalled || wasted;
    const stopText = stopLine({ round, maxRounds, wasted, repeatRounds, maxRepeat: MAX_REPEAT_ROUNDS, staleRounds: progress.staleRounds, stalled });
    if(stopText && !stopNoted) {
      stopNoted = true;
      if(!opts.quiet) console.log(note(stopText));
      emit("loop", stopText, "warn");
    }
    /* the budget of the run is spent: no request goes out, not even for a `continue` (a prompt restarts maxRounds, the budget stays) */
    if(opts.tokenBudget > 0 && spentTokens() >= opts.tokenBudget) {
      const text = `token budget reached: ${fmtNum(spentTokens())} of ${fmtNum(opts.tokenBudget)} tokens spent in this run, stopped before the next request - /budget N raises the limit, /budget off removes it`;
      if(!opts.quiet) console.log(note(text));
      return text;
    }

    /* a route with a tight day limit (20 requests): stop and ask before the last requests are spent, never silently */
    const win = opts.requestReserve > 0 ? requestWindow() : null;
    if(win) {
      /* the gateway reports the freest key of the model (per-key limit): it counts down as that key is used, the others have more */
      const left = win.limit - win.used;

      if(left <= opts.requestReserve && !reserveAsked) {
        reserveAsked = true;
        const text = `request reserve reached: the freest key of ${win.route} has ${Math.max(0, left)} of ${win.limit} requests left today`;
        emit("quota", text, "warn");
        const k = chooseRef && !opts.agentId && !opts.quiet ? await chooseRef(`${text} - go on?`, ["Go on", "Stop here"]) : 1;
        if(k !== 0) {
          const stopped = `${text}: stopped before the next request - /budget requests N changes the reserve, /budget requests off removes it, /model switches the route`;
          if(!opts.quiet) console.log(note(stopped, "warn"));
          return stopped;
        }
      }
    }

    await compactHook?.(messages);
    const elidedReadsBefore = messages.filter(m => m.role === "tool" && m.name === "read_file" && /^\(output elided/i.test(String(m.content ?? ""))).length;
    elideToBudget(messages, ctxWindowNow ?? opts.numCtx);
    if(messages.filter(m => m.role === "tool" && m.name === "read_file" && /^\(output elided/i.test(String(m.content ?? ""))).length > elidedReadsBefore) coverage.clear();
    if(final && messages.at(-1)?.content !== WITHDRAWN_NOTE) messages.push({ role: "user", content: WITHDRAWN_NOTE });
    /* a change task that only read for two hinted streaks gets no read tools until it edits or runs something (loop-control.js, createReadStreak) */
    const offered = streak.withdrawn() ? tools.filter(t => !READ_ONLY.has(t.name)) : tools;
    const result = await chatRound(client, messages, opts, abortRef, final ? { toolChoice: "none" } : { tools: offered });
    shellLeft = result.reasoning || result.content || "";

    /* models that write the call as text (qwen2.5-coder) - see lib/clients/text-tool-calls.js */
    if(!result.toolCalls?.length && !final) {
      const text = extractTextToolCalls(result.content, tools);
      if(text.toolCalls) Object.assign(result, text);
    } else if(!result.toolCalls?.length) {
      /* the tools-withdrawn round: a call written as text is not run, but the stop must not be silent */
      const text = extractTextToolCalls(result.content, tools);
      if(text.toolCalls && graceUsed < ROUND_GRACE) {
        /* a guard withdrew the tools: the call the model wrote as text runs anyway, one more round (at most ROUND_GRACE times) */
        graceUsed++;
        Object.assign(result, text);
        if(!opts.quiet)
          console.log(
            note(
              `${repeatRounds >= MAX_REPEAT_ROUNDS ? "repeat guard" : stalled ? "stall guard" : "round limit"}: the model's call written as text (${text.toolCalls.map(tc => tc.name).join(", ")}) runs, extra round ${graceUsed} of ${ROUND_GRACE}`,
            ),
          );
      } else if(text.toolCalls) {
        result.content = text.content;
        /* each refused call as the tool line it would have been (name and arguments), in the warning colour */
        if(!opts.quiet)
          for(const tc of text.toolCalls)
            console.log(note(`tool call not run (tools withdrawn): ${stripAnsi(toolCallLine(tc.name, tc.args, Math.max(40, (tui?.active ? tui.width : 100) - 40)))}`, "warn"));
      }
    }
    /* the XML of a text call is not printed while streaming: one that could not be read must not vanish */
    if(!result.toolCalls?.length && /<tool_call>|<function=[\w.-]+>/.test(result.content ?? "") && !opts.quiet)
      console.log(
        note(
          `tool call not run: the model wrote ${[...result.content.matchAll(/<function=([\w.-]+)>/g)].map(m => m[1]).join(", ") || "a call"} as text, but the tool is not offered or the format is broken`,
          "warn",
        ),
      );

    messages.push({ role: "assistant", content: result.content, ...(result.toolCalls ? { toolCalls: result.toolCalls } : {}) });
    log.reply(result.content, client.model);

    if(!result.toolCalls?.length && spawnable && (bgAgents.running() > 0 || bgAgents.list().some(r => r.state === "done" && !r.taken))) {
      /* the parent is done talking, a background sub-agent is not: wait for it and hand its result over */
      if(!opts.quiet) console.log(note(`waiting for ${bgAgents.running()} background sub-agent${bgAgents.running() === 1 ? "" : "s"}`));
      await bgAgents.waitAny();
      checkStop();
      if(deliverBackground(messages, spawnable, opts)) continue;
    }

    if(!result.toolCalls?.length) {
      /* A change was asked for, but the model answered in prose (typically by
         printing the "updated" file) without touching anything - qwen2.5-coder
         does this. Send it back to work, up to MAX_NUDGES times. */
      const last = messages.filter(m => m.role === "user" && m.content !== NUDGE).at(-1);
      if(
        shouldNudge({
          request: last?.request ?? last?.content ?? "",
          reply: result.content,
          nudges,
          max: profileNow()?.maxNudges ?? MAX_NUDGES,
          wrote: writeCount !== writesAtStart,
          final,
          mode: opts.mode,
        })
      ) {
        nudges++;
        if(!opts.quiet) console.log(note(`nudge: ${NUDGE}`));
        messages.push({ role: "user", content: NUDGE });
        continue;
      }

      /* the nudges are used up and the model still answered in prose: say so instead of ending silently */
      if(
        nudges >= (profileNow()?.maxNudges ?? MAX_NUDGES) &&
        shouldNudge({ request: last?.request ?? last?.content ?? "", reply: result.content, nudges: 0, max: MAX_NUDGES, wrote: writeCount !== writesAtStart, final, mode: opts.mode })
      ) {
        const text = `stopped: no change after ${nudges} nudges, the model answered in prose`;
        if(!opts.quiet) console.log(note(text));
        emit("loop", text, "warn");
      }

      return result.content;
    }

    if(!opts.quiet && !tui?.active) console.log(dim(result.toolCalls.map(tc => `(${tc.name} ${JSON.stringify(tc.args).slice(0, 160)})`).join("\n")));

    let repeats = 0;

    for(const tc of result.toolCalls) {
      if(yielded) {
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: "(skipped: the turn was yielded to the user)" });
        continue;
      }

      /* yield_control: the turn ends here instead of a 40-round loop ending in an interrupt, see doc/TRIAGE.md (failure mode 5) */
      if(tc.name === "yield_control") {
        yielded = { summary: String(tc.args?.summary ?? "").trim(), next: String(tc.args?.suggested_next_prompt ?? "").trim() };
        control?.activity("toolcall", { name: tc.name, args: tc.args });
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: "yielded: the user sees your summary and decides the next step" });
        continue;
      }

      const sig = callSig(tc);
      const seen = seenCalls.get(sig) ?? 0;
      seenCalls.set(sig, seen + 1);

      if(seen > 0 && !NEVER_CACHED.has(tc.name)) {
        repeats++;
        const cached = toolCache.get(sig);
        const output = cached
          ? `(cached result from earlier ${tc.name} call): ${cached.output}`
          : `error: you already made this exact ${tc.name} call (${seen}x) - repeating it will not change the result. Try a different approach (different arguments, read_file to re-check the current contents first) or stop and explain what is blocking you.`;
        if(!opts.quiet) {
          if(cached) {
            console.log(note(`repeated ${tc.name} call - returned cached result from earlier identical call; same args produce same result`));
          } else {
            console.log(note(`repeated ${tc.name} call - skipped: identical to a prior attempt this turn or blocked by a pre-write check. Actionable next steps: check current file lines with read_file/sed/grep within line limits, adjust old_string/new_string or use insert_above instead, or summarize what is known.`));
          }
        }
        log.toolResults(`${tc.name}(${JSON.stringify(tc.args)})\n${output}`);
        progress.result(output, { repeat: true });
        gateTripped ??= gate.result(tc.name, output, profileNow()?.stopGate);
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
        continue;
      }

      /* lines it already has: a repeat for the loop guard, the tool still runs (see "Loop control" in doc/ARCHITECTURE.md) */
      const covered = tc.name === "read_file" && coverage.covers(tc.args ?? {});
      let output;
      const selfEdit = WRITE_TOOLS.has(tc.name) && !opts.selfEdit && opts.mode !== "plan" && touchesHarness(opts.root, tc.args);
      const asked = needsApproval(opts.mode, tc.name) || selfEdit;

      control?.activity("toolcall", { name: tc.name, args: tc.args });

      /* the ⚙ panel shows the arguments, then the result and the time in the same place (TUI verbose view) */
      let toolPanel = null;
      const toolT0 = Date.now();
      const finishTool = out => {
        if(!toolPanel) return;
        const text = String(out ?? "");
        const bad = /^(error|\(declined)/.test(text);
        toolPanel.update(
          `⚙ ${tc.name} · ${bad ? "✗" : "✔"} ${text.split("\n").length} lines, ${text.length} chars · ${fmtMs(Date.now() - toolT0)}`,
          `${colorArgs(tc.args)}\n${dim("─".repeat(20))}\n${text ? colorResult(tc.name, tc.name === "read_file" ? text : relPaths(text), { code: tc.name === "read_file" }) : "(empty)"}`,
          { border: bad ? ERROR : SHELL_VAR },
        );
        toolPanel = null;
      };

      if(!opts.quiet) {
        if(tui?.active) {
          toolPanel = livePanel(`⚙ ${tc.name} · running`, colorArgs(tc.args), { type: "tool", kind: 1 });
          inKind(2, () => callLine(toolCallLine(tc.name, tc.args, tui.width - tagWidth)));
        } else callLine(toolLine(tc.name, tc.args ?? {}));
      }

      /* Handle special tools that need access to repl.js context */
      if(tc.name === "restart_harness") {
        output = (await restartHook?.()) ?? "error: restart is not available here";
        finishTool(output);
        toolCache.set(sig, { output, round });
        // a successful restart exits the process, only an error gets here
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
        continue;
      }

      if(tc.name === "spawn_agent") {
        setPhase("tool", { tool: tc.name });
        if(tc.args.background === true) {
          const args = { ...tc.args, background: false };
          const id = bgAgents.start(String(args.task ?? ""), KINDS.includes(args.kind) ? args.kind : "other", id =>
            spawnAgent(client, messages, opts, log, confirmRun, askUser, abortRef, forEach, { ...args, agentId: id }),
          );
          output = `${id} started in the background; its result arrives as a message when it is done. Keep working on something else, do not poll for it. Your answer waits until it has finished.`;
          finishTool(output);
          progress.result(output);
          messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
          setPhase("idle");
          continue;
        }

        const stop = tui?.active && !opts.quiet ? startSpinner(`spawning agent for: ${tc.args.task.slice(0, 60)}`) : () => {};
        try {
          output = await spawnAgent(client, messages, opts, log, confirmRun, askUser, abortRef, forEach, tc.args);
          finishTool(output);
          toolCache.set(sig, { output, round });
        } finally {
          stop();
          setPhase("idle");
        }
        progress.result(output);
        messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
        continue;
      }

      /* the mode may have changed since the tools were offered (Shift-Tab mid-turn) */
      const refused = editRejection({ tool: tc.name, args: tc.args, request, canForEach, usedForEach, nudged: forEachNudged, item: opts.item, commentOnly: opts.commentOnly });
      if(refused?.nudge) forEachNudged = true;

      // Pre-write edit rejections are guidance, not failures. Clear the seenCalls
      // so a retry after fixing the issue isn't flagged as a "repeated call".
      if(refused) {
        seenCalls.delete(sig);
        toolCache.delete(sig);
      }

      if(refused && toolAllowed(opts.mode, tc.name)) output = refused.text;
      else if(!toolAllowed(opts.mode, tc.name)) output = `error: ${tc.name} is not available in ${opts.mode} mode - only read the code and answer with a plan`;
      else if(selfEdit && !(await approveSelf?.(describeWrite(tc.name, tc.args ?? {}), tc.name, tc.args ?? {}))) output = "(declined by the user - nothing was changed)";
      else if(!selfEdit && needsApproval(opts.mode, tc.name) && tc.name !== "run_command" && !(await approveWrite?.(describeWrite(tc.name, tc.args ?? {}), tc.name, tc.args ?? {})))
        output = "(declined by the user - nothing was changed)";
      else {
        setPhase("tool", { tool: tc.name });
        const stop = tui?.active && !opts.quiet ? startSpinner(`running ${tc.name}`) : () => {};
        try {
          if(tc.name === "for_each") usedForEach = true;
          if(tc.name === "shell_execute_harness") shellRun = shellUi?.begin(String(tc.args?.script ?? ""), shellLeft) ?? 0;
          const boundedOn = boundedNow();
          if(boundedOn && !boundedInterceptor) boundedInterceptor = createBoundedInterceptor({ scratchDir: scratchPadDir });
          const ic = boundedOn ? boundedInterceptor(tc, round) : { allow: true, args: tc.args };
          const heldRead = streak.refuses(tc);
          output = heldRead ?? (ic.allow
            ? await executeTool(tc.name, ic.args, opts.root, confirmRun, askUser, forEach, confirmAst, { ...toolLimits(profileNow(), boundedOn), scope: messages, agentId: opts.agentId })
            : ic.nudge);
          if(opts.lineCaps) output = capLines(tc.name, output, opts.lineCaps);
          if(tc.name === "shell_execute_harness" && shellRun) shellUi.finish(shellRun, output);
          // cache the result for duplicate detection
          toolCache.set(sig, { output, round });
        } finally {
          stop();
          setPhase("idle");
          if(output === undefined) finishTool("error: the tool failed");
        }
      }

      /* an edit or a command may have changed what earlier reads and runs returned: the same call is a new call again
         (edit, run smoke.sh, edit, run smoke.sh) - only an immediate repeat of the command itself is still caught */
      if((WRITE_TOOLS.has(tc.name) && !/^(error|\(declined)/.test(output ?? "")) || tc.name === "run_command") {
        seenCalls.clear();
        toolCache.clear();
        coverage.clear();
        if(tc.name === "run_command") {
          seenCalls.set(sig, 1);
          toolCache.set(sig, { output, round });
        }
      }

      if(WRITE_TOOLS.has(tc.name) && !/^(error|\(declined)/.test(output ?? "")) {
        changes.push({ title: `${tc.name} ${tc.args?.path ?? ""}`, diff: numberedDiff(tc.name, tc.args ?? {}, loadFile(underRoot(opts.root, tc.args?.path)), true), at: Date.now() });
        if(split.mode === "diff") tui?.drawPane();
      }

      /* TUI: a file change as a numbered diff, anything else as one summary line */
      if(tui?.active && !opts.quiet) {
        if(WRITE_TOOLS.has(tc.name) && !asked && !/^(error|\(declined)/.test(output))
          showPanel(`✔ ${tc.name} ${tc.args?.path ?? ""}`, numberedDiff(tc.name, tc.args ?? {}, loadFile(underRoot(opts.root, tc.args?.path)), true), { type: "tool", kind: 1 });
        else inKind(1, () => console.log(toolResult(output)));
        inKind(2, () => console.log(toolResult(output)));
      }

      if(toolPanel) finishTool(output);
      else if(!opts.quiet && tui?.active)
        showPanel(
          `⎿ ${tc.name} result · ${output.split("\n").length} lines, ${output.length} chars`,
          output ? colorResult(tc.name, tc.name === "read_file" ? output : relPaths(output), { code: tc.name === "read_file" }) : "(empty)",
          { type: /^error/.test(output) ? "error" : "tool", kind: 1 },
        );
      else if(ui.verbose && !opts.quiet) {
        const lines = output.split("\n");
        const shown = lines.slice(0, 200).join("\n");
        console.log(dim(`[${tc.name} result, ${output.length} chars]`));
        console.log(piped ? shown : colorContent(shown, { code: tc.name === "read_file" }));
        if(lines.length > 200) console.log(dim(`... (${lines.length - 200} more lines)`));
      } else if(!opts.quiet) {
        console.log(toolResult(output));
      }
      {
        const cut = String(output).slice(0, 2000); // the web paints the same colours as the TUI
        control?.activity("toolresult", { name: tc.name, text: cut, ansi: colorResult(tc.name, tc.name === "read_file" ? cut : relPaths(cut), { code: tc.name === "read_file" }) });
      }
      if(tc.name === "shell_parse" && control?.hasClients && !/^error/.test(output)) {
        /* the web inspector's AST tab: the tree the model just asked for */
        try {
          control.inspect({ ast: { source: "parse", script: String(tc.args?.script ?? ""), ast: JSON.parse(output), blocked: [], at: Date.now() } });
        } catch(e) {}
      }
      log.toolResults(`${tc.name}(${JSON.stringify(tc.args)})\n${output}`);
      if(tc.name === "read_file") coverage.add(tc.args ?? {}, output);

      // Detect overlap-blocked read (already in conversation) and count as repeat
      const overlapBlocked = tc.name === "read_file" &&
        /unchanged, and already in this conversation/.test(String(output ?? ""));

      if(covered || overlapBlocked) {
        repeats++;
        if(!opts.quiet) console.log(note("read_file overlaps an earlier read - counted as a repeat"));
      }

      /* the 120-line refusal is guidance: it adds no stale lines (loop-budget.js) */
      if(!isReadLimitRefusal(output)) progress.result(output, { write: WRITE_TOOLS.has(tc.name) && !/^(error|\(declined)/.test(output ?? ""), repeat: covered || overlapBlocked });
      gateTripped ??= gate.result(tc.name, output, profileNow()?.stopGate);
      messages.push({ role: "tool", name: tc.name, toolCallId: tc.id, content: output });
    }

    /* yield_control: the turn ends, the summary and the suggested prompt go to the user, the input line holds the prompt */
    if(yielded) {
      const text = `${yielded.summary}${yielded.next ? `\n\nNext: ${yielded.next}` : ""}`;
      if(!opts.quiet) console.log(`\n${text}`);
      if(yielded.next) prefillHook?.(yielded.next);
      return text;
    }

    /* every call of the round has its result now: the turn ends here, the model gets the reason for the next one */
    if(gateTripped) {
      const text = stopGateText(gateTripped);
      messages.push({ role: "system", content: text });
      if(!opts.quiet) console.log(note(text, "warn"));
      emit("loop", text, "warn");
      return text;
    }

    if(!compactNoted && (statsRef?.last()?.usage?.prompt ?? 0) >= COMPACT_HINT_TOKENS) {
      compactNoted = true;
      if(!opts.quiet) console.log(note(`the last request sent ${fmtNum(statsRef.last().usage.prompt)} prompt tokens: /compact shrinks the conversation`));
    }

    const hint = streak.round(result.toolCalls, { change: opts.mode === "plan" || wantsChange(request ?? ""), spawn: tools.some(t => t.name === "spawn_agent"), hold: opts.mode !== "plan" && wantsChange(request ?? ""), eager: FEW_TURNS.test(request ?? "") || !!(opts.bounded ?? profileNow()?.bounded) });
    if(hint && !final && nudges < (profileNow()?.maxNudges ?? MAX_NUDGES)) {
      nudges++;
      const last = messages.at(-1);
      if(last?.role === "tool" && typeof last.content === "string") last.content += `\n\n${hint}`;
      if(!opts.quiet) console.log(note(hint.replace("[harness] ", "nudge: ")));
    }

    const stale = progress.endRound();
    const outputs = messages.slice(-result.toolCalls.length).map(m => m.content);
    const wrote = result.toolCalls.some((tc, i) => WRITE_TOOLS.has(tc.name) && !/^(error|\(declined)/.test(outputs[i] ?? ""));
    if(wrote) editRounds++;
    roundKinds.push(classifyRound({ calls: result.toolCalls, outputs, repeats, wrote, stale }));
    repeatRounds = repeats === result.toolCalls.length ? repeatRounds + 1 : 0;
  }
}

/**
 * Top-level (first path segment) names under `root` that .gitignore would
 * exclude, via `git ls-files --others --ignored --exclude-standard
 * --directory` - reused so gatherProjectContext()'s layout listing below
 * skips the same build/log/cache noise a git checkout already knows to
 * ignore (CMakeCache.txt, *.log, core dumps, ...) instead of guessing at
 * or hardcoding those patterns itself. Empty Set, not an error, for a
 * root that isn't a git repo at all.
 */
async function gitIgnoredTopLevel(root) {
  const { output, status } = await runCommand("git ls-files --others --ignored --exclude-standard --directory -- .", { cwd: root });
  if(status !== 0) return new Set();

  return new Set(
    output
      .split("\n")
      .filter(Boolean)
      .map(p => (p.indexOf("/") === -1 ? p : p.slice(0, p.indexOf("/")))),
  );
}

/**
 * Runs an automatic list + read of the project root's own layout - a
 * shallow, top-level-only directory listing, plus the root README.md and
 * CMakeLists.txt if the project has them (via executeTool(), the same
 * read_file the model itself calls) - seeded into `messages` once at
 * startup (see main()) so the model always starts a session already
 * knowing the project's shape, the same way Claude Code auto-reads
 * project context rather than waiting to be asked.
 *
 * Deliberately shallow: this used to run a full recursive listing (every
 * listable file in the whole tree, up to 300 entries) and read every
 * README* found anywhere under root, not just the top-level one - on this
 * project alone that came to a ~80KB first-turn payload before a single
 * word had been exchanged, which is what actually triggered
 * BUGS:tls-client-large-body-hangs-or-closes against a real API. A
 * top-level listing plus the project's own README/CMakeLists.txt is
 * enough to know the project's shape; anything deeper is exactly what the
 * tool-calling loop (runToolLoop() above) is for. Files are further
 * filtered to SOURCE_EXT (file-refs.js) - directories always stay (needed
 * to see the layout at all), but a top-level file with no source
 * extension (a cert, a lockfile, a build cache stray SKIP_DIRS/.gitignore
 * didn't already catch) is noise for "what does this project look like",
 * not signal.
 */
async function gatherProjectContext(root) {
  const [names] = readdir(root);
  const ignored = await gitIgnoredTopLevel(root);

  const layout = (names ?? [])
    .filter(name => name !== "." && name !== ".." && !SKIP_DIRS.has(name) && !ignored.has(name))
    .map(name => ({ name, isDir: fileMode(root === "." ? name : `${root}/${name}`) === S_IFDIR }))
    .filter(({ name, isDir }) => isDir || SOURCE_EXT.has(name.slice(name.lastIndexOf(".") + 1).toLowerCase()))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ name, isDir }) => {
      const fullPath = root === "." ? name : `${root}/${name}`;
      return isDir ? `${name}/` : toRelativePath(fullPath, root);
    })
    .join("\n");

  /* Capped per file: a small model's context is precious, and the full
     text is one read_file away. */
  const reads = [];

  for(const [name, cap] of [
    ["README.md", 3000],
    ["CLAUDE.md", 3000],
    ["AGENTS.md", 3000],
    ["CMakeLists.txt", 1500],
  ]) {
    const text = loadFile(root === "." ? name : `${root}/${name}`);
    if(text) reads.push(`${name}${text.length > cap ? ` (first ${cap} of ${text.length} chars)` : ""}\n${text.slice(0, cap)}`);
  }

  return `Project layout (top-level only):\n${layout || "(empty)"}${reads.length ? `\n\n${reads.join("\n\n")}` : ""}`;
}

/** Total char count across `msgs` - a rough proxy for outgoing request
    size (a diagnostic to catch a ballooning attachment, not a target to minimise), shown
    alongside the message count in /context. */
/** The first installed clipboard tool (`wl-copy`, `xclip`, `xsel`,
    `pbcopy`), or null if none - for /export's "Copy to clipboard". */
function pickClipboardTool() {
  for(const n of ["wl-copy", "xclip", "xsel", "pbcopy"]) {
    const probe = popen(`command -v ${n} 2>/dev/null`, "r");
    const found = probe?.readAsString().trim();
    probe?.close();
    if(found) return n;
  }
  return null;
}

function totalChars(msgs) {
  return msgs.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length), 0);
}

const HELP_TEXT = `/reset          - clear conversation history (keeps the initial project scan)
/clear          - wipe conversation history completely, including the initial project scan
/cd DIR         - change the project directory (~, ~user, - for the previous one) the model works in (file refs, writes, run_command all follow it)
/stop           - stop the running request, the queue and every sub-agent at once (never queued)
/exit, /quit    - quit
/help           - this text
/keys, /shortcuts [WORD] - the keyboard shortcuts; a word shows only the sections whose title contains it (split, theme, input ...)
/split [diff|git|status|net|quota|context|off|next|prev] [%N] - (%N: the pane takes N percent of the terminal, 30 columns at least and 40 left for the transcript, /split %30 alone resizes; drag the divider with the mouse, Ctrl-X then < or > moves it 2 columns; keys: F2 next view, Shift-F2 previous, Alt-1..6 diff/git/status/net/quota/context, Alt-0 off, Alt-\\ on/off; Ctrl-X then d g s n q c o or Tab) a pane right of the transcript: this session's file changes as diffs (default), git diff of the project, the live status (what happens now, the request, sockets with their traffic, memory), net: a box per TCP connection (also to local models) with state, traffic rates, the request on it, its progress and a peek at what flows, or quota: the gateway's month budget and a meter per model and limit window. /split alone toggles
/proxy [on|off|auto [on|off]|probe|exit|keyless [apply|clear|fix]] - the socks proxy the gateway sends upstream requests through: settings, latency it adds (probe measures direct vs proxied, 3 runs each), time to first byte per platform; on/off switches it for the gateway's upstream requests (the URL stays saved); exit asks for a new exit (tor-change-exitnode.sh) and measures again; keyless lists the keyless providers (quotas counted per IP address) that are limited now and could work again through another address, keyless apply sends their keys through the anonymizing socks proxy (127.0.0.1:9050, asks first, can clear their cooldowns), keyless fix does the whole round (proxy their keys, NEWNYM on the control port 127.0.0.1:9051, probe that the exit address really changed, clear cooldowns, one request per provider to see it answers again, a second address if not), keyless clear takes them off the proxy
/view [N]       - panel N (the last one) full-screen in a pager: arrows, PgUp/PgDn, Home/End, mouse wheel, q back
/mouse [on|off] - the mouse wheel scrolls the transcript (on, the default: select text with Shift-drag) or the terminal handles the mouse (off)
/uptime         - how long this process has been running (since the start or the last /restart); acts at once, even while the model works
/about          - the session panel shown at startup: version, model, endpoint, gateway, mode, root, log
/run <command>  - run a shell command yourself, right now (no model round trip, no approval prompt - it's you asking, not the model)
/undo           - restore every file the model changed during the last prompt
/diff           - git diff of the project (what has been changed so far)
/each <cmd> :: <task> - run <task> once per output line of <cmd> ({} = the item), each in a fresh conversation
/mode [NAME]    - show or set the mode: ${MODES.map(m => `${m} (${MODE_INFO[m]})`).join(", ")}. Shift-Tab or Alt-Tab cycles it
/verbose [on|off] - show full tool results, every request and response with all gateway headers (Ctrl-O toggles)
/remote-control [PATH|off] - open the control socket now (like --listen), so phalanx-ctl or Claude Code can type into this session; off closes it. /listen is the same command
/queue [list|clear|drop N|flush|pick N] - the prompts waiting behind the running request (Enter queues one while the model works); flush cancels the running request and sends them all now, pick N sends only number N now; Ctrl-X Ctrl-S sends the typed prompt now (it goes first, the running request is cancelled, the queue follows); on an empty line it does what /queue flush does. The queue lives in memory only
/env [forget]    - the environment variables this session records (API keys, masked); forget deletes the record
/sessions [list|prune [DAYS]] - browse the saved sessions (Enter loads one, i inspects it); list prints them, prune deletes the ones unused for DAYS (30)
/theme [list|reset] - edit the colour palette full-screen (rgb sliders, every change shows at once, s saves ~/.config/phalanx/theme.json); list prints the colours, reset puts the defaults back and saves
/rename [NAME]  - rename the session (phalanx-ctl -s NAME picks it); without NAME a funny one is made up
/model [NAME|next|key:ID[,key:ID..]|key:off|list [all]|skip|unskip] - show provider/model/endpoint; list hides the models the endpoint calls unavailable (no key, disabled), list all shows them; switch model by #, name, or pattern; /model skip marks current as skipped (10m cooldown), /model unskip removes skip; key:ID,key:ID lists the models reachable through those gateway keys (/gateway keys shows the ids) and restricts the model selection to them (list, /model NAME and patterns, skip, standby, takeover, exploration; the model in use moves to the strongest usable one of them), key:off lifts it - the gateway still picks the key of a request itself; next lists the models most likely to work now (the warm standby, then the best rated ones verified lately) and switches to the one you choose; skip (typed by you) asks the same way after skipping, a round that skips by itself takes the warm standby, else the best rated
/model sweep - /model a,b,c with the usable models of the last /model explore sweep
/model a,b,c - restrict /model next, /model skip, the standby and the failover to these models (the best rated of them becomes the model); /model scope shows the list, /model scope off lifts it
/model explore [--tier0] [--workers N] PATTERN.. - sweep the READY models matching a glob (nemotron*) or part of a name through both exploration tiers again (--tier0: the first only; --workers N: N at once, 1 to 8), update their ratings and show the ranking, so they appear in /model next
/model health - display real-time health, quota and rate-limit status of all available models; the first call starts the async exploration of the READY ones in the background (what is it, obeys a system prompt, calls tools), cached in ~/.cache/phalanx/exploration.json and shown in the Probe and Says columns
/provider [NAME] - show or switch the provider (ollama, gemini, openai, freellm, bridge)
/fallback [NAME|off] - show or set fallback model for auto-failover
/route [list|smart|fast|cheap|reliable|balanced|auto|profile NAME|MODEL|new] - freellmapi routing: show what the gateway does with this session, pick a sort axis, a named chain or one pinned model; new restarts sticky routing
/handoff-model [NAME|default] - show or set the local ollama model that writes the summaries of /handoff, /compact, /brief and the failover handoff (Tab completes the installed models)
/brief [CHARS|refresh|show|save [FILE]|explore [CHARS]|from FILE [CHARS]] - from FILE: only the doc files it names, never source - else read CLAUDE.md, README, TODO, BUGS, doc/ and the tree, have the local model condense them to a size fit for this model's window (or CHARS) and make that the project context (explore: the local model explores the root with read_file, grep and list_directory instead of reading a fixed file list)
/handoff [--local] [--size N] [--replace] [TEXT] - the model in use writes a document for another assistant (a web chat, another model) from this conversation, reading more files first when the knowledge is not in it yet; TEXT says what to keep and is given to the reader as its instructions. Then copy it to the clipboard / save it. --local has the local summarizer take notes from the results already read instead. The conversation stays unless --replace swaps it for the document. Esc cancels
/compact [N]    - summarize the older turns now with a local model and keep the last N (default 3) verbatim; also done automatically at --compact-at percent of the context window
/standby [on|off|probe|switch|MODEL|auto] - the warm standby model: what the gateway would use next, probed with a tool call (--standby starts it on); switch takes it over, MODEL pins one, spawn_agent with model "standby" runs a sub-agent on it
/bounded [on|off|auto] - bounded task guard: caps read_file to <=120 lines, normalizes cmd->command, and blocks bare /tmp paths; on forces it, off disables it and lets read_file return whole files, auto follows the model profile
/config [set KEY VALUE|unset KEY] - the global settings in ~/.config/phalanx/settings.json: defaults for options (provider, model, mode, compactAt, standby, ...), a command-line option wins; without arguments shows saved and current values
/skill [NAME [request]|off [NAME]|loaded] - load a skill (SKILL.md from ~/.config/phalanx/skills/ or ~/.claude/skills/) into the conversation, then answer the request if one follows; without arguments lists the skills; off unloads one (or all)
/agents [list [running|done|failed]|show ID] - the sub-agents started with spawn_agent background: true: list (default, optionally one state) or show one's task and result; runs at once, never queued
/delegate [on|off|add MODEL [KIND..]|remove MODEL|pin KIND [MODEL]|ban MODEL|unban MODEL|good|bad|forget] - sub-agent delegation: the model is told it may hand docs, build wiring, summaries and repetitive jobs to weaker models; the harness discovers candidates (gateway or Ollama), picks per kind by what worked before and remembers it; good/bad rates the last delegated run
/restart [force] - restart the harness with current session state (serializes to temp file and re-execs); force cancels the running request and skips the startup check, the session is kept
/events [KIND|WORD] [N] - the recent background events: exploration results, what the gateway inspection saw change (limited, back, quota thresholds, unreachable), skips and switches, standby, takeover, failing models, proxy; in verbose mode (Ctrl+O) they also appear as one line each as they happen
/budget requests [N|off] - on a route with a day limit (20 requests): stop and ask when N (3) requests are left today; /budget requests shows it
/budget [N|off] - the token budget of this run (--token-budget): tokens spent and the limit; N sets it, off removes it. The tool loop stops before a request that would start over it.
/triage [here|handoff [N]] [OPTIONS] - clean against failed turnarounds of the session cache (tools/triage.js, doc/TRIAGE.md): per model, with the incidents; here = this session only; handoff = the N worst incidents per model, read by a local model, with reproductions, as a prompt to investigate them; other words go to the script (--help lists them; --min-edits N, --max-edits N and --sort edits|-edits|score pick and order sessions by their edits)
/usage [history [DAYS]] - tokens and requests of this session, per routed model and platform; history DAYS (default 7) sums up the earlier sessions from usage.jsonl in ~/.cache/phalanx
/last [N]       - everything known about the last request (or request #N of /requests): route, provider, request id, tokens, timings, fallbacks
/requests [N]   - the last N (10) requests of this session, one line each
/gateway [usage|status|providers [sort:rating|use]|keys [all|FILTER] [sort:use|requests|quota|ok|status|provider|id]|forecast|quota [FILTER]|limits [FILTER]|limited [FILTER]|models [FILTER]|login] - ask the freellmapi gateway: month usage of all clients, upstream health, provider quotas, per-model quotas (dashboard session), models ready now; limits shows tokens and requests used per minute/day/month and when each limit ends, limited lists the models that cannot serve a request now and when they are back (/model list shows them too, not selectable). login fetches the dashboard token from the browser (CDP, --cdp-port), opening a dashboard tab if needed
/tools          - list the tools the model can call
/system         - print the system prompt
/system default [N[-M]] - (re)set it to the default prompt, or only its lines N..M
/system <text>, /system +<text>, /system file <path>, /system off - replace, append, load from a file, or remove it
/stream [on|off] - show or set token streaming
/redraw         - clear the screen and draw the transcript, panes and input again
/js <code>      - evaluate JavaScript in the REPL
/status         - show model/connection/session info
/files          - dump this session's file exchange (sent, received, diffs)
/context        - where the window goes: a grid and the tokens per category (also /context usage)
/context all    - the full context about to be sent to the model (system prompt + project scan + conversation): raw, inspect()-colored, with -x; a one-line-per-message summary without it
/context [show|save|copy SELECTION [FILE]] - /context 1 (or show 1-3, all) opens the messages in full, save writes them to FILE, copy to the clipboard
/log [tools]    - inspect just the conversation so far (no system prompt/project scan) - same raw-with--x/summary-without split as /context
/context tools  - only the tool calls and their results (also /log tools)
/export         - export the conversation: copy it to the clipboard or save it to a file (<YYYY-MM-DD-HHMMSS>-<session>.txt in the working directory)
Anything else is sent to the model as a prompt.`;

/** /help sections in the TUI: title, the commands under it (the rest go under "more") */
const HELP_SECTIONS = [
  ["conversation", ["/reset", "/clear", "/undo", "/each", "/system", "/context", "/log", "/files"]],
  ["project", ["/cd", "/run", "/diff"]],
  [
    "model and gateway",
    [
      "/model",
      "/events",
      "/route",
      "/provider",
      "/fallback",
      "/compact",
      "/handoff",
      "/handoff-model",
      "/brief",
      "/standby",
      "/bounded",
      "/delegate",
      "/agents",
      "/config",
      "/skill",
      "/restart",
      "/stream",
      "/tools",
      "/usage",
      "/triage",
      "/budget",
      "/quota",
      "/last",
      "/requests",
      "/gateway",
      "/proxy",
      "/status",
      "/model health",
    ],
  ],
  [
    "session",
    [
      "/mode",
      "/verbose",
      "/view",
      "/split",
      "/mouse",
      "/redraw",
      "/remote-control",
      "/queue",
      "/stop",
      "/rename",
      "/sessions",
      "/theme",
      "/env",
      "/about",
      "/uptime",
      "/js",
      "/help",
      "/keys",
      "/exit",
      "/export",
    ],
  ],
];

/** commands whose output the TUI shows as a panel (/js writes past std.out, /each talks to the model) */
const REPORT_COMMANDS = new Set([
  "/queue",
  "/mouse",
  "/proxy",
  "/reset",
  "/clear",
  "/undo",
  "/diff",
  "/cd",
  "/status",
  "/mode",
  "/verbose",
  "/remote-control",
  "/listen",
  "/model",
  "/provider",
  "/fallback",
  "/compact",
  "/handoff-model",
  "/route",
  "/standby",
  "/bounded",
  "/delegate",
  "/agents",
  "/config",
  "/restart",
  "/sessions",
  "/theme",
  "/env",
  "/usage",
  "/quota",
  "/last",
  "/requests",
  "/gateway",
  "/tools",
  "/system",
  "/stream",
  "/files",
  "/context",
  "/log",
  "/run",
  "/model health",
]);

const TIPS = [
  "Ask questions, edit files, or run commands. Name files or globs (src/*.js) to attach them.",
  "Shift-Tab cycles the modes plan, auto, manual, edits. Ctrl-O shows everything the model gets and says.",
  "/help lists the commands, /keys the keyboard shortcuts, /about shows this panel again.",
];

/* Pattern-cycling state for /model: the last glob used, the model names it
   matched (in /model list order), and which one is selected, so repeating
   `/model qwen*` steps through every match. Reset on any non-glob switch. */
let modelCycle = null;

/* Skipped models: Map<modelName, { until: timestamp, reason: string }>
   Models in this map are excluded from auto-selection and marked in /model list. */
const skippedModels = new Map();
const SKIP_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes

/** the strength tier of a model id as /model list has it: the gateway's intelligence score when it has one, else the name */
/**
 * options that make an exploration run sensible (lib/gateway/exploration.js): the platforms of a model, so a provider that just
 * rate-limited is not probed again at once, and the order, best rated first with the models that served a request in the
 * last 24 hours ahead of the rest
 */
const exploreOrder = () => {
  let served = new Set();
  try {
    served = servedIds(readUsage({ origin: gatewayRef?.enabled ? gatewayRef.origin : undefined, sinceMs: Date.now() - 86400e3 }), catalogId);
  } catch(e) {}
  /* seed: other facts in every run's tier 1 probe, so a provider that caches prompts cannot answer from an earlier one */
  return { ...exploreOrderOf({ served, platformsOf: id => availability?.byModel.get(id)?.platforms ?? [], rateOf }), seed: Date.now() };
};

const tierOf = id => modelStrength(id, availability?.byModel.get(id)?.intelligence).tier;

/** Rainbow gradient colors for model strength: purple (strongest) through red (weakest). */
const STRENGTH_COLORS = [
  "#8b5cf6", // violet (tier 0)
  "#a855f7", // purple
  "#d946ef", // fuchsia
  "#ec4899", // pink
  "#f43f5e", // rose
  "#ef4444", // red
  "#f97316", // orange
  "#eab308", // yellow
  "#84cc16", // lime
  "#22c55e", // green (tier 9)
];

/** ANSI color for a model's strength tier. */
const bold = s => `\x1b[1m${s}\x1b[22m`;
const oneLine = (s, n = 90) =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n);

function strengthColor(tier) {
  const clamped = Math.max(0, Math.min(9, tier));
  return STRENGTH_COLORS[clamped];
}

/** The model names in `known` matching glob `pattern`, in `known`'s order. */
function modelsForGlob(pattern, known) {
  const re = modelGlobRe(pattern);
  return (known ?? []).filter(m => re.test(m) && !unavailableModels.has(m) && !availability?.byModel.get(m)?.blocked && inKeyScope(m));
}

/* what the gateway limits right now (lib/gateway/availability.js), loaded by /model and /gateway; null without a dashboard session */
let availability = null;
let keysSort = "use"; /* order of /gateway keys, changed by sort:NAME */
let unavailableModels = new Set(); /* names the endpoint lists as unavailable (no key, disabled): hidden, not selectable */
let gatewayRef = null;

/* the standby model (lib/failover/standby.js): probed and warm, ready to take over or to run a sub-agent */
const standby = { on: false, id: null, name: "", state: "off", ms: 0, toolOk: false, servedBy: "", error: "", at: 0, busy: false, pinned: null, bad: new Map(), switchedAt: 0 };
const STANDBY_TTL_MS = 10 * 60_000;

/* the gateway keys the model selection is restricted to (/model key:ID,key:ID): their ids and the catalog ids they reach, null models = no restriction */
const keyScope = { ids: [], models: null };
let keyIdsCache = [];
/* the models /model a,b,c restricts the choice to (what /model next, /model skip, the standby and the failover pick from), null = no restriction */
const modelScope = { names: [], set: null };
/* the usable models of the last /model explore sweep, best rated first: /model sweep restricts the choice to them */
let lastSweep = [];
/* the key selection alone: a sweep of /model explore ignores the model list, it is how the list is found */
const inKeysOnly = id => !keyScope.models || keyScope.models.has(id);
const inKeyScope = id => (!keyScope.models || keyScope.models.has(id)) && (!modelScope.set || modelScope.set.has(id));

/* the async exploration of the gateway's READY models (lib/gateway/exploration.js), started by /model health */
let exploration = null;

/* the rating of every gateway model (lib/gateway/rating.js): what the model is, how it did in real requests and in the
   exploration, and its state now; the lists and the pick of the next model sort by it, best first */
let ratings = null;

/** the catalog id a model name from a route belongs to (a route names the provider row: kilo/nvidia/x:free) */
function catalogId(name) {
  const ids = (gatewayRef?.modelsCached() ?? []).map(m => m.id);
  if(!name || ids.includes(name)) return name;
  return ids.find(n => name.includes(`/${n}`)) ?? ids.find(n => String(name).split("/").pop().startsWith(n)) ?? name;
}

/**
 * context window and monthly token budget of a model id (the catalog; the gateway's budget rows, matched by model id or
 * by the group id of the display name). Both are indexed once per snapshot of the gateway's lists: a rating asks for
 * this hundreds of times in a sort, and the group id is a regex.
 */
const infoIndex = new WeakMap();

function ratingInputs(id) {
  const e = availability?.byModel.get(id);
  const i = modelInfo(id, gatewayRef);
  return {
    intelligence: e?.intelligence ?? null,
    tier: modelStrength(id).tier,
    ctx: i.ctx,
    blocked: !!e?.blocked,
    permanent: !!e?.permanent,
    cooling: !e?.blocked && e?.until != null,
    quotaLeft: i.budget > 0 ? 1 - i.used / i.budget : null,
    headroom: modelHeadroom(e?.platforms, platformShares(gatewayRef?.state?.budget?.models)),
    toolsNeeded: true,
  };
}

/* ratings are cached until the gateway's picture or a rating event changes (or 5 s pass): lists ask for them in sorts */
const rateCache = { key: null, at: 0, ids: new Map(), providers: null };

function rateCacheFresh() {
  const key = `${availability?.at}|${ratings?.version}|${gatewayRef?.state?.budget ? 1 : 0}`;
  if(rateCache.key !== key || Date.now() - rateCache.at > 5000) Object.assign(rateCache, { key, at: Date.now(), ids: new Map(), providers: null });
  return rateCache;
}

/** the rating of a model id, null without a gateway */
function ratingOf(id) {
  if(!ratings || !gatewayRef?.enabled) return null;

  const c = rateCacheFresh();
  if(!c.ids.has(id)) c.ids.set(id, ratings.rating(id, ratingInputs(id)));
  return c.ids.get(id);
}

setRater(ratingOf);

/* a provider rates as the mean of its best three models; worked out for all providers in one pass */
setProviderRater(platform => {
  const c = rateCacheFresh();

  if(!c.providers) {
    const by = new Map();
    for(const [id, e] of availability?.byModel ?? []) {
      const r = ratingOf(id);
      if(r == null) continue;
      for(const p of e.platforms ?? []) (by.get(p) ?? by.set(p, []).get(p)).push(r);
    }
    c.providers = new Map(
      [...by].map(([p, rs]) => {
        const top = rs.sort((a, b) => b - a).slice(0, 3);
        return [p, Math.round(top.reduce((a, b) => a + b, 0) / top.length)];
      }),
    );
  }

  return c.providers.get(platform) ?? null;
});
let takeoverHook = null; /* set by main(): { hold(messages) } */
let standbyHook = null; /* set by main(): { switchTo(id) } */
const standbyReady = () => standby.on && standby.state === "ready" && standby.id; /* main()'s gateway, for the helpers outside it */

/** runs fn on fresh availability data of the gateway (needs a dashboard session) */
async function withAvailability(fn) {
  if(!gatewayRef?.hasLimits) return "(limits need a dashboard session: /gateway login)";
  availability = await loadAvailability(gatewayRef);
  return fn(availability);
}

/** the providers behind a model id: the gateway's platforms (a unified id may have several), else the owner it names */
function providerText(m, avail) {
  const p = avail?.byModel.get(m.name)?.platforms ?? [];
  if(p.length) return p.length > 2 ? `${p.slice(0, 2).join(",")}+${p.length - 2}` : p.join(",");
  return m.ownedBy && m.ownedBy !== "freellmapi" ? m.ownedBy : m.provider || "-";
}

/** Returns all available models with metadata, filtering out skipped ones. */
/* the same inputs give the same list for 1.5 s: it costs about 100 ms and is asked for by every pane draw and failover check */
const skippedSig = () => [...skippedModels].map(([k, v]) => `${k}:${v.until}`).join();
const filteredMemo = memoTtl(
  (...args) => getFilteredModelsNow(...args),
  (known, remote, avail = availability) => [known, remote, avail, skippedSig(), keyScope.models, modelScope.set],
  1500,
);
const getFilteredModels = (...args) => timed("getFilteredModels", () => filteredMemo(...args).slice());
function getFilteredModelsNow(known, remote, avail = availability) {
  const now = Date.now();
  const models = [];

  if(remote) {
    for(const m of remote) {
      const skipped = skippedModels.get(m.name);
      if(skipped && skipped.until > now) continue;
      if(!inKeyScope(m.name)) continue;
      const strength = modelStrength(m.name, avail?.byModel.get(m.name)?.intelligence);
      models.push({
        name: m.name,
        displayName: m.displayName || "",
        provider: providerText(m, avail),
        available: m.available !== false,
        status: m.status,
        tools: m.tools,
        limited: avail?.byModel.get(m.name),
        strength: strength.tier,
        strengthLabel: strength.label,
        inputTokens: m.inputTokenLimit,
        outputTokens: m.outputTokenLimit,
        skipped: skipped ? true : false,
        skipUntil: skipped ? skipped.until : null,
      });
    }
  } else if(known) {
    for(const name of known) {
      const skipped = skippedModels.get(name);
      if(skipped && skipped.until > now) continue;
      const strength = modelStrength(name);
      models.push({
        name,
        displayName: "",
        provider: "ollama",
        available: true,
        strength: strength.tier,
        strengthLabel: strength.label,
        inputTokens: null,
        outputTokens: null,
        skipped: skipped ? true : false,
        skipUntil: skipped ? skipped.until : null,
      });
    }
  }

  /* best rating first (gateway models), else strongest first; then by name. The rating is looked up once per model, not
     twice per comparison: rateOf runs through the catalog and took 20 s in all of one session's 176 calls (lag.jsonl) */
  const rate = new Map(models.map(m => [m, rateOf(m.name) ?? -1]));
  return models.sort((a, b) => rate.get(b) - rate.get(a) || a.strength - b.strength || a.name.localeCompare(b.name));
}

/** Resolves a model pattern (exact, glob, or number) to a model name. */
function resolveModel(pattern, known, remote) {
  if(/^\d+$/.test(pattern)) {
    const idx = +pattern - 1;
    const models = getFilteredModels(known, remote).filter(m => m.available && !m.limited?.blocked);
    return models[idx]?.name;
  }

  if(isModelGlob(pattern)) {
    const matches = modelsForGlob(pattern, known);
    return matches[0];
  }

  // Exact match
  const models = getFilteredModels(known, remote);
  return models.find(m => m.name === pattern)?.name;
}

/** Marks a model as skipped with cooldown; `quiet`: the caller prints one line for the batch. Returns whether it was set. */
function skipModel(name, reason = "manual", ms = SKIP_COOLDOWN_MS, quiet = false) {
  /* a skip that is already longer stays, with its reason: a short Retry-After must not unskip a model that was dry for longer */
  const until = Date.now() + ms;
  if(skippedModels.get(name)?.until >= until) return false;
  skippedModels.set(name, { until, reason, since: Date.now() });
  if(!quiet) emit("failover", `${name} skipped for ${Math.ceil(ms / 60000)} min: ${reason}`, "warn");
  return true;
}

/** how long a gateway error says to stay away, in ms (Retry-After header or the body's retryAtMs, plus a
    cushion, clamped to 30s..30min), or null when it gives no time */
function retryMs(e) {
  const ms = e?.retryAfter > 0 ? e.retryAfter * 1000 : e?.retryAtMs > 0 ? e.retryAtMs - Date.now() : 0;
  return ms > 0 ? Math.min(30 * 60000, Math.max(30000, ms + 15000)) : null;
}

/** the providers named in a gateway's "all models exhausted" error (its attempt trail), [] for any other error */
function exhaustedPlatforms(error) {
  if(!isExhaustedError(error)) return [];
  const trail = /Attempt trail:([^]*?)(?:\. Last error|$)/.exec(error)?.[1] ?? "";
  return [...new Set([...trail.matchAll(/(?:^|;)\s*([\w.-]+)\/\S+ key\d+:/g)].map(m => m[1]))];
}

/** Skips every model whose name matches `pattern` (exact or glob). Returns the
    number skipped - used by `/model skip <pattern>` to batch-skip a failing
    provider family. */
function skipModels(pattern, reason = "manual", known = null, ms = SKIP_COOLDOWN_MS) {
  const re = isModelGlob(pattern) ? modelGlobRe(pattern) : null;
  let n = 0;
  const hit = [];

  for(const name of allModelNames(known)) {
    if(re ? re.test(name) : name === pattern) {
      if(skipModel(name, reason, ms, true)) hit.push(name);
      n++;
    }
  }

  if(hit.length === 1) emit("failover", `${hit[0]} skipped for ${Math.ceil(ms / 60000)} min: ${reason}`, "warn");
  else if(hit.length > 1) emit("failover", skipSummary({ providers: [pattern], count: hit.length, ms, reason }), "warn");
  return n;
}

/** Removes a model from the skipped list, or every model matching a pattern. */
function unskipModels(pattern) {
  const re = isModelGlob(pattern) ? modelGlobRe(pattern) : null;
  let n = 0;

  for(const name of [...skippedModels.keys()]) {
    if(re ? re.test(name) : name === pattern) {
      skippedModels.delete(name);
      n++;
    }
  }
  return n;
}

/** every model name known to this session: the installed/remote list plus the
    ones already skipped (so a pattern can hit them even after they left the
    filtered list) */
function allModelNames(known = null) {
  const names = new Set(skippedModels.keys());
  for(const name of known ?? ollamaModels() ?? []) names.add(name); /* the names only: the filtered, rated list of the whole catalog is not needed for them */
  return names;
}

/** Clears expired skips. */
function cleanupSkips() {
  return releaseRecovered(skippedModels, availability);
}

/** the hop line of an automatic model switch: model names by strength tier, providers teal, times amber (lib/failover/hop-line.js) */
/** one route that failed, as a card line: provider dim, model by strength, the first sentence of the error, the reset time amber */
const routeFailure = (route, why) => routeFailureText(route, why, { piped, dim, modelName });

/** a model name in its strength colour (as in /model list); plain when piped */
const modelName = makeModelName({ piped, fgHex: (hex, text) => fgHex(hex, text), strengthColor, tierOf }); /* fgHex is a const declared below: reached lazily */
/** the provider that served `model` (the last request's platform, else the only provider the gateway lists for it), '' when not known */
const servedVia = model => {
  const last = statsRef?.last();
  if(last?.platform && (last.model === model || last.routedVia === model)) return last.platform;
  const ps = availability?.byModel.get(model)?.platforms ?? [];
  return ps.length === 1 ? ps[0] : "";
};
const hopText = hop => hopLine(hop, hopStyle({ piped, dim, fgHex: (hex, text) => fgHex(hex, text), modelName }));

/** 38;2;r;g;b text from a #rrggbb color */
const fgHex = (hex, text) =>
  `\x1b[38;2;${hex
    .slice(1)
    .match(/.{2}/g)
    .map(h => parseInt(h, 16))
    .join(";")}m${text}\x1b[0m`;

/**
 * Lines of a table that fits `width` columns: every column as wide as its widest cell up to its cap
 * (0 = no cap), column `flex` takes what is left and its cells end in an ellipsis when cut. `paint(row,
 * col, text)` colors an already padded cell.
 */
function compactTable(rows, width, flex, caps, paint) {
  const n = rows[0].length;
  const visibleLen = s => s.replace(/\x1b\[[0-9;]*m/g, "").length;
  const w = rows[0].map((_, c) => Math.min(...[caps[c] || Infinity, Math.max(...rows.map(r => visibleLen(r[c])))]));
  const fixed = w.reduce((a, x, c) => a + (c === flex ? 0 : x), 0) + (n - 1);
  w[flex] = Math.max(10, Math.min(w[flex], width - fixed));

  return rows.map((row, r) =>
    row
      .map((cell, c) => {
        const vis = cell.replace(/\x1b\[[0-9;]*m/g, "");
        const t = vis.length > w[c] ? `${vis.slice(0, w[c] - 1)}…` : cell;
        return c === n - 1 ? paint(r, c, t) : paint(r, c, t.padEnd(w[c]));
      })
      .join(" ")
      .trimEnd(),
  );
}

/* Tab completion of a slash command's arguments (ChatREPL.argCompleter): the words a command takes, not file names.
   Returns the candidates, [] when the command takes no more words, null to leave the word to the file completion. */
let modelNamesCache = null; /* names of /model list or the Ollama host, for the ones the gateway does not catalog */

/** model names that can be chosen now: the gateway's ready models, else what /model last listed, else the Ollama host */
function completionModels() {
  if(gatewayRef?.enabled)
    return gatewayRef
      .modelsCached()
      .filter(m => (m.execution_status ?? "ready") === "ready" && !availability?.byModel.get(m.id)?.blocked && inKeyScope(m.id))
      .map(m => m.id);
  if(modelNamesCache) return modelNamesCache;
  return completionOllama ? (ollamaModelsCache ??= ollamaModels() ?? []) : [];
}
let completionOllama = false;
let ollamaModelsCache = null;

function completeArgs(cmd, args, word) {
  const n = args.length;
  const MODE_NAMES = MODES;
  const onoff = ["on", "off"];
  const kinds = KINDS;

  switch (cmd) {
    case "/mode":
      return n === 0 ? MODE_NAMES : [];
    case "/verbose":
    case "/stream":
    case "/mouse":
      return n === 0 ? onoff : [];
    case "/usage":
      /* which key regains quota in the next days; day is the default granularity, week a 7-day matrix, month scrolled-back */
      return n === 0 ? ["day", "week", "month", "stats", "history"] : [];
    case "/proxy":
      if(n === 0) return ["on", "off", "auto", "probe", "exit", "keyless"];
      return n === 1 && args[0] === "keyless" ? ["apply", "clear", "fix"] : n === 1 && args[0] === "auto" ? ["on", "off"] : [];
    case "/split":
      return n === 0 ? ["diff", "git", "status", "net", "quota", "context", "off"] : [];
    case "/provider":
      return n === 0 ? ["ollama", "gemini", "openai", "freellm", "bridge"] : [];
    case "/fallback":
      return n === 0 ? ["off", ...completionModels()] : [];
    case "/model":
      if(n === 0) {
        if(gatewayRef?.dashboard && !keyIdsCache.length)
          loadKeyData(gatewayRef)
            .then(d => (keyIdsCache = d.keys.map(k => k.id)))
            .catch(() => {});
        return ["when", "list", "health", "next", "skip", "unskip", "key:off", ...keyIdsCache.map(id => `key:${id}`), ...completionModels()];
      }
      if(n === 1 && args[0] === "list") return ["all"];
      if(n === 1 && (args[0] === "skip" || args[0] === "unskip")) return completionModels();
      if(n === 1 && args[0] === "when") return completionModels();
      return [];
    case "/route":
      if(n === 0) return ["list", ...ROUTE_AXES.map(a => a[0]), "auto", "profile", "new", ...completionModels()];
      return [];
    case "/standby":
      return n === 0 ? ["on", "off", "probe", "switch", "auto", ...completionModels()] : [];
    case "/bounded":
      return n === 0 ? ["on", "off", "auto"] : [];
    case "/agents":
      if(n === 0) return ["list", "show"];
      if(n === 1 && args[0] === "list") return ["running", "done", "failed"];
      if(n === 1 && args[0] === "show") return bgAgents.list().map(r => r.id);
      return [];
    case "/delegate":
      if(n === 0) return ["on", "off", "add", "remove", "pin", "ban", "unban", "good", "bad", "forget"];
      if(n === 1 && ["add", "remove", "ban", "unban", "good", "bad"].includes(args[0])) return completionModels();
      if(n === 1 && args[0] === "pin") return kinds;
      if(n === 2 && args[0] === "pin") return completionModels();
      if(n >= 2 && (args[0] === "add" || args[0] === "good" || args[0] === "bad")) return kinds;
      return [];
    case "/config":
      if(n === 0) return ["set", "unset"];
      if(n === 1) return Object.keys(SETTINGS);
      if(n === 2 && args[0] === "set") {
        const type = SETTINGS[args[1]];
        if(args[1] === "mode") return MODE_NAMES;
        if(args[1] === "provider") return ["ollama", "gemini", "openai", "freellm", "bridge"];
        if(type === "boolean") return ["true", "false"];
      }
      return [];
    case "/skill":
      if(n === 0) return ["off", "loaded", ...listSkills().map(sk => sk.name)];
      if(n === 1 && args[0] === "off") return listSkills().map(sk => sk.name);
      return [];
    case "/gateway":
      if(n === 0) return ["can", "usage", "status", "providers", "keys", "forecast", "quota", "limits", "limited", "models", "login"];
      if(n >= 1 && args[0] === "providers") return ["sort:rating", "sort:use"];
      if(n >= 1 && args[0] === "keys") return ["all", "sort:use", "sort:requests", "sort:quota", "sort:ok", "sort:status", "sort:provider", "sort:id"];
      if(n === 1 && ["quota", "limits", "limited", "models"].includes(args[0])) return completionModels();
      return [];
    case "/system":
      if(n === 0) return ["default", "file", "off"];
      return n === 1 && args[0] === "file" ? null : [];
    case "/remote-control":
    case "/listen":
      return n === 0 && !/^[/.~]/.test(word) ? ["off"] : null;
    case "/help":
      return n === 0 ? HELP_TEXT.match(/^\/[a-z-]+/gm).map(c => c.slice(1)) : [];
    case "/brief":
      return n === 0 ? ["refresh", "show", "save", "explore"] : [];
    case "/handoff-model":
      return n === 0 ? ["default", ...localOllamaModels()] : [];
    case "/handoff":
      return word.startsWith("-") ? ["--local", "--size", "--replace"] : [];
    case "/view":
      return n === 0 ? panels.map((_, i) => String(i + 1)) : [];
    case "/queue":
      return n === 0 ? ["list", "clear", "drop", "flush", "pick"] : [];
    case "/compact":
    case "/quota":
    case "/last":
    case "/requests":
    case "/sessions":
      return n === 0 ? ["list", "prune"] : [];
    case "/theme":
      return n === 0 ? ["list", "reset"] : [];
    case "/env":
      return n === 0 ? ["forget"] : [];
    case "/restart":
      return n === 0 ? ["force"] : [];
    case "/rename":
    case "/undo":
    case "/diff":
    case "/status":
    case "/usage":
    case "/tools":
    case "/about":
    case "/uptime":
    case "/reset":
    case "/clear":
    case "/stop":
    case "/exit":
    case "/quit":
    case "/files":
    case "/triage":
      if(args[n - 1] === "--sort") return ["edits", "-edits", "score"];
      return n === 0
        ? ["here", "handoff", "--min-edits", "--max-edits", "--sort", "--family", "--model", "--session", "--since"]
        : ["--min-edits", "--max-edits", "--sort", "--family", "--model", "--session", "--since", "--incidents"];
    case "/context":
      return n === 0 ? ["show", "save", "copy", "all", "tools", "usage"] : [];
    case "/log":
      return n === 0 ? ["tools"] : [];
    case "/export":
      return [];
    default:
      return null; /* /cd, /run, /each, /js, an unknown command: file names */
  }
}

/** Shows the model list with strength coloring and skip status. */
async function showModelList(remote, known, provider, showAll = false) {
  if(gatewayRef?.hasLimits) availability = await loadAvailability(gatewayRef).catch(() => availability);
  const released = cleanupSkips();
  if(released.length) console.log(dim(`the gateway says ${released.length} skipped model(s) are usable again, skip ended: ${released.join(", ")}`));
  const all = getFilteredModels(known, remote);
  const models = all.filter(m => m.available && !m.limited?.blocked);
  const hidden = all.filter(m => !m.available && !m.limited?.blocked);
  const limited = all.filter(m => m.limited?.blocked).sort((a, b) => (a.limited.until ?? Infinity) - (b.limited.until ?? Infinity) || a.name.localeCompare(b.name));

  if(!models.length) {
    return console.log(note("no models available", "warn"));
  }

  console.log(
    `Models for ${provider} (${models.length} available${limited.length ? `, ${limited.length} limited` : ""}${hidden.length ? `, ${hidden.length} ${showAll ? "without key or disabled" : "hidden: /model list all"}` : ""}):`,
  );

  /* one line per model: a column is as wide as its longest cell (up to its cap), the name takes what is left,
     so a window of 80 columns or more never wraps */
  const width = listWidth();
  const hasCaps = models.some(m => m.inputTokens || m.outputTokens) && width >= 100;
  const mark = m => (m.skipped ? `⏸ ${Math.ceil((m.skipUntil - Date.now()) / 60000)}m` : m.available ? "✓" : "✗");
  const caps = m => [m.inputTokens && `${m.inputTokens} in`, m.outputTokens && `${m.outputTokens} out`].filter(Boolean).join(" ");

  /* the name column is as wide as 90% of the names need (at least 18, at most 34): a few very long ids are cut, not the whole column widened */
  const lens = models.map(m => m.name.length).sort((a, b) => a - b);
  const nameWidth = Math.max(18, Math.min(34, lens[Math.floor(lens.length * 0.9)] ?? 18));

  /* what is left of the monthly token budget, in percent; null when the gateway knows no cap */
  const leftPct = m => {
    const i = modelInfo(m.name, gatewayRef);
    return i?.budget > 0 ? Math.max(0, Math.round(100 * (1 - (i.used ?? 0) / i.budget))) : null;
  };
  const capCache = loadModalities();
  const capsOf = m => capabilitiesOf(capCache, m.name).join(" ");
  const anyCaps = models.some(m => capsOf(m));
  const anyQuota = models.some(m => leftPct(m) !== null);
  /* green plenty, yellow less, orange little, red (nearly) depleted */
  const leftColor = p => (p > 60 ? OK : p > 30 ? WARN : p > 10 ? SPENT : ERROR);

  /* narrow windows lose columns, strength first, then the provider; the name and the mark stay */
  const spec = [
    ["#", m => 0, 4, true],
    ["name", m => m.name, nameWidth, true],
    ["provider", m => m.provider, 28, width >= 56],
    ["rate", m => (rateOf(m.name) != null ? String(rateOf(m.name)) : "-"), 5, width >= 64 && !!gatewayRef?.enabled],
    ["strength", m => m.strengthLabel, 8, width >= 72],
    /* two trailing blanks in the header make the column two cells wider than its title: room before the next one */
    ["quota  ", m => (leftPct(m) !== null ? `${leftPct(m)}%` : "-"), 7, anyQuota && width >= 78],
    ["capabilities  ", capsOf, 29, anyCaps && width >= 96],
    ["probe", m => probeBrief(exploration, m.name), 30, !!exploration?.any && width >= 84],
    ["limits", caps, 16, hasCaps],
    ["", mark, 8, true],
  ].filter(c => c[3]);

  const idx = spec.findIndex(c => c[0] === "name");
  const lines = compactTable(
    [spec.map(c => c[0]), ...models.map((m, i) => spec.map(c => (c[0] === "#" ? String(i + 1) : c[1](m))))],
    width,
    idx,
    spec.map(c => c[2]),
    (r, c, text) =>
      r === 0
        ? `\x1b[1m${text}\x1b[0m`
        : c === idx
          ? fgHex(strengthColor(models[r - 1].strength), text)
          : spec[c][0] === "#" || spec[c][0] === "provider"
            ? dim(text)
            : spec[c][0] === "quota  "
              ? leftPct(models[r - 1]) === null
                ? dim(text)
                : fgHex(leftColor(leftPct(models[r - 1])), text)
              : spec[c][0] === "capabilities  "
                ? fgHex(CYAN, text)
                : text,
  );
  for(const l of lines) console.log(l);

  if(limited.length) {
    const now = availability.at;
    console.log(`\n${waveNote(`${limited.length} limited right now, not selectable until they recover`)}`);
    const wide = width >= 70;
    const rows = limited.map(m => [m.name, ...(wide ? [m.provider] : []), kindsText(m.limited), backText(m.limited, now)]);
    for(const l of compactTable([["name", ...(wide ? ["provider"] : []), "limit", "back"], ...rows], width, 0, [0, ...(wide ? [14] : []), 13, 18], (r, c, text) =>
      r === 0 ? `\x1b[1m${text}\x1b[0m` : c === 0 ? dim(text) : text,
    ))
      console.log(l);
  }

  /* skipped here: getFilteredModels leaves them out of the list above, so they would just vanish */
  const mine = [...skippedModels].filter(([, k]) => k.until > Date.now());
  if(mine.length) {
    console.log(`\n${waveNote(`${mine.length} skipped in this session, not selectable until the skip ends (/model unskip <name>)`)}`);
    for(const l of compactTable(
      [
        ["name", "why", "back"],
        ...mine
          .sort((a, b) => a[1].until - b[1].until)
          .slice(0, 12)
          .map(([n, k]) => [n, k.reason, untilText(k.until)]),
      ],
      width,
      0,
      [0, 24, 18],
      (r, c, text) => (r === 0 ? `\x1b[1m${text}\x1b[0m` : dim(text)),
    ))
      console.log(l);
  }

  if(showAll && hidden.length) {
    console.log(`\n${waveNote(`${hidden.length} without a key or disabled in the gateway, not selectable`)}`);
    const wide = width >= 56;
    for(const l of compactTable([["name", ...(wide ? ["provider"] : [])], ...hidden.map(m => [m.name, ...(wide ? [m.provider] : [])])], width, 0, [0, 14], (r, c, text) =>
      r === 0 ? `\x1b[1m${text}\x1b[0m` : dim(text),
    ))
      console.log(l);
  }

  console.log("\nUsage: /model <number|name|pattern|skip|unskip>  (list all: also the unavailable ones)");
}

/** --name, else the model name; made unique among the live sessions (name, name-2, ...). */
function sessionName(opts) {
  const base = opts.name ?? opts.model;
  const taken = new Set(
    listSessions()
      .filter(s => s.pid !== getpid())
      .map(s => s.name),
  );
  let name = base;
  for(let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

/** One line telling which `think` value the client will send for its model, and why. */
async function thinkNote(client) {
  const mode = client.think;
  /* asked once: a lookup that times out is not cached, a second question would wait again */
  const can = mode === "detect" ? await client.canThink() : undefined;
  const value = mode === "detect" ? can : mode;
  const why = mode === "detect" ? (can ? "model has the thinking capability" : "model has no thinking capability") : `--think ${mode}`;
  return `(think: ${mode === "auto" ? "not sent" : value} - ${why})`;
}

/**
 * the three status rows of the TUI, cols wide
 *
 *   ───────────────────────────── (gradient)
 *    edits  ~/src/x          qwen3-coder via Cerebras        ctx ███····· 34% 44k/128k
 *   last 1.2k+300 · session 5 req 20k tok · req/min ██·· 3/10 · ... · Shift-Tab mode
 */
const statusLines = (...args) => timed("statusLines", () => statusLinesNow(...args));
function statusLinesNow(opts, stats, messages, ctxWindow, busy, gateway, remote, cols, queued = 0) {
  const t = stats.totals();
  const last = stats.last();
  const effective = last && !last.error ? routeName(last) : null;
  const routedVia = last?.routedVia ?? last?.model ?? null;
  const dimmed = s => `\x1b[2m${s}\x1b[22m`;
  const tc = s => `\x1b[38;2;45;212;191m${s}\x1b[39m`;
  const fileFg = file;
  const lime = s => `\x1b[38;2;163;230;53m${s}\x1b[39m`;

  const left = `${modeBadge(opts.mode, MODE_COLOR[opts.mode])} ${tc("⌂")} ${fileFg(shortPath(realpath(opts.root)[0] ?? opts.root, Math.max(12, Math.floor(cols / 4))))}${ui.verbose ? " \x1b[38;5;124m◉ verbose\x1b[0m" : ""}${remote ? ` ${tc("⇄")} \x1b[36m${remote}\x1b[0m` : ""}`;
  const center = effective
    ? `${lime("◆")} \x1b[1m${effective}\x1b[22m${routedVia && routedVia !== effective ? dimmed(` → ${routedVia}`) : ""}${last.provider ? dimmed(` via ${last.provider}`) : ""}${effective !== opts.model && !effective.endsWith(opts.model) ? dimmed(` (asked ${opts.model})`) : ""}`
    : `${lime("◇")} ${gateway?.enabled && !gateway.isBridge ? `${opts.model}${(prov => (prov === "-" || /^auto(:|$)/.test(opts.model) ? "" : dimmed(` via ${prov}`)))(providerText({ name: opts.model }, availability))}` : `${opts.label ?? opts.provider}/${opts.model}`}${dimmed(" (no reply yet)")}`;

  /* context in use after the last reply: its prompt plus its answer, else a chars/4 estimate */
  const used = last?.usage ? (last.usage.prompt ?? 0) + (last.usage.completion ?? 0) : Math.round(totalChars(messages ?? []) / 4);
  const right = ctxWindow
    ? `${tc("▤")} ctx ${meter(used / ctxWindow, 8)} ${Math.round((100 * used) / ctxWindow)}% ${dimmed(`${fmtNum(used)}/${fmtNum(ctxWindow)}`)}`
    : `ctx ${last?.usage ? "" : "~"}${fmtNum(used)} tok${dimmed(" (window ?)")}`;

  const two = [];
  if(last?.usage)
    two.push(
      `${tc("↯")} ${fmtNum(last.usage.prompt)}+${fmtNum(last.usage.completion)}${last.usage.reasoning ? ` (${fmtNum(last.usage.reasoning)} reasoning)` : ""}${last.usage.cached ? ` ${fmtNum(last.usage.cached)} cached` : ""}`,
    );
  /* the last error shows for a minute and a half, then only a count of the failures stays */
  if(last?.error && Date.now() - (last.at ?? 0) < 90e3) two.push(`\x1b[31m✗ last failed: ${last.error.slice(0, 60)}\x1b[39m`);
  else if(t.failed) two.push(dimmed(`✗ ${t.failed} failed`));
  two.push(`${tc("Σ")} ${t.requests} req ${fmtNum(t.total)} tok`);

  /* the quota of the routed model as one segment: the month budget and the limit this pace hits first */
  const q = gateway?.modelQuota(last ?? routeMeta());
  const wins = q ? paceWindows(q, recentRate(stats.records)) : [];
  if(wins.length) {
    /* the month budget on the upper half in violet; the limit this pace hits first (else the fullest other one) on the lower half in orange, tags rpm rpd tpm mo */
    const month = wins.find(w => w.tag === "mo");
    const other = wins.filter(w => w !== month)[0];
    const [top, low] = month ? [month, other] : [wins[0], wins[1]];
    const VIOLET = [167, 139, 250];
    const ORANGE = [251, 146, 60];
    const paint = (rgb, s) => `\x1b[38;2;${rgb.join(";")}m${s}\x1b[39m`;
    const pc = w => `${w.tag} ${Math.round(100 * w.f)}%${w.hit ? ` ⏱${spanShort(w.ttxMs)}` : ""}`;

    two.push(`${tc("◔")} ${dualMeter(Math.min(top.f, 1), Math.min(low?.f ?? 0, 1), 8, VIOLET, ORANGE)} ${paint(VIOLET, pc(top))}${low ? ` ${paint(ORANGE, pc(low))}` : ""}`);
  } else if(gateway?.enabled) two.push(dimmed(`${tc("◔")} quota unknown`));

  if(last?.rateLimit) two.push(`gw ${last.rateLimit.remaining}/${last.rateLimit.limit}/min`);
  if(proxyInfo.settings?.active) {
    const o = proxyInfo.probe?.overhead;
    two.push(
      `${tc("⇆")} proxy${lastExit ? ` exit ${lastExit.ip}` : ""} ${proxyInfo.measuring ? "measuring…" : o == null ? "on" : `${o > 1000 ? "\x1b[33m" : ""}${signedMs(o)}\x1b[39m`}${last && last.proxied === false ? " (last direct)" : ""}`,
    );
  }
  if(standby.on)
    two.push(
      standby.state === "ready"
        ? `${tc("⏻")} standby ${standby.id} ✓ ${fmtMs(standby.ms)}${standby.toolOk ? "" : " (no tools)"}`
        : standby.state === "probing"
          ? `${tc("⏻")} standby probing…`
          : `\x1b[33m⏻ standby ${standby.state}\x1b[39m`,
    );
  const health = gateway?.enabled ? routingHealth({ skips: skippedModels.values(), av: availability }) : null;
  if(health) two.push(`\x1b[${health.level === "bad" ? 31 : 33}m⚠ ${health.text}\x1b[39m`);
  if(keyScope.models) two.push(`${tc("⚿")} keys ${keyScope.ids.join(",")}`);
  if(modelScope.set) two.push(`${tc("📋")} ${modelScope.names.length} models`);
  if(exploration?.pending.size) two.push(`\x1b[36m⌕ ${exploration.done}/${exploration.total}\x1b[39m`);
  else if(exploration) {
    /* the verified models that are usable right now, as the last live check saw them */
    const live = exploration.liveSummary();
    if(live.verified) two.push(`\x1b[2m⌕ ${live.usable}/${live.verified} live\x1b[22m`);
  }
  if(last?.fallbacks) two.push(`\x1b[33m⚑ ${last.fallbacks} fallback${last.fallbacks > 1 ? "s" : ""}\x1b[39m`);
  if(queued) two.push(`\x1b[33m⏳ ${queued} queued\x1b[39m`);
  two.push(busy ? dimmed(`${lime("⎋")} Esc cancels · ^X^S sends now`) : dimmed(`${lime("⇧⇥")} mode · ${lime("^O")} verbose · ${lime("/help")}`));

  return [gradientRule(cols), statusBar([left, center, right], cols - 1), two.join(dimmed(" │ "))];
}

/**
 * /sessions and --sessions: the saved sessions, newest first, or `prune [DAYS]` to delete
 * the ones not used for DAYS (30). Running sessions are kept: `ownKey` and what listSessions() knows.
 */
function sessionsCommand(args, ownKey) {
  const keep = new Set(ownKey ? [ownKey] : []);
  for(const s of listSessions()) {
    keep.add(s.name);
    if(s.root) keep.add(sessionKey({ root: s.root }));
  }

  if(args[0] === "prune") {
    const days = +args[1] || 30;
    const gone = pruneSessions({ days, keep });
    return gone.length ? `deleted ${gone.length} session${gone.length > 1 ? "s" : ""} not used for ${days} days: ${gone.join(", ")}` : `(no session older than ${days} days)`;
  }

  const rows = listSavedSessions();
  if(!rows.length) return "(no saved sessions)";

  const home = getenv("HOME") ?? "";
  const now = Date.now();
  const short = (t, n) => (t && t.length > n ? `${t.slice(0, n - 1)}…` : (t ?? ""));
  return (
    formatTable([
      ["key", "age", "msgs", "model", "project", "title"],
      ...rows.map(r => [
        r.key + (keep.has(r.key) ? " *" : ""),
        ageText(now - r.at),
        r.messages ?? "-",
        short(r.model, 28) || "-",
        short((r.root ?? "").replace(home, "~"), 36) || "-",
        short(r.title, 40) || "-",
      ]),
    ]) + "\n(* = running)"
  );
}

async function main() {
  const opts = parseArgs(scriptArgs.slice(1));

  if(opts.shellUi) {
    shellUi = new ShellUi();
    startShellUi(shellUi, opts.shellUi);
    console.log(`shell view: http://127.0.0.1:${opts.shellUi}/`);
  }
  /* the session name now: the debug logs carry it; the cache key below only follows an explicit --name */
  const givenName = opts.name;

  if(opts.listSessions || opts.pruneSessions !== undefined) {
    console.log(sessionsCommand(opts.pruneSessions !== undefined ? ["prune", String(opts.pruneSessions)] : [], null));
    exit(0);
  }

  /* the session's key and what it remembered: its settings come back unless the command line named them */
  adoptLegacySession(opts);
  const cacheKey = sessionKey({ ...opts, name: givenName });
  const savedState = loadSessionState(cacheKey);
  const restored = applySettings(opts, savedState.settings, opts.given).filter(k => k !== "verbose" && k !== "paneFrac"); /* verbose is the UI's: below, paneFrac is applied when the TUI starts */

  /* per-session scratchpad under /tmp/phalanx-<uid>/<encoded-root>/<session-id>/scratchpad */
  const launchRoot = realpath(opts.root)[0] ?? opts.root;
  const sessionId = cacheKey;
  scratchPadDir = scratchDir({ root: launchRoot, sessionId });
  SCRATCH_NOTE = `\nscratch files (throwaway scripts, probes, generated media) go in ${scratchPadDir} — never the project root and never bare /tmp.`;
  await ensureScratchDir({ root: launchRoot, sessionId });

  /* the environment the provider needs: what the shell lacks comes from the session's record (a set variable wins) */
  const envNames = relevantEnv(opts);
  const envRestored = restoreEnv(readEnvRecord(cacheKey), envNames);
  if(opts.label === "freellm" && envRestored.length) {
    if(getenv("FREELLMAPI_URL")) opts.baseUrl = getenv("FREELLMAPI_URL");
    if(getenv("FREELLMAPI_KEY")) opts.apiKeyEnv = "FREELLMAPI_KEY";
  }

  /* the working directory: a plain start works where it was launched (--root wins; only --resume goes on where the session was), and the chain of directories is kept */
  const realRoot = d => realpath(d)[0] ?? d;
  const launchDir = realRoot(opts.root);

  const startRoot = savedState.startRoot ?? launchDir;
  /* the state of this conversation (lib/agent/agent.js, doc/J1-STATE.md) */
  const agent = new Agent();
  agent.rootsList = savedState.roots ?? (savedState.root ? addRoot([], savedState.root, "start", savedState.updatedAt) : []);
  const nowRoot = realRoot(opts.root);
  if(!agent.rootsList.length) agent.rootsList = addRoot(agent.rootsList, nowRoot, "start");
  else agent.rootsList = addRoot(agent.rootsList, nowRoot, opts.given.has("root") ? "--root" : "start");

  if(savedState.settings?.verbose !== undefined && !opts.given.has("verbose") && savedState.settings.verbose !== ui.verbose) {
    ui.verbose = savedState.settings.verbose;
    restored.push("verbose");
  }

  for(const m of savedState.skippedModels ?? []) if(m.until > Date.now()) skippedModels.set(m.name, { until: m.until, reason: m.reason });

  /* the name too, unless another session runs under it now */
  if(!givenName && savedState.name && !listSessions().some(s => s.name === savedState.name && s.pid !== getpid())) opts.name = savedState.name;
  opts.name ??= funnyName(listSessions().map(s => s.name));
  setLogName(opts.name);
  completionOllama = opts.provider === "ollama";
  initHarness(opts.root);
  snapshotHarness();

  /* --provider bridge: run examples/chat-bridge ourselves and talk to it
     as an OpenAI endpoint (everything below sees provider 'openai') */
  let bridgeProc = null;
  if(opts.provider === "bridge") {
    try {
      bridgeProc = await startBridge({ scriptPath: scriptArgs[0], cdpHost: opts.cdpHost, cdpPort: opts.cdpPort, allowPaid: opts.allowPaid });
    } catch(e) {
      PrintError(e);
      exit(1);
    }

    opts.provider = "openai";
    opts.label = "bridge";
    opts.baseUrl = bridgeProc.url;
    opts.apiKey = "bridge";
    opts.streamUsage = false; // the bridge emulates OpenAI, extra fields are not checked there
  }

  let client;
  try {
    client = opts.provider === "gemini" ? new GeminiClient(opts) : opts.provider === "openai" ? new OpenAIClient(opts) : new OllamaClient(opts);
  } catch(e) {
    PrintError(e);
    exit(1);
  }

  /* every request's route and tokens, for /usage, /last and the status line */
  agent.stats = statsRef = new UsageStats();
  paneAgent = agent;
  paneOpts = opts;
  /* context window of the model that answered last, for the status line */

  if("onPhase" in client) client.onPhase = (name, meta) => setPhase(name, { meta });
  watchNet(client, "main");

  if("onMeta" in client)
    client.onMeta = meta => {
      meta.proxied = proxied(proxyInfo.settings, meta.platform);
      meta.attempt = usageAttempt;
      meta.costEst = meta.usage?.cost == null ? estimateCost(opts.label ?? opts.provider, meta.model, meta.usage) : undefined;
      /* the hops that ran out before this answer: the client's own picks (standby, /model skip) leave them alone for a while */
      const spentHops = spentModels(meta.trail, meta.routedVia).filter(m => skipModel(m, "ran out in the gateway chain", TRAIL_SKIP_MS, true));
      if(spentHops.length === 1) emit("failover", `${spentHops[0]} skipped for ${Math.ceil(TRAIL_SKIP_MS / 60000)} min: ran out in the gateway chain`, "warn");
      else if(spentHops.length > 1) emit("failover", skipSummary({ providers: spentHops, count: spentHops.length, ms: TRAIL_SKIP_MS, reason: "ran out in the gateway chain" }), "warn");
      /* a platform whose every key ran out for one model: its models that no other platform serves go too, not one by one */
      const dry = spentPlatforms(meta.trail, meta.routedVia, p => availability?.keyCounts?.get(p) ?? 0);
      if(dry.length) {
        let gone = 0;
        for(const [m, e] of availability?.byModel ?? []) if(e.platforms?.length && e.platforms.every(p => dry.includes(p)) && skipModel(m, `every key of ${dry.join(", ")} ran out`, TRAIL_SKIP_MS, true)) gone++;
        if(gone) emit("failover", skipSummary({ providers: dry, count: gone, ms: TRAIL_SKIP_MS, reason: "every key ran out", keys: dry.reduce((n, p) => n + (availability?.keyCounts?.get(p) ?? 0), 0) }), "warn");
      }
      agent.stats.add(meta);
      logUsage(client, cacheKey, agent.stats.last());
      /* a model that mostly fails or is very slow leaves the route for a while */
      const trip = meta.model && !/^auto(:|$)/.test(meta.model) ? routeBreaker.record(meta.model, meta) : null;
      if(trip) skipModel(meta.model, trip.reason, trip.ms);
      /* a failure that no route answered (no routedVia: the gateway had nothing to try, so auto or the pinned name would take the blame
         of the whole pool) and an exception of our own code say nothing about a model: they are not rated */
      if(ratings && gatewayRef?.enabled && !(meta.error && (!meta.routedVia || isHarnessError(meta.error)))) {
        const rid = catalogId(meta.routedVia ?? meta.requested ?? opts.model);
        ratings.recordResult(rid, { ok: !meta.error, ms: meta.ms, error: meta.error });
        if(meta.error && !/rate.?limit|429|quota|cooldown|exhaust|too many|credit|limited/i.test(String(meta.error?.message ?? meta.error)))
          emit(
            "rating",
            `${rid} failed a request (${String(meta.error?.message ?? meta.error)
              .split("\n")[0]
              .slice(0, 80)}): its rating goes down, now ${rateOf(rid) ?? "-"}`,
            "warn",
          );
      }
      if(standby.on && standbyHook) standbyHook.refresh().catch(() => {});
      tui?.drawStatus();

      /* the gateway's quota counters moved, and the model that answered may have another window */
      gateway?.refresh().then(async () => {
        if(!meta.error) ctxWindowNow = agent.ctxWindow = (await gateway.effectiveContext(meta, opts.model)) ?? agent.ctxWindow;
        tui?.drawStatus();
      });
    };

  /* a freellmapi gateway answers /v1/usage: its extra queries become available */
  let gateway = null;

  /* sticky routing id; a real freellmapi (not the chat-bridge) also gets the task type, a soft bias towards stronger models for agentic turns */
  const gatewayHeaders = sid => ({ "x-session-id": sid, ...(gateway?.enabled && !gateway.isBridge ? { "x-freellm-task-type": "code" } : {}) });

  /* the gateway's upstream proxy and its measured latency; the first probe runs in the background */
  /* which providers of the gateway answer and still have models left (lib/gateway/gateway-report.js); refresh reloads the limits first */
  const probeGateway = async refresh => {
    if(gateway.isBridge) return note("a chat-bridge reports its sites: /gateway providers, /gateway limited");
    if(refresh && gateway.hasLimits) availability = await loadAvailability(gateway).catch(() => availability);
    return reportText(await gatewayReport(gateway, gateway.hasLimits ? availability : null, autoExitBackoff.state()), tui?.active ? tui.width - 6 : 100);
  };

  const loadProxy = async probe => {
    try {
      proxyInfo.settings = await proxySettings(gateway);
    } catch(e) {
      proxyInfo.settings = null;
      return;
    }

    if(probe && proxyInfo.settings.active && proxyInfo.settings.url && !proxyInfo.measuring) {
      proxyInfo.measuring = true;
      measure(proxyInfo.settings.url, { runs: 1 })
        .then(m => (proxyInfo.probe = m))
        .catch(() => {})
        .finally(() => ((proxyInfo.measuring = false), tui?.drawStatus()));
    }
  };

  /* the standby: probes the model the gateway would use next, in the background, after turns */
  const makeClient = model => {
    const c = new OpenAIClient({ ...opts, model });
    c.extraHeaders = gatewayHeaders(`${opts.sessionId ?? "phalanx"}-standby`);
    return watchNet(c, "standby");
  };

  const currentIds = () => [opts.model, agent.stats.last()?.routedVia, agent.stats.last()?.model].filter(Boolean);

  async function refreshStandby(force = false) {
    if(!standby.on || !gateway?.enabled || standby.busy) return;

    const now = Date.now();
    const lim = availability?.byModel.get(standby.id);
    const good = standby.state === "ready" && now - standby.at < STANDBY_TTL_MS && !currentIds().includes(standby.id) && !lim?.blocked;
    if(!force && good) return;

    standby.busy = true;
    standby.state = "probing";
    tui?.drawStatus();

    try {
      if(gateway.hasLimits) availability = await loadAvailability(gateway).catch(() => availability);

      for(const [id, until] of standby.bad) if(until < now) standby.bad.delete(id);

      /* the candidates in the gateway's order; one that fails its probe is set aside for 10 minutes */
      for(let attempt = 0; attempt < 3; attempt++) {
        const av = gateway.hasLimits ? availability : null;
        const exclude = [...currentIds(), ...standby.bad.keys()];

        /* nothing routed yet on auto: the gateway's first choice is what the first request will use, the standby is the one after it */
        if(!standby.pinned && !agent.stats.last()?.routedVia && /^auto(:|$)/.test(opts.model)) {
          const first = await pickNext(gateway, av, { exclude, allowed: id => inKeyScope(id) && !exploration?.spentUntil(id), rate: rateOf });
          if(first) exclude.push(first.id);
        }

        const pick = standby.pinned
          ? { id: standby.pinned, name: standby.pinned }
          : await pickNext(gateway, av, { exclude, allowed: id => inKeyScope(id) && !exploration?.spentUntil(id), rate: rateOf });

        if(!pick) {
          Object.assign(standby, { id: null, name: "", state: "none", error: "no other usable model", at: Date.now() });
          emit("standby", "no other usable model for the standby slot", "warn");
          return;
        }

        const c = makeClient(pick.id);
        const r = await probeModel(c, pick.id);
        c.destroy();

        if(r.ok) {
          Object.assign(standby, { id: pick.id, name: pick.name ?? pick.id, state: "ready", ms: r.ms, toolOk: r.toolOk, servedBy: r.servedBy ?? "", error: "", at: Date.now() });
          emit(
            "standby",
            `${pick.id} is warm in the standby slot (${r.ms} ms${r.toolOk ? ", calls tools" : ", no tool calls"}${rateOf(pick.id) != null ? `, rating ${rateOf(pick.id)}` : ""})`,
            "good",
          );
          return;
        }

        standby.bad.set(pick.id, Date.now() + STANDBY_TTL_MS);
        Object.assign(standby, { id: pick.id, name: pick.name ?? pick.id, state: "failed", error: r.error ?? "no answer", at: Date.now() });
        emit("standby", `${pick.id} failed its probe for the standby slot: ${r.error ?? "no answer"}`, "warn");
        if(standby.pinned) return;
      }
    } catch(e) {
      Object.assign(standby, { state: "failed", error: String(e.message).split("\n")[0] });
    } finally {
      standby.busy = false;
      tui?.drawStatus();
    }
  }

  siblingHook = {
    client: () => client,
    pick: (model, tried) => siblingsOf(availability, model, { exclude: [...tried], reserve: opts.requestReserve ?? 3 }).filter(s => !exploration?.spentUntil(s.id))[0] ?? null,
    switchTo: name => {
      opts.model = name;
      client.model = name;
      rememberModel();
      repl.setPromptName?.(name);
      control?.update({ model: name });
      refreshRouteQueue();
      tui?.drawStatus();
    },
  };

  standbyHook = {
    client: () => client,
    refresh: refreshStandby,
    switchTo: name => {
      opts.model = name;
      client.model = name;
      repl.setPromptName?.(name);
      control?.update({ model: name });
      standby.state = "used";
      updateCtxWindow?.();
    },
  };

  /**
   * the verbose view of the async exploration: one live panel per worker lane showing the model it is asking, each
   * request and answer, and the verdict; the panel goes on with the lane's next model and says when the lane is done
   */
  let exploreLanes = [];
  function resetExploreLanes() {
    for(const L of exploreLanes) L?.pane?.close();
    exploreLanes = [];
  }

  function exploreEvent(n, id, ev) {
    paneSoon(); /* the status pane shows the exploration progress */
    if(ev.type === "start") emit("explore", `worker ${n + 1} asks ${id} (${ev.queued} more queued)`);
    else if(ev.type === "done") {
      const r = ev.result;
      emit(
        "explore",
        r.ok
          ? `${id} is usable${quotaNote(id)}: ${fmtMs(r.latencyMs ?? r.ms)}, ${r.toolOk ? "calls tools" : "no tool calls"}${r.deep ? `, ${Math.round(r.deep.tokens / 1000)}k context ${r.deep.ok ? "ok" : r.deep.transient ? "not tested (provider busy)" : "failed"}` : ""}`
          : r.diagnosis
            ? `${id} failed, diagnosed: ${r.diagnosis.cause} - ${r.diagnosis.detail}`
            : `${id} failed: ${String(r.error ?? "no answer").slice(0, 100)}`,
        r.ok ? "good" : "warn",
      );
    }

    if(!tui?.active) return;

    const L = (exploreLanes[n] ??= { pane: null, lines: [], history: [], count: 0 });
    const title = id ? `⌕ exploration · worker ${n + 1} · ${id}` : `⌕ exploration · worker ${n + 1} · idle after ${ev.count} model${ev.count === 1 ? "" : "s"}`;

    if(ev.type === "start") L.lines = [dim(`${ev.queued} more queued`)];
    else if(ev.type === "step") {
      if(ev.kind === "ask") L.lines.push(`\x1b[33m↑ ${ev.step}:\x1b[0m ${dim(oneLine(ev.text))}`);
      else if(ev.kind === "known") L.lines.push(`${dim(`⌁ ${ev.step}:`)} ${oneLine(ev.text)}`);
      else L.lines.push(`\x1b[${ev.ok === false ? 31 : 32}m↓\x1b[0m ${oneLine(ev.text) || dim("(empty)")} ${dim(fmtMs(ev.ms))}`);
    } else if(ev.type === "done") {
      const r = ev.result;
      L.lines.push(
        r.ok
          ? `\x1b[32m✔ usable\x1b[0m ${fmtMs(r.latencyMs ?? r.ms)}${r.toolOk ? ", calls tools" : ", no tool calls"}${r.deep ? ` · ${Math.round(r.deep.tokens / 1000)}k context: ${r.deep.ok ? `3/3 facts${r.deep.tps ? `, ${r.deep.tps} tok/s` : ""}` : oneLine(r.deep.error ?? `${r.deep.recall}/3 facts`, 50)}` : ""}`
          : `\x1b[31m✗ ${oneLine(r.error, 100)}\x1b[0m`,
      );
      L.history.push(`${r.ok ? "✔" : "✗"} ${id}`);
      L.count++;
    }

    const body =
      [...(L.history.length > (ev.type === "done" ? 1 : 0) ? [dim(L.history.slice(ev.type === "done" ? -5 : -4, ev.type === "done" ? -1 : undefined).join("  "))] : []), ...L.lines.slice(-14)].join(
        "\n",
      ) || dim("starting");
    if(!L.pane) L.pane = livePanel(title, body, { type: "info", kind: 1 });
    else L.pane.update(title, body);
  }

  /**
   * the async exploration found out about a model: say so in the log when it answers, and put it in the
   * standby slot when that is empty (the probe has warmed it up already)
   */
  function explored(id, r, quiet = false) {
    if(!quiet) ratings?.recordProbe(id, { ok: r.ok, toolOk: r.toolOk, systemOk: r.systemOk, latencyMs: r.latencyMs ?? r.ms, deep: r.deep, transient: isTransientProbe(r) });
    tui?.drawStatus();
    if(!r.ok) return;

    const takeStandby = inKeyScope(id) && standby.on && !standby.busy && !standbyReady() && r.toolOk && !currentIds().includes(id) && !standby.bad.has(id);
    if(takeStandby) Object.assign(standby, { id, name: id, state: "ready", ms: r.ms, toolOk: r.toolOk, servedBy: r.servedBy ?? "", error: "", at: Date.now() });

    /* a model that answered but failed the deep context test is a failure: it shows in the verbose view only (the explore event says so) */
    const ctxLost = r.deep && !r.deep.ok && !r.deep.transient;
    if((!quiet || takeStandby) && !ctxLost)
      console.log(
        card(
          "🔎",
          `probe: ${bold(fgHex(strengthColor(tierOf(id)), id))} ${quiet ? "is usable" : "responds"} in ${fgHex(WARN, fmtMs(r.latencyMs ?? r.ms))}, ${r.toolOk ? fgHex(SHELL_STRING, "✔ calls tools") : fgHex(ERROR, "✘ no tool calls")}${r.deep ? `, ${r.deep.ok ? fgHex(CYAN, `🧬 ${Math.round(r.deep.tokens / 1000)}k context holds`) : r.deep.transient ? fgHex(WARN, `⏳ ${Math.round(r.deep.tokens / 1000)}k context not tested (provider busy)`) : fgHex(FUCHSIA, `💥 ${Math.round(r.deep.tokens / 1000)}k context lost`)}` : ""}${quiet ? "" : dim(" - warm")}${takeStandby ? `, ${fgHex(ACCENT, "now the standby")}` : ""}`,
          [],
          ACCENT,
        ),
      );
    if(takeStandby) tui?.drawStatus();

    considerTakeover(id, { ...r, ms: r.latencyMs ?? r.ms }).catch(e => console.log(note(`takeover: ${String(e.message).split("\n")[0]}`, "warn")));
  }

  /**
   * a model the exploration found may take over the running task: the running model pauses at its next step
   * (takeoverHook.hold) while the candidate gets a compacted handoff of the conversation and says what it would do;
   * if that works the user is asked, only then the model is switched. The context is never cleared.
   */
  /**
   * what is known about the models that passed their prompts, found out without prompting any of them: the gateway
   * answers a TCP connect, the usage and quota it reports (availability) say whether the model is limited, and the
   * requests of this session served by it. Models usable now go through explored() again (standby slot, takeover).
   */
  async function refreshExplored(av, { notify = true } = {}) {
    if(!exploration || !gateway?.origin) return;

    const m = /^https?:\/\/([^/:]+)(?::(\d+))?/.exec(gateway.origin);
    const port = m ? (m[2] ?? (gateway.origin.startsWith("https") ? 443 : 80)) : null;
    const reachable = m ? (await runCommand(`timeout 2 bash -c 'exec 3<>/dev/tcp/${m[1]}/${port}'`, { timeoutMs: 4000 }).catch(() => ({ status: 1 }))).status === 0 : undefined;

    const served = new Map();
    for(const r of agent.stats.records) if(!r.error && r.at) for (const n of [r.model, r.routedVia?.slice((r.platform?.length ?? -1) + 1)]) if (n) served.set(n, { at: r.at, ms: r.ms });

    const now = Date.now();
    const live = {};
    for(const [id, e] of av?.byModel ?? [])
      if(exploration.verified(id)) live[id] = { at: now, reachable, blocked: !!e.blocked, kinds: e.kinds, until: e.until ?? null, servedAt: served.get(id)?.at, servedMs: served.get(id)?.ms };

    exploration.setLive(live);
    if(notify) for(const [id, l] of Object.entries(live)) if (l.reachable !== false && !l.blocked && l.until == null) explored(id, exploration.get(id), true);
  }

  /* the live state of the verified models, every 2 minutes while the session is idle: no request to the gateway (the last availability and one TCP connect), no takeover or standby side effects */
  function watchLive() {
    setTimeout(async () => {
      try {
        if(exploration && gateway?.enabled && availability && !repl?.busy && !exploration.pending.size) {
          await refreshExplored(availability, { notify: false });
          tui?.drawStatus();
        }
      } catch(e) {
      } finally {
        watchLive();
      }
    }, 120000);
  }

  /* a client of its own per explored model, on the REPL's thread */
  /**
   * every key that profits from another exit address goes through the socks proxy by itself: the keys of keyless
   * providers (their quotas are counted per IP address) and, while it is limited per IP address, the keys of a provider with
   * several keys (they go direct again 30 minutes after the limit); other keys go direct. Needs a dashboard session and a proxy that answers; a key that has a proxy already is left alone. Switched
   * off by --no-auto-proxy, /proxy auto off and /proxy keyless clear. It does not change the exit address: /proxy exit
   * or /proxy keyless fix does.
   */
  let autoProxyBusy = false;
  let autoProxyUnreachable = null;
  const ipSeen = new Set();
  const exhaustSeen = new Set();
  const ipLimitedAt = new Map(); /* platform -> when it was last seen limited per IP address (this session) */

  async function autoProxy(why = "") {
    if(opts.noAutoProxy || autoProxyBusy || !gateway?.enabled || !gateway.hasLimits || gateway.isBridge) return;
    autoProxyBusy = true;

    try {
      const socks = /^socks/.test(proxyInfo.settings?.url ?? "") ? proxyInfo.settings.url : anonProxy();
      const keys = await gateway.api("/api/keys");
      /* a keyed provider goes direct unless it is limited per IP address (ARCHITECTURE, proxy policy): its keys come off the proxy again 30 minutes after the limit */
      for(const p of ipLimitedPlatforms(availability)) ipLimitedAt.set(p, Date.now());
      const releases = ipProxyReleases(keys, availability, socks, ipLimitedAt);
      if(releases.length) {
        const gone = await setKeyProxy(
          gateway,
          releases.map(k => k.id),
          "",
        );
        const ok = gone.filter(r => r.ok).length;
        if(ok) emit("proxy", `${ok} key${ok > 1 ? "s" : ""} of ${[...new Set(releases.map(k => k.platform))].slice(0, 4).join(", ")} go direct again: no IP limit lately`, "info");
        if(gone.some(r => !r.ok))
          emit(
            "proxy",
            `the proxy could not be taken off key ${gone
              .filter(r => !r.ok)
              .map(r => `${r.id} (${r.error})`)
              .join(", ")}`,
            "bad",
          );
        if(ok) await loadProxy(false);
      }

      const targets = ipProxyTargets(
        keys.map(k => (releases.some(r => r.id === k.id) ? { ...k, maskedProxyUrl: undefined } : k)),
        availability,
        socks,
        platform => proxied(proxyInfo.settings, platform) === true,
      ).filter(t => !direct.has(t.platform));
      if(!targets.length) return;

      const m = /\/\/(?:[^@/]*@)?([^/:]+):(\d+)/.exec(socks);
      const up = m && (await runCommand(`timeout 2 bash -c 'exec 3<>/dev/tcp/${m[1]}/${m[2]}'`, { timeoutMs: 4000 }).catch(() => ({ status: 1 }))).status === 0;
      if(!up) {
        const sig = targets.map(t => t.id).join(",");
        if(autoProxyUnreachable !== sig)
          emit(
            "proxy",
            `${targets.length} key${targets.length > 1 ? "s" : ""} would profit from the socks proxy (${[...new Set(targets.map(t => t.platform))].slice(0, 4).join(", ")}) but nothing answers at ${m?.[1]}:${m?.[2]}`,
            "warn",
          );
        autoProxyUnreachable = sig;
        return;
      }
      autoProxyUnreachable = null;

      const done = await setKeyProxy(
        gateway,
        targets.map(t => t.id),
        socks,
      );
      const ok = done.filter(r => r.ok);
      const names = [...new Set(targets.filter(t => ok.some(r => r.id === t.id)).map(t => `${t.platform}${t.why === "multi-key" ? " (several keys)" : ""}`))];
      if(ok.length)
        emit(
          "proxy",
          `${ok.length} key${ok.length > 1 ? "s" : ""} now go through ${socks} to profit from an exit change: ${names.slice(0, 5).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}${why ? ` (${why})` : ""}`,
          "good",
        );
      if(done.some(r => !r.ok))
        emit(
          "proxy",
          `the proxy could not be set on key ${done
            .filter(r => !r.ok)
            .map(r => `${r.id} (${r.error})`)
            .join(", ")}`,
          "bad",
        );
      await loadProxy(false);
    } catch(e) {
      emit(
        "proxy",
        `automatic proxy routing failed: ${String(e.detail ?? e.message)
          .split("\n")[0]
          .slice(0, 100)}`,
        "bad",
      );
    } finally {
      autoProxyBusy = false;
    }
  }

  /** after the exit address changed: look at the gateway again soon, so the models that are accessible again are reported */
  let ipExploreTimer = null;

  function recheckAfterIpChange() {
    if(!gateway?.enabled || !gateway.hasLimits) return;
    for(const ms of [6000, 30000])
      setTimeout(() => {
        loadAvailability(gateway, { fresh: true })
          .then(av => ((availability = av), tui?.drawStatus()))
          .catch(() => {});
      }, ms);

    /* the keyless providers' models are explored again: what failed under the old address may answer under the new one */
    clearTimeout(ipExploreTimer);
    ipExploreTimer = setTimeout(
      () =>
        exploreKeylessAgain().catch(e =>
          emit(
            "explore",
            `exploration after the address change failed: ${String(e.detail ?? e.message)
              .split("\n")[0]
              .slice(0, 100)}`,
            "bad",
          ),
        ),
      8000,
    );
  }

  /**
   * after the exit address changed: the models of the keyless providers (their quotas and blocks are counted per IP
   * address) that are usable now but not verified yet - never probed, or failed under the old address - are explored
   * in the background; the ones that passed before are not asked again
   */
  async function exploreKeylessAgain() {
    if(!gateway?.enabled || !gateway.hasLimits || gateway.isBridge) return;

    const [keys, av] = await Promise.all([gateway.api("/api/keys").catch(() => []), loadAvailability(gateway).catch(() => null)]);
    if(!av) return;
    availability = av;

    const keyless = new Set(keys.filter(k => k.keyless && k.enabled).map(k => k.platform));
    if(!keyless.size) return;

    exploration ??= new Exploration(gateway.origin);
    ratings ??= new Ratings(gateway.origin);
    await refreshExplored(av);

    const ids = [...av.byModel]
      .filter(
        ([id, e]) =>
          !e.blocked &&
          !e.permanent &&
          e.until == null &&
          e.status !== "needsKey" &&
          id !== "auto" &&
          id !== "fusion" &&
          !id.startsWith("auto:") &&
          e.platforms?.some(p => keyless.has(p)) &&
          inKeyScope(id) &&
          !exploration.verified(id),
      )
      .map(([id]) => id);
    if(!ids.length) return void emit("explore", "after the address change every usable keyless model is verified already");

    const tools = {};
    for(const m of gateway.modelsCached() ?? []) if(typeof m.capabilities?.tools === "boolean") tools[m.id] = m.capabilities.tools;

    const okAgain = [];
    const queued = exploration.run(ids, makeExploreClient, {
      ...exploreOrder(),
      tools,
      deep: deepFor(ids),
      force: true /* a failure from before the change is not fresh news */,
      diagnose: diagnoseModel,
      onEvent: exploreEvent,
      onResult: (id, r) => {
        ratings?.recordProbe(id, { ok: r.ok, toolOk: r.toolOk, systemOk: r.systemOk, latencyMs: r.latencyMs ?? r.ms, deep: r.deep, transient: isTransientProbe(r) });
        explored(id, r, true);
        if(r.ok) okAgain.push(id);
      },
      onDone: ({ explored: n, usable }) => {
        exploreLanes = [];
        tui?.drawStatus();
        /* kind 'proxy' so that both UIs show it: which models answer under the new address */
        const names = okAgain.length > 4 ? `${okAgain.slice(0, 4).join(", ")} and ${okAgain.length - 4} more` : okAgain.join(", ");
        emit("proxy", `after the address change ${usable} of ${n} keyless models answer${lastExit ? ` (exit ${lastExit.ip})` : ""}${names ? `: ${names}` : ""}`, usable ? "good" : "warn");
      },
    });

    if(queued) emit("explore", `${queued} keyless model${queued > 1 ? "s are" : " is"} explored in the background (new exit address)`);
  }

  /**
   * every keyless provider is exhausted (all their models limited per IP address, so nothing is left to try without a
   * new address): the exit address of the proxy changes by itself, at most every 10 minutes, with a pane that shows the
   * old and the new address and the models that could work again. Their keys go through the proxy first (autoProxy).
   * Off with --no-auto-proxy and /proxy auto off.
   */
  const AUTO_EXIT_GAP_MS = 10 * 60e3;
  let autoExitAt = 0;
  let autoExitBusy = false;
  const autoExitBackoff = createBackoff({ base: 120000, max: AUTO_EXIT_GAP_MS });

  const direct = (directTrials = new Map());
  const DIRECT_MIN_MS = 90e3;
  const DIRECT_RETRY_MS = 30 * 60e3;
  const directBlocked = new Map();
  const bypassManaged = new Set();

  /* the gateway's global proxy skips these platforms (PUT /api/settings/proxy bypassPlatforms), the others as set */
  async function setBypass() {
    const cur = await gateway.api("/api/settings/proxy");
    const list = [...(cur?.bypassPlatforms ?? []).filter(p => !bypassManaged.has(p)), ...direct.keys()];
    await gateway.api("/api/settings/proxy", { method: "PUT", body: { bypassPlatforms: list } });
    await loadProxy(false);
  }

  /**
   * a preventable block: keys whose own proxy is a loopback address (the gateway in a container cannot reach the host
   * that way, ECONNREFUSED 127.0.0.1) are set to the gateway's own proxy URL, when that one is not loopback; said as a key event
   */
  async function mitigateDeadKeys() {
    const url = proxyInfo.settings?.url ?? "";
    const loop = /^[a-z0-9+.-]+:\/\/(?:[^@/]*@)?(127\.|localhost|\[?::1)/i;
    if(opts.noAutoProxy || !gateway?.enabled || !gateway.hasLimits || gateway.isBridge || !/^socks/.test(url) || loop.test(url)) return;

    const dead = (await gateway.api("/api/keys")).filter(k => k.enabled !== false && /ECONNREFUSED (127\.|::1|localhost)/.test(k.lastHealthError ?? "") && loop.test(k.maskedProxyUrl ?? ""));
    if(!dead.length) return;

    const done = await setKeyProxy(
      gateway,
      dead.map(k => k.id),
      url,
    );
    const ok = done.filter(r => r.ok).map(r => r.id);
    if(ok.length) {
      await clearCooldowns(gateway, ok);
      emit(
        "key",
        `${ok.length} key${ok.length > 1 ? "s" : ""} of ${[...new Set(dead.filter(k => ok.includes(k.id)).map(k => k.platform))].join(", ")} had a loopback proxy the gateway cannot reach: set to ${url}`,
        "good",
      );
      await loadProxy(false);
    }
    if(done.some(r => !r.ok))
      emit(
        "key",
        `the proxy of key ${done
          .filter(r => !r.ok)
          .map(r => `${r.id} (${r.error})`)
          .join(", ")} could not be fixed`,
        "bad",
      );
  }

  /* " (45% rpd quota)": how full the tightest limit of a model is, '' when unknown */
  const quotaNote = id => {
    const q = availability ? tightestLimit(availability, availability.byModel.get(id)) : null;
    return q ? ` (${Math.min(q.pct, 100)}% ${q.what} quota)` : "";
  };

  /* the routing block of the status and quota panes: refreshed every 15 s and when the model changed */
  let rqAt = 0;
  let rqBusy = false;
  async function refreshRouteQueue() {
    if(rqBusy || !gateway?.enabled || !gateway.hasLimits || gateway.isBridge || !availability) return;
    if(Date.now() - rqAt < 15e3 && routeQueue?.model === opts.model) return;
    rqBusy = true;

    try {
      routeQueue = await loadRouteQueue(gateway, availability, { model: opts.model });
      rqAt = Date.now();
      paneSoon();
      tui?.drawStatus();
    } catch(e) {
    } finally {
      rqBusy = false;
    }
  }

  /* a trial that ended: the provider answers direct (said once), or is limited direct too (back to the proxy, retried in 30 min) */
  async function directCheck() {
    if(!direct.size) return;
    const limited =
      keylessLimited(
        [...direct.keys()].map(platform => ({ platform, keyless: true, enabled: true })),
        availability,
      )?.platforms ?? [];
    const own = async () => (await externalIp({ proxy: null }).catch(() => null))?.ip ?? "?";
    let changed = false;

    for(const [p, d] of [...direct]) {
      if(Date.now() - d.since < DIRECT_MIN_MS) continue;

      if(limited.includes(p)) {
        direct.delete(p);
        directBlocked.set(p, Date.now() + DIRECT_RETRY_MS);
        changed = true;
        emit("proxy", `${p} is limited on the own address too (${await own()}): back to the proxy, direct again in 30 minutes`, "warn");
      } else if(!d.said) {
        d.said = true;
        emit("proxy", `${p} answers without the proxy (own address ${await own()})`, "good");
      }
    }
    if(changed) {
      await setBypass().catch(e => emit("proxy", `the proxy bypass could not be set: ${String(e.message).split("\n")[0].slice(0, 90)}`, "bad"));
      autoExitAt = 0;
    }
  }

  async function autoExit() {
    if(opts.noAutoProxy || autoExitBusy || !gateway?.enabled || !gateway.hasLimits || gateway.isBridge || Date.now() - autoExitAt < AUTO_EXIT_GAP_MS || !autoExitBackoff.ready(Date.now())) return;
    if(![...(availability?.byModel ?? [])].some(([, e]) => e.blocked)) return;
    autoExitBusy = true;
    let stage = "starting";

    try {
      const socks = /^socks/.test(proxyInfo.settings?.url ?? "") ? proxyInfo.settings.url : anonProxy();
      stage = "reading the keys from the gateway";
      let keys = await gateway.api("/api/keys");
      await directCheck();
      let ex = keylessLimited(keys, availability, socks);
      if(!ex) return;

      /* speed before privacy: the own address first, then a new exit */
      const now0 = Date.now();
      const tryNow = ex.platforms.filter(p => !direct.has(p) && (directBlocked.get(p) ?? 0) < now0);
      if(tryNow.length) {
        stage = "trying the provider without the proxy";
        const ids = ex.keys.filter(k => tryNow.includes(k.platform)).map(k => k.id);
        for(const p of tryNow) (direct.set(p, { since: now0, said: false }), bypassManaged.add(p));
        await setBypass();
        await setKeyProxy(gateway, ids, "");
        await clearCooldowns(gateway, ids);
        const ownIp = (await externalIp({ proxy: null }).catch(() => null))?.ip ?? "?";
        emit("proxy", `${tryNow.join(", ")} limited per IP address on the exit: trying without the proxy first (own address ${ownIp})`, "warn");
        recheckAfterIpChange();
        return;
      }

      /* a trial is still running: nothing else to do for those; the rest goes to a new exit */
      const rest = ex.platforms.filter(p => !direct.has(p));
      if(!rest.length) return;
      ex = { platforms: rest, keys: ex.keys.filter(k => rest.includes(k.platform)) };

      if(ex.keys.some(k => !k.routed)) {
        await autoProxy("a keyless provider is limited per IP address");
        keys = await gateway.api("/api/keys");
        ex = keylessLimited(keys, availability, socks);
        if(!ex || ex.keys.some(k => !k.routed)) return;
      }

      autoExitAt = Date.now();
      autoExitBackoff.ok();
      const probe = async proxy => (await externalIp({ proxy }).catch(() => null))?.ip ?? null;
      const before = await probe(socks);
      if(!before) return void emit("proxy", `a keyless provider is limited per IP address, but no "what is my IP" host answers through ${socks}: the exit address is not changed`, "bad");

      const groups = ipGroups(availability, keys);
      emit("proxy", `keyless provider${ex.platforms.length > 1 ? "s" : ""} ${ex.platforms.join(", ")} limited per IP address: the exit address of ${socks} changes`, "warn");
      const pane = tui?.active ? livePanel("⚠ keyless provider limited per IP address", dim(`${ex.platforms.join(", ")}: asking for a new exit address …`), { type: "warn" }) : null;

      stage = "asking Tor for a new exit (control port)";
      try {
        await newExit({ host: torHost(socks) });
      } catch(e) {
        emit("proxy", `the exit address could not be changed: ${String(e.message).split("\n")[0]}`, "bad");
        return void pane?.update("⚠ exit address not changed", `\x1b[31m${String(e.message).split("\n")[0]}\x1b[0m`, { border: ERROR });
      }

      /* a circuit takes a moment to build; Tor answers NEWNYM at most every 10 s */
      stage = "checking the new address";
      const after = await exitAfterNewnym(() => probe(socks), before);

      const direct = await probe(null);
      if(pane) pane.update(...ipChangeParts({ before, after, direct, groups }));
      else console.log(ipChangePanel({ before, after, direct, groups }, 100));

      if(after && after !== before) {
        noteIpChange();
        lastExit = { ip: after, at: Date.now() };
        emit("proxy", `new exit address ${after} (was ${before})`, "good");
        await clearCooldowns(
          gateway,
          ex.keys.map(k => k.id),
        );
        recheckAfterIpChange();
      } else emit("proxy", `the exit address stayed ${before}: Tor keeps the circuit`, "warn");
    } catch(e) {
      const why = `${stage}: ${String(e.detail ?? e.message).split("\n")[0].slice(0, 100)}`;
      const r = autoExitBackoff.fail(Date.now(), why);
      if(r.report) emit("proxy", `automatic exit change failed while ${why} (next try in ${Math.round(r.delay / 60e3)} min)`, "bad");
    } finally {
      autoExitBusy = false;
    }
  }

  /**
   * the pace time of a limited model runs out: say so when it does (not only when something looks at the gateway
   * again), then look at the gateway, which reports the models that are usable again or still limited
   */
  const AVAILABILITY_REFRESH_MS = 60000;
  const paceSeen = new Set();
  let paceTicks = 0;
  function watchPace() {
    setTimeout(async () => {
      try {
        /* a provider that just turned out to be limited per IP address: its keys go through the proxy at once; otherwise every 5 minutes */
        const ipNow = [...ipLimitedPlatforms(availability)].filter(p => !ipSeen.has(p));

        /* a provider that is exhausted (all its models limited per address): its keys go through the proxy now if they do not yet, not at the next 5 minute round */
        const exhausted = exhaustedByAddress(availability);
        for(const p of [...exhaustSeen]) if(!exhausted.has(p)) exhaustSeen.delete(p);
        const exhNow = autoProxyBusy ? [] : [...exhausted].filter(p => !exhaustSeen.has(p));

        paceTicks++;
        if(ipNow.length || exhNow.length) {
          for(const p of ipNow) ipSeen.add(p);
          for(const p of exhNow) exhaustSeen.add(p);
          autoProxy([ipNow.length ? `${ipNow.join(", ")} limited per IP address` : "", exhNow.length ? `${exhNow.join(", ")} exhausted` : ""].filter(Boolean).join("; "));
        } else if(paceTicks % 30 === 0) autoProxy();
        if(paceTicks % 10 === 1) mitigateDeadKeys().catch(() => {});
        refreshRouteQueue();
        autoExit();

        const now = Date.now();
        const due = [...(availability?.byModel ?? [])].filter(([id, e]) => e.blocked && e.until != null && e.until <= now && !paceSeen.has(`${id}|${e.until}`));

        if(due.length) {
          for(const [id, e] of due) paceSeen.add(`${id}|${e.until}`);
          emit(
            "gateway",
            `the pace time of ${due.length} model${due.length > 1 ? "s" : ""} has run out: ${due
              .slice(0, 3)
              .map(([id, e]) => `${id} (was ${kindsText(e)})`)
              .join(", ")}${due.length > 3 ? ` and ${due.length - 3} more` : ""} - checking the gateway`,
            "info",
          );
          availability = await loadAvailability(gateway).catch(() => availability);

          const still = due.filter(([id]) => availability?.byModel.get(id)?.blocked);
          if(still.length)
            emit(
              "gateway",
              `${still.length} of them still limited: ${still
                .slice(0, 3)
                .map(([id]) => `${id} (${kindsText(availability.byModel.get(id))}, back ${untilText(availability.byModel.get(id).until)})`)
                .join(", ")}`,
              "warn",
            );
          tui?.drawStatus();
        } else if(gateway?.hasLimits && !repl?.busy && !exploration?.pending.size && (!availability || now - availability.at >= AVAILABILITY_REFRESH_MS)) {
          /* nothing was due: the timed refresh, so skips are released and the routing-health numbers move (ARCHITECTURE "The timed refresh") */
          availability = await loadAvailability(gateway).catch(() => availability);
          tui?.drawStatus();
        }
      } finally {
        watchPace();
      }
    }, 10000);
  }

  /**
   * the startup list: the routes the harness is likely to use, best rating first, with what is known about each (the
   * cached verdict of the exploration, its latency, tools, context, the monthly token budget). The best ones that were
   * never probed are probed in the background and the list is filled in as the answers come.
   */
  async function showLikelyRoutes(limit = 8) {
    if(gateway.hasLimits && !availability) availability = await loadAvailability(gateway).catch(() => availability);
    await gateway.models().catch(() => null);

    const pool = availability
      ? [...availability.byModel].filter(([id, e]) => !e.blocked && !e.permanent && e.status !== "needsKey").map(([id]) => id)
      : gateway
          .modelsCached()
          .filter(m => (m.execution_status ?? "ready") === "ready")
          .map(m => m.id);
    /* the best rated usable ones; a model whose probe failed (busy, gone, no key, ...) is not a likely route, and drops out of the list when its probe fails */
    const picks = () =>
      sortByRating(
        pool
          .filter(id => id !== "auto" && id !== "fusion" && !id.startsWith("auto:") && inKeyScope(id))
          .filter(id => {
            const e = exploration.get(id);
            return !(e && e.ok === false && exploration.fresh(id));
          }),
      ).slice(0, limit);
    let ids = picks();

    if(!ids.length) return void console.log(note("no usable model route yet - /gateway providers shows what the gateway has", "warn"));

    const text = () => {
      ids = picks();
      return fitTable(
        panelInner(),
        bar => [
          ["rate", "model", "route", "probe", "context", "month tokens"].map(h => `\x1b[1m${h}\x1b[0m`),
          ...ids.map(id => {
            const i = modelInfo(id, gatewayRef);
            const e = availability?.byModel.get(id);
            return [ratingCell(rateOf(id)), id, (e?.platforms ?? []).join(",") || "-", probeBrief(exploration, id), i.ctx ? fmtNum(i.ctx) : "-", i.budget > 0 ? pctCell(i.used / i.budget, bar) : "-"];
          }),
        ],
        [2, 3, 1],
        [5, 4],
      );
    };

    const todo = ids.filter(id => !exploration.fresh(id) || exploration.needsDeep(id)).slice(0, 6);
    const title = () => `likely routes · ${ids.length} best rated${todo.length && exploration.pending.size ? ` · probing ${exploration.pending.size}` : ""}`;
    const foot = dim("✔ verified · ◌ probing · · not probed yet · a model whose probe failed is left out, /model health tells why · /model next chooses");

    const pane = tui?.active ? livePanel(title(), `${text()}\n${foot}`, { type: "info" }) : null;
    if(!pane) console.log(`${waveNote(title())}\n${text()}\n${foot}`);
    const refresh = () => pane?.update(title(), `${text()}\n${foot}`);

    if(todo.length) {
      const tools = {};
      for(const m of gateway.modelsCached()) if(typeof m.capabilities?.tools === "boolean") tools[m.id] = m.capabilities.tools;
      exploration.run(todo, makeExploreClient, {
        ...exploreOrder(),
        tools,
        deep: deepFor(ids),
        diagnose: diagnoseModel,
        onEvent: exploreEvent,
        onResult: (id, r) => {
          ratings?.recordProbe(id, { ok: r.ok, toolOk: r.toolOk, systemOk: r.systemOk, latencyMs: r.latencyMs ?? r.ms, deep: r.deep, transient: isTransientProbe(r) });
          explored(id, r, true);
          refresh();
        },
        onDone: ({ explored: n, usable }) => {
          exploreLanes = [];
          emit("explore", `startup exploration finished: ${usable} of ${n} models usable`, usable ? "good" : "warn");
          refresh();
        },
      });
      emit("explore", `${todo.length} likely routes are probed in the background`);
      refresh();
    }
  }

  /** why a probe failed (lib/agent/diagnose.js): the error, the gateway's picture of the model, its provider and keys, one more try; run by the exploration worker */
  async function diagnoseModel(id, result) {
    const [keys, provs] = await Promise.all([
      gateway.api("/api/keys").catch(() => []),
      gateway
        .providers()
        .then(p => p.providers ?? [])
        .catch(() => []),
    ]);

    return diagnose({
      id,
      error: result.error,
      status: result.status,
      code: result.code,
      entry: availability?.byModel.get(id),
      keys: Array.isArray(keys) ? keys : [],
      providers: provs,
      retry: async () => {
        const c = makeExploreClient(id);
        const timer = setTimeout(() => c.abort(), 30000);
        try {
          const r = await c.chat([{ role: "user", content: "Reply with the word OK." }], { max_tokens: 16 });
          return { ok: String(r.content ?? "").trim().length > 0 || !!r.toolCalls?.length };
        } catch(e) {
          return { ok: false, error: String(e.detail ?? e.message ?? e).split("\n")[0] };
        } finally {
          clearTimeout(timer);
          c.destroy();
        }
      },
    });
  }

  /**
   * tier 1 of the exploration (a synthetic compacted context sized to the model's window, lib/gateway/probe-context.js) runs for
   * the 30 best rated of `ids` only: it costs several thousand tokens per model, and verified results are kept
   */
  const deepFor = ids => {
    const top = new Set(sortByRating(ids).slice(0, 30));
    return id => (top.has(id) ? deepBudget(modelInfo(id, gatewayRef).ctx) : 0);
  };

  const makeExploreClient = id => {
    const c = new OpenAIClient({ ...opts, model: id });
    c.extraHeaders = gatewayHeaders(`${opts.sessionId ?? "phalanx"}-explore`);
    return watchNet(c, "explore");
  };

  /**
   * /proxy keyless fix: the whole round for the limited keyless providers: their keys go through the proxy, the
   * proxy gets a new exit address (NEWNYM on its control port), the address is probed (does it really differ, from
   * the one before and from ours?), their cooldowns are cleared and one small request per provider shows whether
   * the model works again through the new address. A second round with another address follows for those that
   * still fail. The one question is asked first, it changes the gateway's keys.
   */
  async function fixKeyless(rows, socks) {
    const step = text => console.log(waveNote(text));
    const probe = async proxy => (await externalIp({ proxy }))?.ip ?? null;

    const direct = await probe(null);
    let before = await probe(socks);
    if(!before) return void console.log(red(`error: no "what is my IP" host answers through ${socks}, the proxy does not carry traffic`));

    const k = await repl.choose(
      `Fix ${rows.length} limited keyless provider${rows.length > 1 ? "s" : ""} (${rows.map(r => r.platform).join(", ")}): proxy their keys through ${socks} (exit now ${before}), new exit address, check again?`,
      ["Yes", "No"],
    );
    if(k !== 0) return void console.log(note("nothing changed"));

    const set = await setKeyProxy(
      gateway,
      rows.filter(r => !r.routed).map(r => r.id),
      socks,
    );
    if(set.some(r => !r.ok))
      console.log(
        note(
          `proxy not set on key ${set
            .filter(r => !r.ok)
            .map(r => `${r.id} (${r.error})`)
            .join(", ")}`,
          "warn",
        ),
      );
    step(`${set.filter(r => r.ok).length} keys now go through ${socks}`);

    let left = rows;
    const result = new Map();

    for(let round = 1; round <= 2 && left.length; round++) {
      try {
        await newExit({ host: torHost(socks) });
      } catch(e) {
        return void PrintError(e);
      }

      /* a circuit takes a moment to build; Tor answers NEWNYM at most every 10 s */
      const after = await exitAfterNewnym(() => probe(socks), before);

      const changed = !!after && after !== before;
      if(changed) {
        noteIpChange();
        recheckAfterIpChange();
        emit("proxy", `exit address ${before} -> ${after}`, "good");
      }
      console.log(
        ipChangePanel({ before, after, direct, groups: left.map(r => ({ platform: r.platform, models: r.limitedIds.map(id => ({ id, kinds: r.kinds, until: r.until })) })) }, tui?.width ?? 100),
      );
      if(!changed) {
        if(round < 2) await new Promise(res => setTimeout(res, 10000));
        continue;
      }
      before = after;

      await clearCooldowns(
        gateway,
        left.map(r => r.id),
      );

      const still = [];
      for(const r of left) {
        const tier = n => modelStrength(n, availability?.byModel.get(n)?.intelligence).tier;
        const id = [...r.limitedIds].sort((a, b) => tier(a) - tier(b))[0];
        const c = makeExploreClient(id);
        const timer = setTimeout(() => c.abort(), 40000);
        let ok = false;
        let why = "";

        try {
          const reply = await c.chat([{ role: "user", content: "Reply with the word OK." }], { max_tokens: 16 });
          ok = String(reply?.content ?? "").trim().length > 0;
          why = ok ? "" : "empty answer";
        } catch(e) {
          why = (e.detail ?? e.message ?? String(e)).split("\n")[0].slice(0, 100);
        } finally {
          clearTimeout(timer);
          c.destroy();
        }

        result.set(r.platform, { id, ok, why, ip: after, round });
        if(!ok) still.push(r);
      }
      left = still;
    }

    availability = await loadAvailability(gateway, { fresh: true }).catch(() => availability);
    tui?.drawStatus();
    const lines = [...result].map(
      ([platform, x]) =>
        `${x.ok ? "\x1b[32m✔\x1b[0m" : "\x1b[31m✗\x1b[0m"} ${platform} ${dim(x.id)} ${x.ok ? `answers again through ${x.ip} (round ${x.round})` : `still fails through ${x.ip}: ${x.why}`}`,
    );
    console.log(
      [
        waveNote(`keyless fix: ${[...result.values()].filter(x => x.ok).length} of ${rows.length} providers work again`),
        ...lines,
        dim("/proxy keyless clear takes their keys off the proxy again"),
      ].join("\n"),
    );
  }

  /**
   * /proxy keyless [apply|clear|fix]: the keyless providers (their quotas are counted per IP address) whose models are
   * limited right now could work again through another address. Without an argument they are listed; apply sends
   * their keys through the anonymizing SOCKS proxy (a key's own proxy in the gateway, after asking, optionally
   * clearing their cooldowns); clear takes them off it again. /proxy exit gets the proxy a new exit address.
   */
  async function keylessProxy(sub) {
    if(!gateway?.hasLimits) return void console.log(red("error: this needs a dashboard session: /gateway login"));
    if(sub && sub !== "apply" && sub !== "clear" && sub !== "fix") return void console.log("usage: /proxy keyless [apply|clear|fix]");

    const socks = /^socks/.test(proxyInfo.settings?.url ?? "") ? proxyInfo.settings.url : anonProxy();
    const keys = await gateway.api("/api/keys");
    availability = await loadAvailability(gateway, { fresh: true }).catch(() => availability);

    if(sub === "clear") {
      const mine = routedAll(keys, socks);
      opts.noAutoProxy = true; /* taking them off the proxy is a choice: the automatic routing does not put them back */
      if(!mine.length) return void console.log(note(`no key is routed through ${socks} (automatic proxy routing is off)`));
      const done = await setKeyProxy(
        gateway,
        mine.map(k => k.id),
        "",
      );
      emit("proxy", `${done.filter(r => r.ok).length} keys taken off ${socks}; automatic proxy routing is off (/proxy auto on)`, "warn");
      return void console.log(
        note(
          `${done.filter(r => r.ok).length} of ${mine.length} keys go direct again; automatic proxy routing is off (/proxy auto on turns it back on)${
            done.some(r => !r.ok)
              ? ` (failed: ${done
                  .filter(r => !r.ok)
                  .map(r => `${r.id}: ${r.error}`)
                  .join("; ")})`
              : ""
          }`,
        ),
      );
    }

    const rows = ipCandidates(keys, availability, socks);
    if(!rows.length) return void console.log(note("no keyless provider is limited right now, nothing to route through another address"));

    const width = tui?.active ? tui.width - 5 : 0;
    console.log(
      `${waveNote(`${rows.length} keyless provider${rows.length > 1 ? "s" : ""} limited per IP address (their quotas count per address), could work again through another`)}\n${fitTable(width, bar => [["provider", "key", "models limited", "limited by", "back", "proxy"], ...rows.map(r => [r.platform, r.id, `${pctCell(r.blocked / r.total, bar)} ${r.blocked}/${r.total}`, r.kinds.join(", "), r.until ? untilText(r.until, availability.at) : "-", r.routed ? `\x1b[32m✔ ${socks}\x1b[0m` : r.via ? `\x1b[33m${r.via}\x1b[0m` : "\x1b[2mdirect\x1b[0m"])], 0)}`,
    );

    const todo = rows.filter(r => !r.routed);
    if(!sub)
      return void console.log(
        dim(
          todo.length
            ? `/proxy keyless apply sends ${todo.length} of them through ${socks}; /proxy exit gets the proxy a new exit address`
            : `all of them already go through ${socks}; /proxy exit gets the proxy a new exit address`,
        ),
      );
    if(!todo.length && sub !== "fix") return void console.log(note("all of them already go through the proxy"));

    /* is something listening there at all? */
    const m = /\/\/(?:[^@/]*@)?([^/:]+):(\d+)/.exec(socks);
    const up = m && (await runCommand(`timeout 2 bash -c 'exec 3<>/dev/tcp/${m[1]}/${m[2]}'`, { timeoutMs: 4000 }).catch(() => ({ status: 1 }))).status === 0;
    if(!up) return void console.log(red(`error: nothing answers at ${m?.[1]}:${m?.[2]}, start the anonymizing proxy first`));

    if(sub === "fix") return void (await fixKeyless(rows, socks));

    const k = await repl.choose(`Send ${todo.length} keyless key${todo.length > 1 ? "s" : ""} (${todo.map(r => r.platform).join(", ")}) through ${socks} in the gateway?`, [
      "Yes, and clear their cooldowns",
      "Yes, only the proxy",
      "No",
    ]);
    if(k === 2 || k === undefined || k < 0) return void console.log(note("nothing changed"));

    const set = await setKeyProxy(
      gateway,
      todo.map(r => r.id),
      socks,
    );
    const cleared =
      k === 0
        ? await clearCooldowns(
            gateway,
            set.filter(r => r.ok).map(r => r.id),
          )
        : [];
    const bad = [...set, ...cleared].filter(r => !r.ok);
    await loadProxy(true).catch(() => {});
    availability = await loadAvailability(gateway, { fresh: true }).catch(() => availability);
    tui?.drawStatus();
    console.log(
      note(
        `${set.filter(r => r.ok).length} of ${todo.length} keys now go through ${socks}${k === 0 ? ", their cooldowns are cleared" : ""}${bad.length ? ` (failed: ${bad.map(r => `${r.id}: ${r.error}`).join("; ")})` : ""}; /proxy keyless clear undoes it`,
      ),
    );
  }

  /**
   * /model key:ID[,key:ID...]: the models reachable through those gateway keys are listed and the selection of models
   * (the model list, /model NAME, the next model after a skip, the standby, the takeover, the exploration) is
   * restricted to them; key:off lifts it. The gateway picks the key of a request itself, so this restricts which
   * models are chosen, not which key of a platform serves them (shared says where another key could).
   */
  async function keyScopeCommand(arg) {
    if(!gateway?.hasLimits || gateway.isBridge) return void console.log(red("error: this needs a gateway with a dashboard session: /gateway login"));

    const p = arg === "key" ? { show: true } : parseKeyScope(arg);
    if(p.error) return void console.log(red(`error: ${p.error}`));

    if(p.show)
      return void console.log(
        keyScope.models
          ? note(`the model selection is restricted to the keys ${keyScope.ids.join(", ")}: ${keyScope.models.size} models (/model key:off lifts it, /model list shows them)`)
          : note("no key restriction: /model key:ID,key:ID restricts the models to those of gateway keys (/gateway keys lists the ids)"),
      );

    if(p.off) {
      keyScope.ids = [];
      keyScope.models = null;
      tui?.drawStatus();
      return void console.log(note("key restriction lifted: every model of the gateway can be chosen again"));
    }

    const data = await loadKeyData(gateway);
    keyIdsCache = data.keys.map(k => k.id);
    const set = modelsOfKeys(data, p.ids);

    if(set.missing.length) return void console.log(red(`error: no such key: ${set.missing.join(", ")} (/gateway keys lists the ids)`));
    if(!set.ids.size) return void console.log(red(`error: the keys ${p.ids.join(", ")} reach no model (disabled, or every model is outside their scope)`));

    availability = await loadAvailability(gateway, { fresh: true }).catch(() => availability);
    keyScope.ids = p.ids;
    keyScope.models = set.ids;
    tui?.drawStatus();

    const rows = [...set.models]
      .map(([id, rs]) => ({ id, rs, e: availability?.byModel.get(id), tier: modelStrength(id, availability?.byModel.get(id)?.intelligence) }))
      .sort((a, b) => a.tier.tier - b.tier.tier || a.id.localeCompare(b.id));
    const width = tui?.active ? tui.width - 5 : 0;
    const flag = r => (r.e?.blocked ? `\x1b[33m⏸ ${kindsText(r.e)}\x1b[0m` : "\x1b[32m✔\x1b[0m");
    console.log(
      `${waveNote(`${rows.length} models reachable through key${p.ids.length > 1 ? "s" : ""} ${p.ids.join(", ")}`)}\n${fitTable(
        width,
        () => [
          ["model", "via", "keys", "strength", "now", "probe"],
          ...rows.map(r => [
            r.id,
            r.rs
              .map(x => x.platform)
              .filter((v, i, a) => a.indexOf(v) === i)
              .join(","),
            [...new Set(r.rs.flatMap(x => x.keyIds))].join(","),
            r.tier.label,
            flag(r),
            probeBrief(exploration, r.id),
          ]),
        ],
        0,
      )}`,
    );
    for(const s of set.shared) console.log(note(`${s.platform}: ${s.others} other enabled key${s.others > 1 ? "s" : ""} can serve its requests, too - the gateway picks the key itself`, "warn"));

    /* the model in use (auto included) is outside the set: the best usable one of it takes over */
    if(!set.ids.has(opts.model)) {
      const best = rows.find(r => !r.e?.blocked && !(skippedModels.get(r.id)?.until > Date.now()));
      if(!best) return void console.log(note(`every model of these keys is limited right now, ${opts.model} stays (and is outside the selection)`, "warn"));

      opts.model = best.id;
      client.model = best.id;
      repl.setPromptName?.(best.id);
      control?.update({ model: best.id });
      await updateCtxWindow?.();
      tui?.drawStatus();
      console.log(note(`model: ${best.id}, the strongest usable model of these keys (the conversation is kept)`));
    }
  }

  const takeover = { busy: false, gate: null, declined: new Map() };
  takeoverHook = { hold: msgs => (msgs === agent.messages ? takeover.gate : null) };

  async function considerTakeover(id, r) {
    if(opts.noTakeover || takeover.busy || !r.ok || !r.toolOk || !repl || !inKeyScope(id)) return;

    const last = agent.stats.last();
    const current = last && !last.error ? (last.routedVia ?? last.model ?? opts.model) : opts.model;
    if(!current || id === current || id === opts.model || (takeover.declined.get(id) ?? 0) > Date.now()) return;

    const strengthOf = n => modelStrength(n, availability?.byModel.get(n)?.intelligence).tier;
    const why = betterReason({ strength: { cand: strengthOf(id), cur: strengthOf(current) }, probeMs: r.latencyMs ?? Math.round(r.ms / 3), currentMs: last?.ms ?? 0 });
    if(!why) return;

    if(!repl.busy)
      return void console.log(
        card("🔎", `probe: ${bold(fgHex(strengthColor(tierOf(id)), id))} looks better than ${current} ${dim(`(${why})`)} - ${fgHex(ARROWS, `/model ${id}`)} switches`, [], ACCENT),
      );

    takeover.busy = true;
    let release;
    takeover.gate = new Promise(res => (release = res));
    const cand = makeClient(id);

    try {
      console.log(
        card(
          "🚀",
          `takeover: ${bold(id)} looks better than ${current}`,
          [
            `${dim("why")}  ${fgHex(WARN, why)}`,
            `${fgHex(strengthColor(tierOf(current)), current)} pauses at its next step`,
            `${fgHex(strengthColor(tierOf(id)), id)} gets a handoff of the task and does its next step`,
          ],
          ACCENT,
        ),
      );

      const h = await buildHandoff(agent.messages.slice(), agent.baseMessageCount, {
        keepTurns: opts.handoffTurns ?? 3,
        model: opts.handoffModel ?? HANDOFF_MODEL,
        host: opts.host,
        port: opts.port,
        reason: "handoff",
      }).catch(() => null);
      const ctx = h?.messages ?? agent.messages.slice();

      let step = null;
      let failure = "it did not answer";
      const timer = setTimeout(() => cand.abort(), 60000);

      try {
        const reply = await cand.chat(
          [
            ...ctx,
            {
              role: "user",
              content:
                "[takeover check] You are asked to take over this task. Do your next step now: call the tool you need, or say in one short paragraph what you do next. Nothing is run, this only checks that you can pick the task up.",
            },
          ],
          { tools: TOOLS.filter(t => toolAllowed(opts.mode, t.name)) },
        );
        step = stepText(reply);
        if(!step) failure = "its answer was empty or off the task";
      } catch(e) {
        failure = String(e.message).split("\n")[0].slice(0, 100);
      } finally {
        clearTimeout(timer);
      }

      if(!step) {
        takeover.declined.set(id, Date.now() + 30 * 60_000);
        emit("takeover", `${id} could not pick the task up (${failure}); ${current} goes on`, "warn");
        return void console.log(
          card("❌", `takeover: ${bold(id)} could not pick the task up`, [`${dim("why")}  ${fgHex(ERROR, failure)}`, `${current} goes on, ${id} is not proposed again for 30 min`], SPENT),
        );
      }

      emit("takeover", `${id} picked the task up (${why}): ${step.slice(0, 80)}`, "good");
      console.log(card("✅", `takeover: ${bold(id)} picked the task up`, [`${dim("first step")}  ${fgHex(ARROWS, oneLine(step, 100))}`, `${dim("reason")}      ${fgHex(WARN, why)}`], OK));
      const k = await repl.choose(`Switch to ${id}? ${why}; it picked the task up with ${step.slice(0, 60)}`, [`Yes, ${id} takes over`, `No, ${current} goes on`]);

      if(k !== 0) {
        takeover.declined.set(id, Date.now() + 30 * 60_000);
        emit("takeover", `declined: ${current} goes on, ${id} is not proposed again for 30 min`);
        return void console.log(card("↩️", `takeover declined: ${bold(current)} goes on`, [`${id} is not proposed again for 30 min`], SLATE));
      }

      opts.model = id;
      client.model = id;
      repl.setPromptName?.(id);
      control?.update({ model: id });
      await updateCtxWindow?.();
      tui?.drawStatus();
      console.log(card("🎉", `takeover: ${bold(id)} continues the task`, ["the conversation is kept", `${dim("model")}  ${fgHex(strengthColor(tierOf(id)), id)}`], OK));
    } finally {
      cand.destroy();
      takeover.busy = false;
      takeover.gate = null;
      release();
    }
  }

  /* provider failover: a route that refuses (bad key), is out of quota or down is cooled down and the request
     retried on the next provider, finally the local Ollama model (only with --local-model) (chatRound, lib/clients/provider-fallback.js) */
  {
    let local = null; /* the local candidate, built on first use */
    const endpointOf = c => c.baseUrl ?? `ollama://${c.host}:${c.port}`;
    const labelOf = c => `${c instanceof OllamaClient ? "ollama" : (opts.label ?? opts.provider)}/${c.model}`;

    const localCandidate = () => {
      if(local !== null) return local;
      local = false;
      /* opt-in: no local model unless --local-model NAME names one that is installed */
      if(opts.noFailover || !opts.localModel) return local;

      const model = (ollamaModels() ?? []).includes(opts.localModel) ? opts.localModel : null;
      if(!model) return local;

      const c = watchNet(new OllamaClient({ ...opts, model }), "local fallback");
      /* the status line and /usage follow the route that answers: the local client reports like the main one (not logged as gateway traffic) */
      c.onMeta = meta => (agent.stats.add(meta), tui?.drawStatus());
      local = { key: `${endpointOf(c)}/${model}`, label: `ollama/${model}`, client: c };
      return local;
    };

    providerHook = {
      pf: new ProviderFallback(() => {
        const c = localCandidate();
        return c ? [c] : [];
      }),
      keys: c => [endpointOf(c), `${endpointOf(c)}/${c.model}`],
      label: labelOf,
      next: tried => providerHook.pf.next(tried),
      announce: (from, reason, to, o) => {
        const line = `${from} ${reason} -> ${to.label}`;
        control?.event({ type: "failover", from, to: to.label, reason });
        if(o.quiet || providerNoted === line) return;
        providerNoted = line;
        console.log(note(line, "skip"));
        repl.setPromptName?.(to.client.model);
        control?.update({ model: to.client.model });
      },
    };
  }

  if(opts.provider === "openai") {
    gateway = gatewayRef = new Gateway(client);
    ratings ??= new Ratings(gateway.origin);
    trimLogs();
    loadCooldowns();
    exploration ??= new Exploration(gateway.origin); /* its cached results of earlier runs show in the lists at once */

    if((await gateway.detect()) && gateway.isBridge) {
      /* a chat-bridge: usage, health and limits per site, auto and auto:AXIS routing, no named profiles, dashboard or proxy */
      opts.sessionId ??= `phalanx-${Date.now().toString(36)}-${getpid().toString(36)}`;
      client.extraHeaders = { "x-session-id": opts.sessionId };
      await gateway.refresh(true);
      if(gateway.hasLimits) availability = await loadAvailability(gateway).catch(() => null);
      if(opts.standby) {
        standby.on = true;
        refreshStandby().catch(() => {});
      }
    } else if(gateway.enabled) {
      if(!opts.modelGiven) opts.model = client.model = "auto";
      /* sticky routing and the gateway's context handoff are keyed by this id: it lives as long as the
         conversation (kept over /restart), not as long as the process */
      opts.sessionId ??= `phalanx-${Date.now().toString(36)}-${getpid().toString(36)}`;
      client.extraHeaders = gatewayHeaders(opts.sessionId);
      if(await gateway.login({ cdp: { host: opts.cdpHost, port: opts.cdpPort } })) await loadProxy(true);
      await gateway.refresh(true);
      if(opts.standby) {
        standby.on = true;
        refreshStandby().catch(() => {});
      }
    } else if(opts.label === "freellm" && !gateway.enabled) console.log(note(`${client.baseUrl} does not answer /v1/usage - no freellmapi gateway there, /gateway is off`));
  }

  /* a plain OpenAI-compatible endpoint (a chat-bridge): its model names for Tab completion */
  if(opts.provider === "openai" && !gateway?.enabled)
    client
      .listModels()
      .then(r => (modelNamesCache = r.filter(m => m.available !== false).map(m => m.name)))
      .catch(() => {});

  if(bridgeProc && opts.model === undefined) {
    const models = await client.listModels().catch(() => []);
    opts.model = models.some(m => m.name === "auto") ? "auto" : pickModel(models);

    if(!opts.model) {
      console.log(red("error: no model available on the bridge right now (all rate limited?), try again later"));
      bridgeProc.stop();
      exit(1);
    }

    client.model = opts.model;
  }

  if(opts.model === "list") {
    if(opts.provider === "ollama") {
      const pipe = popen("ollama list", "r");
      if(!pipe) {
        console.log(red('error: cannot run "ollama list"'));
        exit(1);
      }

      stdout.puts(pipe.readAsString());
      stdout.flush();
      client.destroy();
      exit(pipe.close() === 0 ? 0 : 1);
    }

    if(opts.provider !== "gemini" && opts.provider !== "openai") {
      console.log(red(`error: --model list is only implemented for --provider gemini, openai and ollama (not ${opts.provider})`));
      exit(1);
    }

    try {
      for(const m of await client.listModels())
        console.log(`${m.name.padEnd(44)} ${String(m.inputTokenLimit ?? "").padStart(8)} in ${String(m.outputTokenLimit ?? "").padStart(6)} out  ${m.displayName ?? ""}`);
    } catch(e) {
      PrintError(e);
      bridgeProc?.stop();
      exit(1);
    }

    client.destroy();
    bridgeProc?.stop();
    exit(0);
  }

  if(opts.provider === "ollama") console.log(dim(await thinkNote(client)));

  /* the session's files live in ~/.cache/phalanx/sessions/KEY/, not in the current directory */
  /* no --name: the funny one made at the start (lib/session/session-name.js); the cache key is the project (or --name), see lib/session/session-cache.js */
  usageSession = cacheKey;
  usageProvider = opts.label ?? opts.provider;
  agent.log = new SessionLog(sessionFile(cacheKey, "session.log"));
  journal = new Transcript(sessionFile(cacheKey, "transcript.jsonl"));
  journalN = () => agent.messages.length;
  agent.resetFiles(opts.model, opts.root, `${sessionDir(cacheKey)}/diffs`);
  agent.store = new SessionStore(sessionFile(cacheKey, "session.json"));

  /* Handle --resume: load serialized state from temp file */
  let saved = agent.store.load();

  if(opts.resume) {
    const stateText = loadFile(opts.resume);
    if(!stateText) {
      console.log(red(`error: cannot read resume file ${opts.resume}`));
      exit(1);
    }
    try {
      const state = JSON.parse(stateText);
      agent.messages = state.messages;
      agent.baseMessageCount = state.baseMessageCount ?? 0;
      /* from here on this is the saved session: the store of the working directory must not stand in for it */
      saved = { messages: agent.messages, baseMessageCount: agent.baseMessageCount };

      /* Restore opts from state, but keep CLI args */
      opts.provider = state.provider ?? opts.provider;
      opts.model = state.model ?? opts.model;
      opts.fallbackModel = state.fallbackModel ?? opts.fallbackModel;
      opts.root = state.root ?? opts.root;
      retargetHarness(opts.root);
      opts.mode = state.mode ?? opts.mode;
      opts.temperature = state.temperature ?? opts.temperature;
      opts.numCtx = state.numCtx ?? opts.numCtx;
      opts.maxRounds = state.maxRounds ?? opts.maxRounds;
      if(state.maxRounds != null && state.maxRounds !== DEFAULT_MAX_ROUNDS) opts.maxRoundsExplicit = true;
      opts.stream = state.stream ?? opts.stream;
      opts.think = state.think ?? opts.think;
      opts.noSystem = state.noSystem ?? opts.noSystem;
      opts.noTools = state.noTools ?? opts.noTools;
      opts.noFailover = state.noFailover ?? opts.noFailover;
      opts.noHandoff = state.noHandoff ?? opts.noHandoff;
      opts.handoffTurns = state.handoffTurns ?? opts.handoffTurns;
      opts.handoffModel = state.handoffModel ?? opts.handoffModel;
      opts.scan = state.scan ?? opts.scan;
      opts.allowPaid = state.allowPaid ?? opts.allowPaid;
      opts.cdpHost = state.cdpHost ?? opts.cdpHost;
      opts.cdpPort = state.cdpPort ?? opts.cdpPort;
      opts.name = state.sessionName ?? opts.name;
      opts.sessionId = state.sessionId ?? opts.sessionId;
      for(const m of state.skippedModels ?? []) if(m.until > Date.now()) skippedModels.set(m.name, { until: m.until, reason: m.reason });

      /* a restart comes through here, not through the branch below: the delegation switch is set here too (it was left off, so a
         restarted session was never told it may delegate and spawn_agent ran on the primary) */
      delegateNotesOn = delegationApplies(opts);
      skillNotesOn = skillsApply(opts);
      if(agent.messages[0]?.role === "system" && !isDefaultSystem(agent.messages[0], opts.root)) agent.messages[0].content = withDelegateNote(agent.messages[0].content, opts.model);

      console.log(note(`resumed session from ${opts.resume}: ${agent.messages.length} messages`, "resume"));

      // Clean up temp file
      removeFile(opts.resume);
    } catch(e) {
      console.log(red(`error: failed to parse resume file: ${e.message}`));
      exit(1);
    }
  } else {
    saved = agent.store.load();
    if(agent.store.corrupt) console.log(red(`error: ${agent.store.path} could not be read: it was kept as ${agent.store.corrupt} and this session starts cold`));
    delegateNotesOn = delegationApplies(opts);
    skillNotesOn = skillsApply(opts);
    agent.messages = saved
      ? saved.messages
      : opts.failsafe || opts.noSystem
        ? []
        : [{ role: "system", content: opts.noTools ? NOTOOLS_PROMPT : opts.label === "bridge" ? BRIDGE_PROMPT : formatSystemPrompt(opts.root) }];
    agent.baseMessageCount = saved ? saved.baseMessageCount : agent.messages.length;
    /* a resumed session carries the system prompt of the run that saved it; a custom one gets the delegation note too */
    if(saved && agent.messages[0]?.role === "system" && !isDefaultSystem(agent.messages[0], opts.root)) agent.messages[0].content = withDelegateNote(agent.messages[0].content, opts.model);
    if(opts.noSystem && agent.messages[0]?.role === "system") {
      agent.messages.shift();
      if(saved) saved.baseMessageCount = Math.max(0, saved.baseMessageCount - 1);
    }
  }

  /* the session's metadata and settings (state.json): written whenever one of them changed, after every turn and every command */
  const persistState = () => {
    const now = Date.now();
    const skipped = [];
    for(const [name, info] of skippedModels) if(info.until > now) skipped.push({ name, until: info.until, reason: info.reason });

    const first = agent.messages.find(m => m.role === "user" && typeof m.content === "string" && !m.content.startsWith("(automatic project scan"));
    const patch = {
      name: opts.name,
      provider: opts.label ?? opts.provider,
      model: opts.model,
      root: realRoot(opts.root),
      startRoot,
      roots: agent.rootsList,
      messages: agent.messages.length,
      settings: pickSettings(opts, { verbose: ui.verbose, paneFrac: tui ? Math.round(tui.paneFrac * 1000) / 1000 : opts.paneFrac }),
      skippedModels: skipped,
    };
    if(first) patch.title = first.content.replace(/\s+/g, " ").trim().slice(0, 60);

    /* the environment the run uses: the values go to env.json (0600), state.json only has the names */
    const vars = captureEnv(envNames);
    patch.env = Object.keys(vars);
    const envNow = JSON.stringify(vars);
    if(envNow !== agent.envSig) {
      agent.envSig = envNow;
      if(patch.env.length) writeEnvRecord(cacheKey, vars);
    }

    const sig = JSON.stringify(patch);
    if(sig === agent.stateSig) return;
    agent.stateSig = sig;
    saveSessionState(cacheKey, patch);
  };

  const saveSession = () => (agent.store.save(agent.messages, agent.baseMessageCount), persistState());

  /* context window of the model, for the status line */
  /* the model a /model command picked outlives the process: the next start of this session goes on with it unless --model is given */
  const rememberModel = () => saveSessionState(cacheKey, { model: opts.model });
  const updateCtxWindow = async () =>
    (ctxWindowNow = agent.ctxWindow =
      gateway?.enabled
        ? await gateway.contextWindow(opts.model)
        : opts.provider === "ollama" || opts.direct
          ? opts.numCtx
          : undefined); /* a direct provider: --num-ctx is the size the history is kept under */
  await updateCtxWindow();

  /* the facts of /about and the startup panel */
  const commit = (() => {
    const pipe = popen(`git -C '${scriptArgs[0].replace(/[^/]*$/, "") || "."}' log -1 --format='%h %cs' 2>/dev/null`, "r");
    const out = pipe?.readAsString().trim();
    pipe?.close();
    return out || null;
  })();
  const aboutRows = () =>
    aboutRowsOf({ opts, commit, endpoint, gateway, remote: !!control, root: shortPath(realpath(opts.root)[0] ?? opts.root), logPath: shortPath(agent.log.path), modeInfo: MODE_INFO, file });
  /* the banner as a live panel: drawn again at the new width when the side pane opens or the terminal resizes */
  const showBanner = () => {
    const id = tui.openPanel(banner(aboutRows(), TIPS, tui.width));
    tui.onPanelWidth(id, w => banner(aboutRows(), TIPS, w));
    console.log("");
  };

  /* the control socket (--listen, /remote-control), see startControl() */
  let startControl;

  /* full-terminal layout when a person types into a terminal */
  let repl;
  /* keys typed while the terminal was asked what it can do, fed to the editor once it exists */
  let typeahead = "";
  let caps = null;
  if(!piped && !opts.noTui && isatty(0) && isatty(1)) {
    /* what the terminal can do, asked once before anything reads stdin (an older terminal module has no such query): synchronized output for the frames, bracketed paste and grapheme clusters switched on, off again by Tui.close() */
    caps = queryCapabilities(stdout) ?? null;
    typeahead = caps?.typeahead ?? "";
    tui = new Tui({
      sync: !!caps?.syncOutput,
      restore: caps ? enableCapabilities(stdout, caps, { paste: true, graphemes: true }) : null,
      status: () => statusLines(opts, agent.stats, agent.messages, agent.ctxWindow, repl?.busy, gateway, control && opts.name, tui.cols, repl?.queue.length),
      statusRows: 3,
      paintRule: (cols, label) => gradientRule(cols, label),
      onResize: cols => repl && ((repl.columns = cols), repl.render()),
    });
    tui.verbose = ui.verbose;
    if(opts.paneFrac > 0 && opts.paneFrac < 1) tui.paneFrac = opts.paneFrac; /* the width of the side pane, as the session left it */
    tui.onPaneFrac = () => persistState();
    tui.start();
  }

  const endpoint =
    opts.provider === "gemini" ? "generativelanguage.googleapis.com" : opts.provider === "openai" ? client.baseUrl.replace(/^https?:\/\//, "").replace(/\/v1$/, "") : `${opts.host}:${opts.port}`;
  if(tui) {
    showBanner();
  } else {
    console.log(`phalanx: ${opts.provider}/${opts.model} @ ${endpoint}  (root: ${opts.root})${opts.failsafe ? "  [failsafe: no system prompt/project scan/tools]" : ""}`);
    if(gateway?.enabled)
      console.log(
        dim(
          gateway.isBridge
            ? "(chat-bridge: /gateway usage|providers|forecast|limits|limited, /model list shows the sites with their limits)"
            : "(freellmapi gateway: each reply names the model that served it, /usage /last /requests /gateway for the rest)",
        ),
      );
    console.log(`/help for commands.`);
    console.log(`Logging this session to ${agent.log.path}`);
    console.log(`History persists (^R to search, up/down to recall).`);
  }

  if(saved) {
    if(!opts.resume) console.log(note(`resumed session from ${agent.store.path}: ${agent.messages.length} messages`, "resume"));

    /* the scrollback of the earlier run is gone: draw the saved messages again (not sent to the model) */
    if(tui?.active && !opts.quiet && !opts.failsafe) {
      const replay = replayChunks(agent.messages, { width: tui.width, lines: tui.rows });
      for(const { kind, text } of replay.newest) inKind(kind, () => console.log(text));
      tui.backfill = replay.older; /* the older turns are drawn when the user scrolls up to them */
    }
  } else if(!opts.failsafe && (opts.label !== "bridge" || opts.scan)) {
    console.log(note(`scanning project layout...`, "wait"));

    const projectContext = await gatherProjectContext(opts.root);

    //console.log('projectContext', console.config({ maxStringLength: 32, maxArrayLength: 32 }), projectContext.length, projectContext.replaceAll(/\n/g, '\\n').slice(0, 50));

    agent.messages.push(
      { role: "user", content: `(automatic project scan at session start)\n\n${projectContext}` },
      { role: "assistant", content: "Got it - I have the project's layout and README/CMakeLists.txt contents above." },
    );
    agent.log.toolResults(projectContext);
  }

  console.log(piped ? "ready!" : `\x1b[1;32m✔ ready\x1b[0m`);

  /* after the banner: output printed while the gateway connects is gone once the TUI draws. A chat-bridge says what it reports; a
     freellmapi gateway shows the routes it is likely to use (rated, probed), which fill in as the background probes answer */
  if(gateway?.enabled && gateway.isBridge) console.log(await probeGateway(!availability).catch(e => note(`gateway probe failed: ${e.detail ?? e.message}`, "warn")));
  else if(gateway?.enabled) showLikelyRoutes().catch(e => console.log(note(`gateway probe failed: ${e.detail ?? e.message}`, "warn")));
  if(gateway?.enabled && gateway.hasLimits) {
    watchPace();
    watchLive();
    setTimeout(() => autoProxy("startup"), 4000);
  }

  // /reset clears conversation history, not the auto-loaded project scan.
  agent.baseMessageCount = saved ? saved.baseMessageCount : agent.messages.length;
  saveSession();
  const startedAt = Date.now();

  const setMode = mode => {
    opts.mode = mode;
    control?.update({ mode });
    tui?.drawStatus();
  };

  /* asked per call, so a mode change (Shift-Tab) applies to the next one */
  /* tools the user allowed for the rest of the session ("Yes, always") */

  /* what is about to happen (a panel in the TUI), then a choice: once, always, no */
  const approve = async (name, title, detail, question, options) => {
    if(agent.allowedAlways.has(name)) return true;

    if(tui?.active) showPanel(title, detail, { type: "warn" });
    else console.log(`${title}\n  ${stripAnsi(detail).split("\n").join("\n  ")}`);

    const before = { ...phase };
    setPhase("you");
    const k = await repl.choose(question, options, { message: title, detail: stripAnsi(detail), ...(tui?.active ? { view: () => repl.openPager(title, detail) } : {}) });
    Object.assign(phase, before, { since: Date.now() });
    if(k === 1) agent.allowedAlways.add(name);
    return k < 2;
  };

  const confirmRun = cmd =>
    needsApproval(opts.mode, "run_command")
      ? approve("run_command", "$ run_command", cmd, "Run this command?", ["Yes, run it once", "Yes, and every command this session without asking", "No"])
      : Promise.resolve(true);
  approveWrite = (text, name, args) => {
    const [head, ...body] = text.split("\n");
    const detail = tui?.active ? numberedDiff(name, args, loadFile(underRoot(opts.root, args.path)), false) : body.join("\n");

    return approve(name, `✎ ${head}`, detail || head, "Apply this change?", ["Yes, allow once", `Yes, allow ${name} for the rest of this session`, "No"]);
  };
  approveSelf = async (text, name, args) => {
    if(agent.selfAllowed) return true;

    const [head, ...body] = text.split("\n");
    const detail = tui?.active ? numberedDiff(name, args, loadFile(underRoot(opts.root, args.path)), false) : body.join("\n");
    const title = `⚠ ${head} - changes phalanx itself`;

    if(tui?.active) showPanel(title, detail || head, { type: "warn" });
    else
      console.log(
        `${title}\n  ${stripAnsi(detail || head)
          .split("\n")
          .join("\n  ")}`,
      );

    const before = { ...phase };
    setPhase("you");
    const k = await repl.choose("Change the harness itself?", ["Yes, this edit", "Yes, whole session", "No"], {
      message: title,
      detail: stripAnsi(detail || head),
      ...(tui?.active ? { view: () => repl.openPager(title, detail) } : {}),
    });
    Object.assign(phase, before, { since: Date.now() });
    if(k === 1) agent.selfAllowed = true;
    return k < 2;
  };
  /* the filter's stop is never remembered ("always"): every interception asks */
  confirmAst = async (info, payload) => {
    const title = "[!] AST Filter Intercepted. Allow execution? (y/n)";
    const detail = astDetail(info);

    /* the three panes read this: reasoning, AST + blocked, the script that runs */
    if(shellRun) shellUi?.attach(shellRun, { ...payload, left: payload.left || shellLeft });
    control?.inspect({ ast: { source: "harness", script: info.script, ast: info.ast, blocked: info.blocked, at: Date.now() } });
    emit("shell", `AST filter intercepted ${info.blocked.length} command(s): ${info.blocked.map(b => b.command).join(", ")}`, "warn", payload);

    if(tui?.active) showPanel(title, detail, { type: "error" });
    else console.log(`${title}\n  ${stripAnsi(detail).split("\n").join("\n  ")}`);

    const before = { ...phase };
    setPhase("you");
    const k = await repl.choose("Allow execution?", ["Yes, run it", "No"], { message: title, detail: stripAnsi(detail), ...(tui?.active ? { view: () => repl.openPager(title, detail) } : {}) });
    Object.assign(phase, before, { since: Date.now() });
    return k === 0;
  };
  chooseRef = (q, options) => repl.choose(q, options, {});
  const askUser = async question => {
    const before = { ...phase };

    setPhase("you");
    try {
      return await repl.ask(question);
    } finally {
      Object.assign(phase, before, { since: Date.now() });
    }
  };

  /* Runs `task` once per item, each in its own fresh two-message
     conversation (system prompt + the task for that one item) - a small
     model is far more reliable on "do this one thing" than on "do this to
     all 20 things" in one ever-growing context. Backs both the /each
     command and the model's own for_each tool. */
  const forEach = async (items, task) => {
    /* in the TUI the items show their tool lines, panes and replies like any turn (quiet hid all of it, verbose mode included); piped they stay short */
    const sub = { ...opts, stream: false, quiet: !tui?.active, maxRounds: Math.min(opts.maxRounds, 12), omitTools: omitToolsFor(task) };
    const hasSlot = /\{item\}|\{\}/.test(task);
    const results = [];

    for(const [i, item] of items.entries()) {
      if(stopRequested) {
        results.push(`(stopped before item ${i + 1} of ${items.length})`);
        break;
      }

      console.log(`[${i + 1}/${items.length}] ${item}`);

      const text = hasSlot ? task.replaceAll("{item}", item).replaceAll("{}", item) : `${task}\n\nItem: ${item}`;
      const subMessages = [
        { role: "system", content: formatSystemPrompt(opts.root) },
        {
          role: "user",
          content: `${text}\n\n(This is one item of a batch: do only this item, and nothing else in the file. Make exactly the change asked for, as short as asked, in your own words - do not copy whole comment blocks from other files. Then reply with one short line saying what you did.)`,
        },
      ];

      try {
        let writes = writeCount;
        const itemOpts = { ...sub, item, commentOnly: isCommentOnly(task) };
        let reply = await runToolLoop(client, subMessages, itemOpts, agent.log, confirmRun, askUser, agent.abortRef);

        /* nothing was written after a tool error: a fresh conversation gets a second try, without an error the
           answer would only be repeated (lib/agent/loop-control.js shouldRetryItem) */
        if(shouldRetryItem({ stopped: stopRequested, wrote: writeCount !== writes, messages: subMessages }) && !itemMissed({ wrote: false, messages: subMessages })) {
          console.log(dim("  (no change made after a tool error - retrying once)"));
          subMessages.length = 2;
          reply = await runToolLoop(client, subMessages, itemOpts, agent.log, confirmRun, askUser, agent.abortRef);
        }

        if(!stopRequested && writeCount === writes && asksForChange(subMessages)) console.log(dim("  (no change made)"));

        const missed = !stopRequested && itemMissed({ wrote: writeCount !== writes, messages: subMessages });

        const summary = (reply || "(no reply)").trim().split("\n")[0].slice(0, 200);
        console.log(dim(`  ${summary}`));
        results.push(`${item}: ${summary}`);

        if(missed) {
          const left = items.length - i - 1;
          console.log(note(`stopped at item ${i + 1}: ${item} was not found${left ? `, ${left} more not run` : ""} - the list may hold invented items`, "warn"));
          if(left)
            results.push(
              `(stopped at item ${i + 1} of ${items.length}: "${item}" does not exist, ${left} items not run - check the list with list_directory or grep, then call for_each again with real items)`,
            );
          break;
        }
      } catch(e) {
        const stopped = e.stopped || stopRequested; /* the abort of the running request arrives as a plain 'interrupted' */
        if(!stopped) PrintError(e);
        results.push(`${item}: ${stopped ? "stopped" : `error: ${e.message}`}`);
        if(stopRequested) break;
      }
    }

    return results.join("\n");
  };

  /* the gateway ran out of models: the round skips and retries by itself (see autoSkipHook) */
  autoSkipHook = {
    client: () => (gateway?.enabled ? client : null),
    skip: async (error, e) => {
      skipError = error;
      skipRetryMs = retryMs(e);
      try {
        await runLine("/model skip");
        return true;
      } finally {
        skipError = null;
        skipRetryMs = null;
      }
    },
  };

  /* one input line: a /command or a prompt for the model */
  /** the /gateway views as functions that return their text (the caller shows it, in the foreground or in the background) */
  const gatewayView = (what, rest) =>
    ({
      usage: () => gateway.usageText(panelInner()),
      status: () => probeGateway(true),
      providers: () => gateway.providersText(panelInner(), exploration, rest.find(w => /^sort:/.test(w))?.slice(5) || "rating"),
      keys: () => {
        const words = rest.filter(w => !/^sort:/.test(w));
        const s = rest.find(w => /^sort:/.test(w));
        if(s) keysSort = s.slice(5) || "use";
        return gateway.keysText(words.join(" "), panelInner(), keysSort);
      },
      forecast: () => gateway.forecastText(panelInner()),
      quota: () => gateway.quotaText(rest.join(" "), panelInner(), exploration),
      models: async () => {
        const av = await loadAvailability(gateway);
        return gateway.modelsText(rest.join(" "), panelInner(), exploration, id => quotaMark(tightestLimit(av, av.byModel.get(id))));
      },
      limits: () => withAvailability(av => limitsText(av, rest.join(" "), panelInner(), exploration)),
      limited: () => withAvailability(av => limitedText(av, rest.join(" "), panelInner(), exploration)),
    })[what];

  /**
   * a report that takes a while(a /gateway view asks the gateway several things) runs in the background: its panel is
   * there at once saying it is loading, the prompt stays free, and the panel fills when the text is ready
   */
  function backgroundReport(prompt, make) {
    const title = prompt.length > 40 ? prompt.slice(0, 39) + "…" : prompt;
    const pane = livePanel(title, dim("loading …"), { type: "info" });
    const t0 = Date.now();

    make()
      .then(text => {
        const out = String(text ?? "");
        control?.output(stripAnsi(out));
        pane.update(`${title} · ${fmtMs(Date.now() - t0)}`, out || "(nothing)");
      })
      .catch(e => pane.update(`${title} · failed`, `\x1b[31m${e.detail ?? e.message}\x1b[0m`, { border: ERROR }));
  }

  const runLine = async line => {
    /* a turn (a prompt, /each) starts with a clear stop flag and leaves with one; a command that only shows something leaves it alone */
    const text = line.trim();
    const turn = !!text && (!text.startsWith("/") || text.startsWith("/each "));
    if(turn) stopRequested = false;

    try {
      return await runLineNow(line);
    } finally {
      if(turn) {
        /* running work projection: the prompt count belongs to the routed model, it resets on a route change */
        const routed = routeMeta()?.model ?? null;
        if(routed !== projRoute) {
          projRoute = routed;
          projTurns = 0;
        } else {
          projTurns++;
        }
        /* waste detection: the turn either made progress (file written / reply sent / tool completed)
           or did not.  we count consecutive steps without progress and warn at thresholds. */
        /* waste is a turn that only repeated calls or did nothing; new information, an edit or a plain answer resets it */
        if(stopRequested || !isLoopWaste({ recent: turnRounds, limit: 1 }) || turnRounds.some(k => k === "newInfo")) {
          wasteSteps = 0;
        } else {
          wasteSteps = Math.min(wasteSteps + 1, 20);
          if(wasteSteps >= 3) emit("loop", wasteLine(wasteSteps), "warn");
          if(wasteSteps >= 15) emit("loop", `runaway: ${wasteSteps} turns without completing`, "bad");
        }
        turnRounds = [];
        stopRequested = false;
      }
      persistState();
    }
  };

  /* waste detection: count consecutive tool steps without progress.
   "progress" means a file was written/edited, a reply was generated,
   or the turn completed normally. 3 such steps without progress triggers
   a warning; 15 total steps without completing also triggers a warning.
   The counter lives in a module‑level let so it survives across turns. */
  let wasteSteps = 0; /* { number of consecutive steps without progress } */

  const runLineNow = async line => {
    const prompt = line.trim();
    if(!prompt) return;

    if(!prompt.startsWith("/") || prompt.startsWith("/each ")) resetJournal();

    /* /each <shell command listing the items, one per line> :: <task, {} = the item> */
    if(prompt.startsWith("/each ")) {
      const [listCmd, task] = prompt.slice("/each ".length).split(/\s+::\s+/);
      if(!listCmd || !task) return void console.log("usage: /each <command that prints one item per line> :: <task, with {} where the item goes>");

      const { output, status } = await runCommand(listCmd, { cwd: opts.root });
      const items = output
        .split("\n")
        .map(l => l.trim())
        .filter(Boolean);
      if(status !== 0 || !items.length) return void console.log(`(no items: exit ${status})\n${output}`);

      const summary = await forEach(items, task);
      agent.messages.push({ role: "user", content: `(ran /each over ${items.length} items: ${task})` }, { role: "assistant", content: summary });
      saveSession();
      return;
    }

    //console.log('ChatREPL', prompt);

    if(prompt === "/exit" || prompt === "/quit") {
      flushState();
      return repl.exit(0);
    }

    if(prompt === "/undo") {
      const undone = undoJournal();
      console.log(undone.length ? `(restored: ${undone.join(", ")})` : "(nothing to undo - no file was changed by the last prompt)");
      return;
    }

    if(prompt === "/diff") {
      const { output } = await runCommand("git diff --stat && git diff", { cwd: opts.root });
      console.log(output || "(no changes)");
      return;
    }

    if(prompt === "/reset") {
      agent.messages.length = agent.baseMessageCount;
      saveSession();
      console.log(note("conversation reset", "ok"));
      return;
    }

    if(prompt === "/clear") {
      // Keep the system prompt (first message if it has role 'system')
      const systemPrompt = agent.messages[0]?.role === "system" ? agent.messages[0] : null;
      agent.messages.length = 0;
      if(systemPrompt) agent.messages.push(systemPrompt);
      agent.baseMessageCount = systemPrompt ? 1 : 0;
      saveSession();
      console.log(note("context cleared", "ok"));
      return;
    }

    if(/^\/(keys|shortcuts)(\s|$)/.test(prompt)) {
      const word = prompt.replace(/^\/\w+\s*/, "").trim();
      const make = () => keysText({ filter: word, color: !piped, keyColor: ACCENT, width: tui?.active ? tui.width - 4 : 0 });
      if(!make()) return void console.log(note(`no section matches "${word}": ${keySectionTitles().join(", ")}`, "warn"));
      if(!tui?.active) return void console.log(make());
      /* live: the table is made again at the new width when the side pane is resized */
      const render = () => panel("keyboard shortcuts", make(), tui.width);
      tui.onPanelWidth(tui.openPanel(render()), render);
      return;
    }

    if(prompt === "/help") {
      if(!tui?.active) return void console.log(HELP_TEXT);
      const render = () => helpPanel(HELP_TEXT, HELP_SECTIONS, tui.width);
      tui.onPanelWidth(tui.openPanel(render()), render);
      return;
    }

    if(prompt === "/redraw") {
      if(!tui?.active) return void console.log(note("redraw needs the TUI"));
      return void tui.redraw();
    }

    if(prompt === "/mouse" || prompt === "/mouse on" || prompt === "/mouse off") {
      if(!tui?.active) return void console.log(note("the mouse needs the TUI"));
      if(prompt !== "/mouse") tui.setMouse(prompt.endsWith("on"));
      return void console.log(`mouse: ${tui.mouse ? "on - the wheel scrolls the transcript, Shift-drag selects text" : "off - the terminal selects text, PgUp/PgDn scroll the transcript"}`);
    }

    if(prompt === "/split" || prompt.startsWith("/split ")) {
      if(!tui?.active) return void console.log(note("the split needs the TUI"));

      /* %N anywhere in the arguments: the pane takes N percent of the terminal (kept inside the bounds; /split %30 alone
         resizes an open pane, or opens the diff pane at that size) */
      const pct = /(?:^|\s)%(\d+(?:\.\d+)?)(?=\s|$)/.exec(prompt);
      const rest = prompt
        .slice("/split".length)
        .replace(/(?:^|\s)%\d+(?:\.\d+)?(?=\s|$)/, " ")
        .trim();
      if(pct) tui.setPaneFrac(+pct[1] / 100);

      let arg = rest || (pct && split.mode ? split.mode : split.mode ? "off" : "diff");
      if(pct && arg === "off") return;
      if(arg === "next" || arg === "prev") {
        const views = ["off", "diff", "git", "status", "net", "quota", "context"];
        arg = views[(views.indexOf(split.mode ?? "off") + (arg === "next" ? 1 : views.length - 1)) % views.length];
      }
      if(!["diff", "git", "status", "net", "quota", "context", "off"].includes(arg)) return void console.log("usage: /split [diff|git|status|net|quota|context|off|next|prev] [%N]");

      clearTimeout(split.timer);
      split.timer = null;
      split.mode = arg === "off" ? null : arg;

      if(arg === "git") await refreshGit();
      if(arg === "status" || arg === "net" || arg === "quota" || arg === "context") {
        const poll = async () => {
          if(split.mode !== arg) return;
          if(arg === "net") {
            try {
              split.sockets = ownSockets();
            } catch(e) {
              split.sockets = [];
            }
            annotateRates(split.sockets);
          }
          tui.drawPane();
          split.timer = setTimeout(poll, pollDelay(net.active.length));
        };
        await poll();
      }

      if(!tui.setPane(split.mode ? paneLines : null) && split.mode) {
        split.mode = null;
        return void console.log(note("the window is too narrow for a split, 80 columns at least"));
      }
      return;
    }

    if(prompt === "/proxy" || prompt.startsWith("/proxy ")) {
      if(!gateway?.enabled || gateway.isBridge) return void console.log(note("no freellmapi gateway: the endpoint does not answer /v1/usage the freellmapi way"));

      const arg = prompt.slice("/proxy".length).trim();
      await loadProxy(false);
      const url = proxyInfo.settings?.url;

      if(arg === "auto" || arg.startsWith("auto ")) {
        const v = arg.slice(4).trim();
        if(v === "on") opts.noAutoProxy = false;
        else if(v === "off") opts.noAutoProxy = true;
        else if(v) return void console.log("usage: /proxy auto [on|off]");
        if(!opts.noAutoProxy && v === "on") autoProxy("switched on");
        return void console.log(
          note(
            `automatic proxy routing is ${opts.noAutoProxy ? "off" : "on"}: the keys of keyless providers, and of providers with several keys while they are IP-limited, go through the socks proxy by themselves (other keys go direct)${opts.noAutoProxy ? " (/proxy auto on)" : ""}`,
          ),
        );
      }

      if(arg === "keyless" || arg.startsWith("keyless ")) return void (await keylessProxy(arg.slice("keyless".length).trim()));

      if(arg === "on" || arg === "off") {
        if(!proxyInfo.settings) return void console.log(red("error: proxy settings need a dashboard session: /gateway login"));
        if(arg === "on" && !url) return void console.log(red("error: the gateway has no proxy URL set (dashboard: Settings, Proxy)"));

        try {
          proxyInfo.settings = await setProxyEnabled(gateway, arg === "on");
          emit("proxy", `the gateway's upstream proxy is switched ${arg}`, "warn");
          noteIpChange();
          recheckAfterIpChange();
        } catch(e) {
          return void console.log(red(`error: ${e.detail ?? e.message.split("\n")[0]}`));
        }

        tui?.drawStatus();
        return void console.log(`${waveNote(`gateway proxy ${arg === "on" ? "on" : "off"}`)}\n${proxyText(agent.stats)}`);
      }

      if((arg === "probe" || arg === "exit") && !url) return void console.log(red("error: the gateway has no proxy set"));

      if(arg === "exit") {
        const avBefore = availability;
        const keys = gateway.hasLimits ? await gateway.api("/api/keys").catch(() => []) : [];
        const before = await exitIp(url);
        try {
          await newExit({ host: torHost(url) });
        } catch(e) {
          return void PrintError(e);
        }
        const after = await exitAfterNewnym(() => exitIp(url), before);
        proxyInfo.exits = [before ?? "?", after ?? "?"];
        lastExit = { ip: after, at: Date.now() };
        emit("proxy", `exit address ${before ?? "?"} -> ${after ?? "?"}`, before !== after ? "good" : "warn");
        console.log(ipChangePanel({ before, after, direct: (await externalIp({ proxy: null }).catch(() => null))?.ip ?? null, groups: ipGroups(avBefore, keys) }, tui?.width ?? 100));
        if(before !== after) {
          noteIpChange();
          recheckAfterIpChange();
        }
      }

      if(arg === "probe" || arg === "exit") {
        proxyInfo.measuring = true;
        tui?.drawStatus();
        try {
          proxyInfo.probe = await measure(url);
        } finally {
          proxyInfo.measuring = false;
        }
        tui?.drawStatus();
      } else if(arg) return void console.log("usage: /proxy [on|off|auto [on|off]|probe|exit|keyless [apply|clear|fix]]");

      return void console.log(proxyText(agent.stats));
    }

    if(prompt === "/view" || prompt.startsWith("/view ")) {
      const n = +prompt.slice(5).trim() || panels.length;
      const p = panels[n - 1];
      if(!p) return void console.log(panels.length ? `(panels are 1-${panels.length})` : "(no panel shown yet)");
      return void repl.openPager(`#${n} ${p.title}`, p.text);
    }

    if(prompt === "/uptime") return void console.log(note(`up ${fmtMs(Date.now() - SESSION_T0)} (since ${new Date(SESSION_T0).toTimeString().slice(0, 8)}) pid ${getpid()}`));

    if(prompt === "/about") return void (tui?.active ? showBanner() : console.log(keyValue(aboutRows()).join("\n")));

    if(prompt === "/cd" || prompt.startsWith("/cd ")) {
      const arg = prompt.slice("/cd".length).trim();
      if(!arg) return void console.log(note(`root: ${opts.root}`));
      if(arg === "-" && !agent.prevRoot) return void console.log(note("no previous directory", "warn"));

      const dir = arg === "-" ? agent.prevRoot : resolveDir(opts.root, arg);
      if(fileMode(dir) !== S_IFDIR) return void console.log(red(`error: ${dir}: not a directory`));

      agent.prevRoot = opts.root;
      opts.root = dir;
      agent.rootsList = addRoot(agent.rootsList, realRoot(dir), "cd");
      agent.log.cd(realRoot(agent.prevRoot), realRoot(dir));
      retargetHarness(dir);
      agent.sentFiles.setRoot(opts.root);
      agent.fileExchange.setRoot(opts.root);
      control?.update({ root: opts.root });

      /* the system prompt's QuickJS notes and the project scan describe the old root */
      if(isDefaultSystem(agent.messages[0], agent.prevRoot)) agent.messages[0].content = formatSystemPrompt(opts.root) + systemNotes(opts.root, opts.model);
      else if(agent.messages[0]?.role === "system" && agent.prevRoot.length > 1 && agent.messages[0].content.includes(agent.prevRoot))
        console.log(note("System prompt context is now stale (it names the old root). Run /system default or /system <text> to set the new context.", "warn"));

      /* the scan (layout, README, CMakeLists) of the new root replaces the old one, or is added to a resumed session that has none */
      const scan = agent.messages.findIndex(m => m.role === "user" && m.content.startsWith("(automatic project scan"));
      if(scan >= 0 || (!opts.failsafe && opts.label !== "bridge")) {
        const projectContext = await gatherProjectContext(opts.root);
        const content = `(automatic project scan at session start)\n\n${projectContext}`;
        if(scan >= 0) agent.messages[scan].content = content;
        else
          agent.messages.splice(
            agent.messages[0]?.role === "system" ? 1 : 0,
            0,
            { role: "user", content },
            { role: "assistant", content: "Got it - I have the project's layout and README/CMakeLists.txt contents above." },
          );
        agent.log.toolResults(projectContext);
      }

      saveSession();
      console.log(note(`root: ${opts.root}`));
      return;
    }

    if(prompt === "/status") {
      const uptimeS = Math.round((Date.now() - startedAt) / 1000);
      const t = agent.stats.totals();
      const last = agent.stats.last();
      console.log(
        [
          `model:    ${opts.provider}/${opts.model} @ ${endpoint}${opts.stream ? " (streaming)" : ""}${gateway?.enabled ? " (freellmapi gateway)" : ""}`,
          ...(last ? [`last:     ${routeLine(last)}`] : []),
          `usage:    ${t.requests} requests, ${fmtNum(t.total)} tokens (${fmtNum(t.prompt)} prompt, ${fmtNum(t.completion)} completion) - /usage for details`,
          `root:     ${opts.root}`,
          `messages: ${agent.messages.length - agent.baseMessageCount} (${agent.messages.length} incl. system prompt + project scan)`,
          `log:      ${agent.log.path}`,
          `uptime:   ${uptimeS}s`,
        ].join("\n"),
      );
      return;
    }

    if(prompt === "/mode" || prompt.startsWith("/mode ")) {
      const arg = prompt.slice("/mode".length).trim();
      if(arg && !MODES.includes(arg)) return void console.log(red(`error: no mode "${arg}" (${MODES.join(", ")})`));
      if(arg) setMode(arg);
      return void console.log(`mode: ${opts.mode} - ${MODE_INFO[opts.mode]}`);
    }

    if(prompt === "/verbose" || prompt === "/verbose on" || prompt === "/verbose off") {
      if(prompt !== "/verbose") setVerbose(prompt.endsWith("on"));
      tui?.drawStatus();
      return void console.log(`verbose: ${ui.verbose ? "on" : "off"}`);
    }

    if(/^\/(remote-control|listen)(\s|$)/.test(prompt)) {
      const arg = prompt.replace(/^\/\S+/, "").trim();

      if(arg === "off") {
        if(!control) return void console.log(note("no control socket open", "warn"));
        control.close();
        control = null;
        tui?.drawStatus();
        return void console.log(note("control socket closed"));
      }

      if(control) return void console.log(note(`control socket already open: ${control.path}, session name: ${opts.name}`));
      startControl(arg ? resolveDir(".", arg) : undefined);
      return;
    }

    if(prompt === "/queue" || prompt.startsWith("/queue ")) {
      const r = queueCommand(repl, prompt.slice("/queue".length));
      return void console.log(r.kind === "error" ? red(r.text) : r.kind === "dim" ? dim(r.text) : r.text);
    }

    if(prompt === "/sessions" || prompt.startsWith("/sessions ")) {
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

    if(prompt === "/env" || prompt === "/env forget") {
      if(prompt === "/env forget")
        return void console.log(note(forgetEnvRecord(cacheKey) ? "environment record deleted (this process keeps its variables; a start that has them set records them again)" : "nothing recorded"));
      const inEnv = envNames.filter(n => getenv(n));
      return void console.log(
        `used by ${opts.label ?? opts.provider}: ${envNames.join(", ") || "(none)"}\nset now: ${inEnv.join(", ") || "(none)"}\nrecorded for this session (${cacheKey}, values masked):\n${envText(readEnvRecord(cacheKey))}`,
      );
    }

    /* /theme: the palette editor (TUI), `list` prints the colours, `reset` puts the defaults back and saves */
    if(prompt === "/theme" || prompt.startsWith("/theme ")) {
      const arg = prompt.slice("/theme".length).trim();
      if(arg && arg !== "list" && arg !== "reset") return void console.log("usage: /theme [list|reset]");

      if(arg === "reset") {
        loadTheme({});
        return void console.log(note(saveTheme() ? "the default colours are back (theme.json emptied)" : "the default colours are back for this run (theme.json could not be written)"));
      }

      if(!arg && !piped && repl.openThemeEditor()) return;

      return void console.log(THEME_ENTRIES.map(themeListLine).join("\n"));
    }

    if(prompt === "/rename" || prompt.startsWith("/rename ")) {
      /* no argument: a new funny name */
      const name = prompt.slice("/rename".length).trim() || funnyName(listSessions().map(s => s.name));
      if(!/^[\w.:@+-]+$/.test(name)) return void console.log(red("error: a session name is letters, digits and . _ : @ + - only"));
      if(listSessions().some(s => s.name === name && s.pid !== getpid())) return void console.log(red(`error: another session is already called "${name}"`));

      opts.name = name;
      control?.update({ name });
      tui?.drawStatus();
      return void console.log(note(`session name: ${name}${control ? "" : " - takes effect with /remote-control"}`));
    }

    if(prompt === "/triage" || prompt.startsWith("/triage ")) {
      const words = prompt.slice("/triage".length).trim().split(/\s+/).filter(Boolean);
      const here = words[0] === "here";
      const handoff = words[0] === "handoff";
      const dir = scriptArgs[0].replace(/[^/]*$/, "") || "./";
      const script = [`${dir}tools/triage.js`, `${dir}../share/phalanx/triage.js`].find(f => fileMode(f) !== 0);
      if(!script) return void console.log("/triage: tools/triage.js not found (run phalanx from the source tree or install it)");

      if(handoff) {
        const n = Math.max(1, +words[1] || 3);
        const run = await runCommand(`qjsm '${script}' --json --incidents ${n}`, { timeoutMs: 60000 });
        let data;
        try {
          data = JSON.parse(run.output);
        } catch(e) {
          return void console.log(`/triage handoff: the script gave no JSON: ${run.output.slice(0, 200)}`);
        }

        const have = ollamaModels() ?? [];
        const model = [opts.localModel, "qwen3:4b-instruct"].find(m => m && have.includes(m)) ?? have[0];
        const items = [];
        let client = null;

        if(model) client = watchNet(new OllamaClient({ ...opts, model, host: "localhost", port: 11434 }), "triage reading");
        else console.log("/triage handoff: no local Ollama model, the incidents go without a reading");

        try {
          for(const incident of data.incidents) {
            if(tui?.active) setPhase("sub-agent", { tool: `/triage handoff: ${incident.id}` });
            let reading = null;

            try {
              const reply = client ? await client.chat([{ role: "user", content: readingPrompt(incident) }], { max_tokens: 300 }) : null;
              reading = parseReading(reply?.content);
            } catch(e) {
              console.log(`/triage handoff: ${incident.id}: ${(e.detail ?? e.message ?? String(e)).split("\n")[0].slice(0, 100)}`);
            }

            items.push({ incident, reading });
          }
        } finally {
          client?.destroy();
          if(tui?.active) setPhase("idle");
        }

        return void console.log(buildTriageHandoff({ scope: data.scope, table: data.table, items, model: model ?? "no model" }));
      }

      const args = here ? ["--session", usageSession, "--all", ...words.slice(1)] : words.length ? words : ["--incidents", "2", "--max-chars", "6000"];
      const r = await runCommand(`qjsm '${script}' ${args.map(a => `'${a.replace(/'/g, "'\\''")}'`).join(" ")}`, { timeoutMs: 60000 });
      return void console.log(r.output.trimEnd());
    }

    if(prompt === "/usage" || prompt.startsWith("/usage ") || prompt === "-u" || prompt.startsWith("-u ")) {
      const mode = prompt.replace(/^(\/usage|-u)\s*/, "").trim() || "day";
      if(mode === "stats" || mode === "summary") {
        return void console.log(agent.stats.summary());
      }
      let keyData = null;
      if(gatewayRef?.dashboard) {
        try {
          keyData = await loadKeyData(gatewayRef);
        } catch(e) {}
      }
      return void console.log(formatUsageWhichKeyRegainsQuota(keyData, mode));
    }

    /* /events [KIND|WORD] [N]: the recent background events (exploration, gateway inspection, failover) */
    if(prompt === "/events" || prompt.startsWith("/events ")) {
      const words = prompt.slice("/events".length).trim().split(/\s+/).filter(Boolean);
      const n = +words.find(w => /^\d+$/.test(w)) || 40;
      return void console.log(eventsText({ n, filter: words.filter(w => !/^\d+$/.test(w)).join(" ") }));
    }

    /* /usage history [DAYS]: the requests of earlier sessions, from usage.jsonl in the cache directory */
    if(prompt === "/usage history" || prompt.startsWith("/usage history ")) {
      const days = Math.max(1, +prompt.slice("/usage history".length).trim() || 7);
      const past = new UsageStats();
      past.records = readUsage({ origin: gatewayRef?.enabled ? gatewayRef.origin : undefined, sinceMs: Date.now() - days * 86400e3 });
      return void console.log(past.summary(`last ${days} day${days > 1 ? "s" : ""}`));
    }

    /* /budget [N|off]: the token budget of this run (--token-budget) */
    if(prompt === "/budget" || prompt.startsWith("/budget ")) {
      const arg = prompt.slice("/budget".length).trim();
      if(/^requests(\s|$)/.test(arg)) {
        const v = arg.slice(8).trim();
        if(v === "off") opts.requestReserve = 0;
        else if(/^\d+$/.test(v)) opts.requestReserve = +v;
        else if(v) return void console.log(red("usage: /budget requests [N|off]"));

        const w = requestWindow();
        return void console.log(
          `request reserve: ${opts.requestReserve > 0 ? `${opts.requestReserve} requests` : "off"}${w ? `; ${w.route}: ${w.used} of ${w.limit} requests used today` : "; this route has no day limit"}`,
        );
      }
      if(arg === "off") opts.tokenBudget = 0;
      else if(/^\d+$/.test(arg)) opts.tokenBudget = +arg;
      else if(arg) return void console.log(red("usage: /budget [N|off]"));

      const spent = spentTokens();
      return void console.log(
        opts.tokenBudget > 0
          ? `token budget: ${fmtNum(spent)} of ${fmtNum(opts.tokenBudget)} tokens spent (${Math.round((100 * spent) / opts.tokenBudget)}%)`
          : `token budget: off, ${fmtNum(spent)} tokens spent in this run`,
      );
    }

    if(prompt === "/quota") {
      const data = quotaData(agent.stats.records);
      return void console.log(data && tui?.active && !piped ? quotaPanel(data, tui.width) : quotaText(agent.stats.records));
    }

    if(prompt === "/last" || prompt.startsWith("/last ")) {
      const n = +prompt.slice(5).trim() || 0;
      return void console.log(formatMeta(agent.stats.get(n)));
    }

    if(prompt === "/requests" || prompt.startsWith("/requests ")) return void console.log(agent.stats.recent(+prompt.slice(9).trim() || 10));

    if(prompt === "/gateway" || prompt.startsWith("/gateway ") || prompt === "-g" || prompt.startsWith("-g ")) {
      const restCmd = prompt.replace(/^(\/gateway|-g)\s*/, "").trim();
      if(restCmd === "can" || restCmd === "can-i-keep-going" || restCmd === "check") {
        const route = routeMeta()?.model || opts.model;
        return void console.log(formatGatewayCanIKeepGoing(gateway, availability, route));
      }

      if(!gateway?.enabled) return void console.log(note("no freellmapi gateway: the endpoint does not answer /v1/usage"));

      const [what = "usage", ...rest] = prompt.slice("/gateway".length).trim().split(/\s+/).filter(Boolean);

      if(what === "login" && gateway.isBridge) return void console.log(note("a chat-bridge has no dashboard: /gateway usage, providers, forecast, limits, limited and models are its questions"));

      if(what === "login") {
        const ok = await gateway.login({ cdp: { host: opts.cdpHost, port: opts.cdpPort, open: true } });
        if(ok) await Promise.all([gateway.refresh(true), loadProxy(true)]);
        tui?.drawStatus();
        return void console.log(ok ? `(dashboard session from ${gateway.tokenSource}: per-model quotas on)` : `(${gateway.dashboardNote})`);
      }

      const show = gatewayView(what, rest);
      if(!show)
        return void console.log(
          "usage: /gateway [usage|status|providers [sort:rating|use]|keys [all|FILTER] [sort:use|requests|quota|ok|status|provider|id]|forecast|quota [FILTER]|limits [FILTER]|limited [FILTER]|models [FILTER]|login]",
        );

      try {
        console.log(await show());
      } catch(e) {
        console.log(red(`error: ${e.detail ?? e.message}`));
      }
      return;
    }

    if(prompt === "/model" || prompt.startsWith("/model ") || prompt === "-m" || prompt.startsWith("-m ")) {
      let arg = prompt.replace(/^(\/model|-m)\s*/, "").trim();

      if(arg === "when" || arg === "when-does-it-come-back" || arg.startsWith("when ")) {
        const filter = arg.startsWith("when ") ? arg.slice(5).trim() : "";
        return void console.log(formatModelWhenDoesItComeBack(availability, filter));
      }

      if(!arg) return void console.log(`${opts.provider}/${opts.model} @ ${endpoint}`);

      /* openai: whatever the endpoint lists, if it lists at all (a
         chat-bridge does, with availability; plain servers may not) */
      const remote = opts.provider === "openai" ? await client.listModels().catch(() => null) : null;
      const known = opts.provider === "ollama" ? ollamaModels() : remote ? remote.map(m => m.name) : null;

      unavailableModels = new Set((remote ?? []).filter(m => m.available === false).map(m => m.name));
      if(remote && !gatewayRef?.enabled) modelNamesCache = remote.filter(m => m.available !== false).map(m => m.name);

      if(arg === "list" || arg === "list all") {
        if(remote) return void (await showModelList(remote, null, opts.provider, arg === "list all"));
        if(known) return void (await showModelList(null, known, opts.provider, arg === "list all"));
        return void console.log(note("model list is only available for --provider ollama and openai endpoints that serve /models"));
      }

      if(arg === "key" || arg.startsWith("key:")) return void (await keyScopeCommand(arg));

      /* /model scope [off]: show or lift the list set by /model a,b,c */
      if(arg === "scope" || arg === "scope off") {
        if(arg === "scope off") {
          modelScope.names = [];
          modelScope.set = null;
          emit("failover", "the model list restriction is lifted");
          tui?.drawStatus();
          return void console.log(note("the model list restriction is lifted: /model next and the failover pick from every model again"));
        }
        return void console.log(
          modelScope.set
            ? card(
                "📋",
                `model list: ${modelScope.names.length} models`,
                [...modelScope.names.map(n => `${fgHex(strengthColor(tierOf(n)), n)} ${ratingCell(rateOf(n))}`), dim("/model scope off lifts it")],
                ACCENT,
              )
            : note("no model list is set: /model a,b,c restricts /model next, /model skip and the failover to those models"),
        );
      }

      /* /model sweep: /model a,b,c with the usable models of the last /model explore sweep */
      if(arg === "sweep") {
        if(!lastSweep.length) return void console.log(note("no sweep has found usable models yet: /model explore PATTERN sweeps some"));
        if(lastSweep.length === 1) arg = lastSweep[0];
        else {
          arg = lastSweep.join(",");
          console.log(dim(`/model ${arg}`));
        }
      }

      /* /model a,b,c: the first becomes the model, /model next, /model skip, the standby and the failover pick from these only */
      if(/^[^\s,:*]+(,[^\s,:*]+)+$/.test(arg)) {
        const names = [...new Set(arg.split(","))];
        const av = await loadAvailability(gatewayRef).catch(() => null);
        const unknown = names.filter(n => (av ? !av.byModel.has(n) : known ? !known.includes(n) : false));
        if(unknown.length) return void console.log(red(`error: not a model of the endpoint: ${unknown.join(", ")} (/model list)`));
        modelScope.names = names;
        modelScope.set = new Set(names);
        emit("failover", `the model choice is restricted to ${names.length} models: ${names.join(", ")}`);
        console.log(
          card(
            "📋",
            `model list: ${bold(String(names.length))} models`,
            [...names.map(n => `${fgHex(strengthColor(tierOf(n)), n)} ${ratingCell(rateOf(n))}`), dim("/model next, /model skip and the failover pick from these; /model scope off lifts it")],
            ACCENT,
          ),
        );
        tui?.drawStatus();
        arg = names.includes(opts.model) ? opts.model : sortByRating(names)[0];
        if(arg === opts.model) return;
      }

      /* /model explore PATTERN.. : a sweep of the READY models that match (a glob with *, else a part of the name), probed again
         through both tiers whatever is cached, ratings updated, then the ranking */
      if(arg === "explore" || arg.startsWith("explore ")) {
        const rawWords = arg.slice(7).trim().split(/\s+/).filter(Boolean);
        /* options: --tier0 (no context probe), --workers N (models asked at once) */
        const tier0 = rawWords.includes("--tier0");
        const wi = rawWords.indexOf("--workers");
        const workers = wi >= 0 ? Math.max(1, Math.min(8, parseInt(rawWords[wi + 1], 10) || 2)) : 2;
        const words = rawWords.filter((w, i) => w !== "--tier0" && w !== "--workers" && !(wi >= 0 && i === wi + 1));
        const exact = new Set(availability?.byModel.keys() ?? []);
        /* a word that is exactly a model id (from the /model health selection) matches that model only */
        const pats = words.map(p =>
          exact.has(p)
            ? new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")}$`)
            : new RegExp(p.includes("*") ? `^${p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$` : p.replace(/[.+?^${}()|[\]\\*]/g, "\\$&"), "i"),
        );
        if(!pats.length)
          return void console.log(
            note(
              "usage: /model explore [--tier0] [--workers N] PATTERN [PATTERN..] - e.g. /model explore nemotron* (a glob with *, else a part of the name); probes the READY models that match again, updates their ratings",
            ),
          );
        const av = await loadAvailability(gatewayRef);
        if(!av) return void console.log("No dashboard session. Cannot explore.");
        exploration ??= new Exploration(gatewayRef.origin);
        ratings ??= new Ratings(gatewayRef.origin);

        const hits = [...av.byModel].filter(([id]) => id !== "auto" && id !== "fusion" && !id.startsWith("auto:") && inKeysOnly(id) && pats.some(r => r.test(id)));
        const ready = hits.filter(([, e]) => !e.blocked && !e.permanent && e.until == null && e.status !== "needsKey").map(([id]) => id);
        const skipped = hits.length - ready.length;
        if(!hits.length) return void console.log(note(`no model matches ${arg.slice(7).trim()}`));
        if(!ready.length)
          return void console.log(note(`${hits.length} models match, none is ready now (limited or without a key): /gateway limited ${arg.slice(7).trim().split(/\s+/)[0].replace(/\*/g, "")}`));

        await refreshExplored(av);
        const tools = {};
        for(const m of gateway?.modelsCached() ?? []) if(typeof m.capabilities?.tools === "boolean") tools[m.id] = m.capabilities.tools;
        const all = new Set(ready);
        const deep = id => (!tier0 && all.has(id) ? deepBudget(modelInfo(id, gatewayRef).ctx) : 0);
        console.log(
          card(
            "🧹",
            `sweep: ${bold(String(ready.length))} model${ready.length === 1 ? "" : "s"} matching ${arg.slice(7).trim()}`,
            [
              ...ready.slice(0, 12).map(id => `${fgHex(strengthColor(tierOf(id)), id)} ${ratingCell(rateOf(id))}`),
              ...(ready.length > 12 ? [dim(`… ${ready.length - 12} more`)] : []),
              ...(skipped ? [`${fgHex(SPENT, `${skipped} skipped`)} ${dim("limited or without a key")}`] : []),
              dim("both tiers, ratings updated, 2 at a time"),
            ],
            ACCENT,
          ),
        );
        emit("explore", `sweep of ${ready.length} models matching ${arg.slice(7).trim()}`);

        exploration.run(ready, makeExploreClient, {
          ...exploreOrder(),
          concurrency: workers,
          tools,
          deep,
          force: true,
          diagnose: diagnoseModel,
          onEvent: exploreEvent,
          onResult: explored,
          onDone: ({ explored: n, usable }) => {
            exploreLanes = [];
            tui?.drawStatus();
            emit("explore", `sweep finished: ${usable} of ${n} models usable${costText(exploration.cost()) ? ` (${costText(exploration.cost())})` : ""}`, usable ? "good" : "warn");
            const rows = sortByRating(ready);
            const table = fitTable(
              panelInner(),
              () => [
                ["rate", "model", "probe", "says"].map(h => `\x1b[1m${h}\x1b[0m`),
                ...rows.map(id => {
                  const [pr, says] = probeCells(exploration, id);
                  return [ratingCell(rateOf(id)), `\x1b[1m${fgHex(strengthColor(tierOf(id)), id)}\x1b[0m`, pr, says];
                }),
              ],
              [1, 3],
              [3],
            );
            backgroundReport(
              "/model explore",
              async () =>
                `${note(`sweep finished: ${usable} of ${n} usable, best rated first - /model next chooses among them`)}\n${table}${(() => {
                  /* the usable ones: tier 0 passed, tier 1 (when run) passed too, best rated first */
                  const good = rows.filter(id => {
                    const e = exploration.get(id);
                    return e?.ok && (!e.deep || e.deep.ok);
                  });
                  lastSweep = good;
                  return good.length
                    ? `\n${card("🧭", `use them: ${good.length} usable model${good.length === 1 ? "" : "s"}`, [...good.map(id => `${fgHex(strengthColor(tierOf(id)), id)} ${ratingCell(rateOf(id))}`), `${dim("type")} ${fgHex(ARROWS, "/model sweep")} ${dim("to restrict /model next, /model skip and the failover to them; /model scope off lifts it")}`], ARROWS)}`
                    : "";
                })()}`,
            );
          },
        });
        return;
      }

      if(arg === "health") {
        const av = await loadAvailability(gatewayRef);
        if(!av) {
          console.log("No dashboard session. Cannot load health.");
          return;
        }
        /* async exploration: every READY model is explored in the background (what is it, does it obey a system prompt, does it call tools), the results cached */
        exploration ??= new Exploration(gatewayRef.origin);
        ratings ??= new Ratings(gatewayRef.origin);
        const ready = [...av.byModel]
          .filter(([id, e]) => !e.blocked && !e.permanent && e.until == null && e.status !== "needsKey" && id !== "auto" && id !== "fusion" && !id.startsWith("auto:") && inKeyScope(id))
          .map(([id]) => id);
        await refreshExplored(av);
        const tools = {};
        for(const m of gateway?.modelsCached() ?? []) if(typeof m.capabilities?.tools === "boolean") tools[m.id] = m.capabilities.tools;
        const queued = exploration.run(ready, makeExploreClient, {
          ...exploreOrder(),
          tools,
          deep: deepFor(ready),
          diagnose: diagnoseModel,
          onEvent: exploreEvent,
          onResult: explored,
          onDone: ({ explored: n, usable }) => {
            exploreLanes = [];
            emit("explore", `exploration finished: ${usable} of ${n} models usable`, usable ? "good" : "warn");
            tui?.drawStatus();
            console.log(note(`async exploration: ${usable} of ${n} models usable (/model health shows them)`));
          },
        });
        if(queued) emit("explore", `${queued} ready models are explored in the background`);
        if(queued) console.log(dim(`probe: ${queued} ready models are being explored in the background, /model health again shows the results`));
        if(costText(exploration.cost())) console.log(dim(costText(exploration.cost())));
        const { rows, header } = modelStatusTable(av, exploration, modelInfo, rateOf);
        const width = repl.tui ? repl.tui.cols : (ttyGetWinSize(1)?.[0] ?? 100);
        /* fits the terminal: Model never truncates; Says/Probe give up width first;
           on a narrow terminal Tokens/month, Context and Probe drop out before Model */
        const hasProbe = header.length > 8;
        /* flex: the columns cut with an ellipsis when the table is too wide, the widest first: Says(9), the long
           text, and Quota / Reset(5), whose rare long entries are dates; without probe also Providers(7).
           Model, Status, Providers and Probe keep their width; what still does not fit is dropped (below). */
        const flex = hasProbe ? [9, 5] : [5, 7];
        /* drop: columns removed entirely when width is insufficient (lower priority first).
           Tokens/month(4), Context(3) drop before Probe(8) and Says(9).
           Model(0) is never dropped. */
        const drop = hasProbe ? [4, 3, 9, 8] : [4, 3];
        /* in the TUI the rows can be marked (a cursor and a box take 5 cells in front) */
        /* the header cells show the focused column (inverse) and the filters (amber) of the full-screen list */
        const headCell = (h, i, focus, filters) => {
          const f = filters?.get(i);
          const text = `${h}${f ? `⌕${f}` : ""}`;
          return focus === i ? `\x1b[7m ${text}▏\x1b[0m` : f ? `\x1b[1;33m${text}\x1b[0m` : `\x1b[1m${h}\x1b[0m`;
        };
        const build = ({ rows: vis = rows.map((_, i) => i), focus = null, filters = null } = {}) =>
          fitTable(
            repl.tui ? width - 7 : width - 2,
            () => [header.map((h, i) => headCell(h, i, focus, filters)), ...vis.map(r => [rows[r][0].length > 36 ? `${rows[r][0].slice(0, 35)}…` : rows[r][0], ...rows[r].slice(1)])],
            flex,
            drop,
          );
        const table = rows.length ? build() : "(no models with health data)";
        if(repl.tui) {
          repl.openPager(
            "model health",
            table,
            rows.length
              ? {
                  select: {
                    ids: rows.map(r => r[0]),
                    columns: header,
                    cell: (r, c) => String(rows[r][c] ?? "").replace(/\x1b\[[0-9;]*m/g, ""),
                    build,
                    actions: { "\r": ["use", "use as model list"], e: ["explore", "explore"] },
                    onAction: (name, ids) => repl.restoreQueue([name === "explore" ? `/model explore ${ids.join(" ")}` : `/model ${ids.join(",")}`]),
                  },
                }
              : {},
          );
        } else {
          console.log(table);
        }
        return;
      }

      /* /model skip [pattern] and /model unskip [pattern]: skip the active or
         last-routed model (no args) or every model matching a pattern, with a
         10m cooldown, and move on to the next non-skipped one. */
      /* /model next: choose among the models that are more or less sure to work, without skipping the current one */
      if(arg === "next") {
        if(gateway?.hasLimits && (!availability || Date.now() - availability.at > 5000)) availability = await loadAvailability(gateway).catch(() => availability);
        const fresh = gateway?.enabled ? await client.listModels().catch(() => remote) : remote;
        const usable = getFilteredModels(known, fresh).filter(
          m => m.name !== opts.model && m.available && !m.limited?.blocked && m.status !== "exhausted" && !exploration?.spentUntil(m.name) && (m.tools !== false || opts.noTools),
        );
        const cands = likelyModels(usable, 60, Date.now(), true, opts.requestReserve ?? 3);
        if(!cands.length) return void console.log(note("no model is rated well and verified enough to suggest: /model list shows them all", "warn"));

        const i = piped ? 0 : await repl.choose("Switch to which model?", [...cands.map(c => c.cells), `none: stay on ${opts.model}`], { drop: [5, 3] });
        if(i === cands.length) return void console.log(note(`staying on ${opts.model}`));

        const to = cands[i].name;
        if(standbyReady() && standby.id === to) standbyHook.switchTo(to);
        opts.model = to;
        client.model = to;
        rememberModel();
        repl.setPromptName(to);
        control?.update({ model: to });
        tui?.drawStatus();
        return void console.log(note(`switching to ${modelName(to)}`));
      }

      if(arg === "skip" || arg.startsWith("skip ") || arg === "unskip" || arg.startsWith("unskip ")) {
        const [verb, pattern] = arg.split(/\s+/);
        const wasAuto = /^auto(:|$)/.test(opts.model);
        let target = pattern || (opts.model !== "auto" ? opts.model : (agent.stats.last()?.routedVia ?? agent.stats.last()?.model ?? "auto"));

        /* a route like kilo/nvidia/nemotron-3-ultra-550b-a55b:free names the provider row: the catalog id it belongs to */
        if(!pattern && known && !known.includes(target)) target = known.find(n => target.includes(`/${n}`)) ?? known.find(n => target.split("/").pop().startsWith(n)) ?? target;

        /* the gateway ran out of models ("All models rate-limited ... Attempt trail: kilo/x key1: rate_limit; ..."):
           a bare /model skip then drops every model of the providers that failed, not just the last one */
        let spent = verb === "skip" && !pattern ? exhaustedPlatforms(skipError ?? agent.stats.last()?.error) : [];

        /* "All models exhausted: 1 route checked" names no trail: the providers behind the pinned (or last routed) model are the spent ones */
        if(verb === "skip" && !pattern && !spent.length && isExhaustedError(skipError ?? agent.stats.last()?.error)) spent = availability?.byModel.get(target)?.platforms ?? [];
        let byProvider = 0;
        let hop = null; /* an automatic skip is one line, printed with the next model (hopLine) */
        if(spent.length) {
          const names = (known ?? []).filter(m => {
            const ps = availability?.byModel.get(m)?.platforms ?? [];
            return ps.length && ps.every(p => spent.includes(p)) && availability?.byModel.get(m)?.blocked !== false;
          });
          for(const m of names) (skipModel(m, "provider exhausted", skipRetryMs ?? SKIP_COOLDOWN_MS, true), byProvider++); /* the names come from `known`: no lookup per model */
          if(byProvider) {
            const err = skipError ?? agent.stats.last()?.error ?? "";
            const why = isUpstreamFailure(err) ? "every route failed upstream" : /quota|exhausted/i.test(err) && !/rate.?limit/i.test(err) ? "quota used up" : "rate limited";
            const ends = names.map(m => availability?.byModel.get(m)?.until).filter(Boolean);
            const resets = ends.length ? `, back ${untilText(Math.min(...ends))}` : "";
            if(skipError) hop = { from: target, why, providers: spent, count: byProvider, back: resets.replace(/^, /, "") };
            else
              console.log(
                note(
                  `the gateway ran out of models (${why}): skipped the ${byProvider} model(s) of ${spent.join(", ")}${resets}; asked again in ${Math.ceil((skipRetryMs ?? SKIP_COOLDOWN_MS) / 60000)} min at the earliest`,
                  "skip",
                ),
              );
          }
        }

        if(verb === "skip" && byProvider) {
          /* done above */
        } else if(verb === "skip") {
          /* the real cause when the round skips by itself, 'manual' only when the user typed it */
          const cause = !skipError
            ? "manual"
            : /model_not_found|no longer available/i.test(skipError)
              ? "no longer available"
              : isUpstreamFailure(skipError)
                ? "every route failed upstream"
                : isExhaustedError(skipError) || /rate_limit_exceeded|keys are paused/i.test(skipError)
                  ? "rate limited or quota used up"
                  : String(skipError).split("\n")[0].slice(0, 60);
          const n = skipModels(target, cause, known, skipRetryMs ?? SKIP_COOLDOWN_MS);
          if(!n) return void console.log(red(`error: no model matches "${target}"`));
          if(skipError && n === 1) hop = { from: target, via: servedVia(target), why: `${cause}, skipped ${Math.ceil((skipRetryMs ?? SKIP_COOLDOWN_MS) / 60000)}m` };
          else console.log(note(n === 1 ? skipNote(target, cause) : `skipped ${n} models matching "${target}": ${[...skippedModels].map(([m]) => m).join(", ")}`, "skip"));
        } else {
          const n = unskipModels(target);
          if(!n) return void console.log(red(`error: "${target}" is not skipped`));
          console.log(dim(`unskipped ${n} model(s) matching "${target}"`));
          return;
        }

        /* immediately switch to the next highest-ranked non-skipped model */
        cleanupSkips();
        /* what the gateway says now: a stale picture would pin another model of the exhausted provider */
        if(gateway?.hasLimits && (!availability || Date.now() - availability.at > 5000)) availability = await loadAvailability(gateway).catch(() => availability);
        cleanupSkips();
        const fresh = gateway?.enabled ? await client.listModels().catch(() => remote) : remote;
        /* the next model: the warm standby while it is still usable, else the best rated one (getFilteredModels sorts by rating) */
        const usableNext = getFilteredModels(known, fresh).filter(m => m.name !== opts.model && m.available && !m.limited?.blocked && m.status !== "exhausted" && (m.tools !== false || opts.noTools));
        const warm = standbyReady() && !standby.bad.has(standby.id) ? usableNext.find(m => m.name === standby.id) : null;
        let next = warm ?? usableNext[0];

        /* typed by the user (not a round skipping by itself): choose among the models that are more or less sure to work */
        const manual = verb === "skip" && !skipError && !pattern;
        if(manual && usableNext.length > 1 && !piped) {
          const cands = likelyModels(usableNext, 60, Date.now(), true, opts.requestReserve ?? 3);
          if(cands.length > 1) {
            const i = await repl.choose(`${opts.model} is skipped - which model next?`, [...cands.map(c => c.cells), `none: stay on ${opts.model}`], { drop: [5, 3] });
            if(i === cands.length) return void console.log(note(`staying on ${opts.model} (it stays marked as skipped for 10 minutes)`));
            next = usableNext.find(m => m.name === cands[i].name) ?? next;
          }
        }

        if(next) {
          if(standbyReady() && standby.id === next.name) standbyHook.switchTo(next.name);
          opts.model = next.name;
          client.model = next.name;
          rememberModel();
          repl.setPromptName(next.name);
          control?.update({ model: next.name });
          const rating = rateOf(next.name);
          emit(
            "failover",
            `switching to ${next.name} (${standby.state === "used" && standby.id === next.name ? "the warm standby" : "best rated"}${rating != null ? `, rating ${rating}` : ""})`,
            "good",
          );
          if(hop) console.log(hopText({ ...hop, next: next.name, rating }));
          else
            console.log(
              note(`switching to ${modelName(next.name)} (${standby.state === "used" && standby.id === next.name ? "the warm standby" : "best rated"}${rating != null ? `, rating ${rating}` : ""})`),
            );
        } else {
          if(hop) console.log(hopText(hop));
          else console.log(note("no other model available to switch to", "warn"));
        }
        if(wasAuto && next) console.log(waveNote("the gateway has no exclusion: skipping pins the next best model, /route auto hands the choice back"));
        return;
      }

      /* glob pattern: /model qwen* cycles through every matching model on each
         repeat, /model qwen* again picks the next one */
      if(keyScope.models && !isModelGlob(arg) && !/^\d+$/.test(arg) && !keyScope.models.has(arg))
        return void console.log(red(`error: ${arg} is outside the key selection ${keyScope.ids.join(", ")} (/model key:off lifts it)`));

      if(isModelGlob(arg)) {
        const found = modelsForGlob(arg, known);
        if(!found.length) return void console.log(red(`error: no model matches "${arg}" (/model list shows the installed ones)`));

        /* an exhausted model is not cycled to: only how many were left out is said */
        if(gateway?.hasLimits && (!availability || Date.now() - availability.at > 30000)) availability = await loadAvailability(gateway).catch(() => availability);
        const matches = found.filter(n => !availability?.byModel.get(n)?.blocked && !exploration?.spentUntil(n));
        const left = found.length - matches.length;
        if(!matches.length)
          return void console.log(
            red(
              `error: all ${found.length} model${found.length === 1 ? "" : "s"} matching "${arg}" ${found.length === 1 ? "is" : "are"} exhausted right now (/gateway limited ${arg.replace(/\*/g, "")} shows when they are back)`,
            ),
          );

        /* advance within the same pattern; a fresh pattern (or one now
           matching a different set) restarts at the first match */
        if(!modelCycle || modelCycle.pattern !== arg || modelCycle.matches.join("\0") !== matches.join("\0")) {
          modelCycle = { pattern: arg, matches, index: 0 };
          saveSessionState(cacheKey, { modelPattern: arg });
        } else {
          modelCycle.index = (modelCycle.index + 1) % matches.length;
        }
        arg = matches[modelCycle.index];

        const ofN = matches.length === 1 ? " (only model matching)" : ` (${modelCycle.index + 1} of ${matches.length})`;
        console.log(note(`pattern "${modelCycle.pattern}" matched: ${matches.map(modelName).join(", ")}${left ? ` (${left} exhausted left out)` : ""} - switching to ${modelName(arg)}${ofN}`));
      } else {
        if(gateway?.hasLimits && (!availability || Date.now() - availability.at > 30000)) availability = await loadAvailability(gateway).catch(() => null);
        const lim = availability?.byModel.get(arg);
        if(lim?.blocked) return void console.log(red(`error: ${arg} is limited right now (${kindsText(lim)}), back: ${backText(lim, availability.at)} - /model list shows when`));

        if(gatewayRef && unavailableModels.has(arg)) return void console.log(red(`error: ${arg} has no key or is disabled in the gateway - /model list all shows such models`));

        /* only models already installed (or offered): switching never pulls one */
        if(known && !known.includes(arg) && !known.includes(`${arg}:latest`)) return void console.log(red(`error: no such model "${arg}" (/model list shows the installed ones)`));
        modelCycle = null; /* an exact switch resets any pattern cycle */
      }

      opts.model = arg;
      client.model = arg;
      rememberModel();
      repl.setPromptName(arg);
      control?.update({ model: arg });
      await updateCtxWindow();
      console.log(note(`model: ${opts.provider}/${arg} - the conversation so far is kept`));
      if(opts.provider === "ollama") console.log(dim(await thinkNote(client)));
      return;
    }

    if(prompt === "/provider" || prompt.startsWith("/provider ")) {
      const arg = prompt.slice("/provider".length).trim();
      if(!arg) return void console.log(`current provider: ${opts.label ?? opts.provider}`);
      if(!["ollama", "gemini", "openai", "freellm", "bridge"].includes(arg)) {
        return void console.log(red(`error: unknown provider "${arg}" (ollama, gemini, openai, freellm, bridge)`));
      }
      /* the client, endpoint and key all depend on the provider: start a new process with it */
      console.log(waveNote(`restarting with --provider ${arg}, the conversation is kept`));
      console.log(red(await restartHook({ provider: arg })));
      return;
    }

    if(prompt === "/fallback" || prompt.startsWith("/fallback ")) {
      const arg = prompt.slice("/fallback".length).trim();
      if(!arg) {
        if(opts.fallbackModel) return void console.log(`fallback model: ${opts.fallbackModel}`);
        return void console.log("no fallback model set");
      }
      if(arg === "off" || arg === "none") {
        opts.fallbackModel = undefined;
        return void console.log("fallback model disabled");
      }
      opts.fallbackModel = arg;
      console.log(`fallback model set to: ${arg}`);
      return;
    }

    if(prompt === "/standby" || prompt.startsWith("/standby ")) {
      if(!gateway?.enabled) return void console.log(note("/standby needs a freellmapi gateway: --provider freellm"));
      const arg = prompt.slice("/standby".length).trim();

      const show = () => {
        const age = standby.at ? `${Math.round((Date.now() - standby.at) / 1000)}s ago` : "-";
        const lines = [waveNote(`standby  ${standby.on ? standby.state : "off"}${standby.pinned ? " (pinned)" : ""}`)];
        if(standby.id)
          lines.push(`  ${dim("model")}    ${standby.id}${standby.name && standby.name !== standby.id ? ` (${standby.name})` : ""}${standby.servedBy ? `, served by ${standby.servedBy}` : ""}`);
        if(standby.state === "ready") lines.push(`  ${dim("probe")}    answered in ${fmtMs(standby.ms)}, tool calls ${standby.toolOk ? "work" : "not seen (usable as a chat model only)"}, ${age}`);
        if(standby.error) lines.push(`  ${dim("error")}    ${standby.error}`);
        if(standby.bad.size) lines.push(`  ${dim("set aside")} ${[...standby.bad.keys()].join(", ")} (failed their probe, retried in 10 min)`);
        lines.push(`  ${dim("use")}      /standby switch, spawn_agent with model "standby"; /standby probe | on | off | MODEL | auto`);
        return lines.join("\n");
      };

      if(!arg) return void console.log(show());

      if(arg === "off") {
        standby.on = false;
        standby.state = "off";
        return void console.log(show());
      }

      if(arg === "switch") {
        if(!standbyReady()) return void console.log(red("error: no standby model is ready (/standby probe)"));
        const from = opts.model;
        standbyHook.switchTo(standby.id);
        console.log(`${waveNote(`switched ${from} -> ${opts.model}, the conversation is kept`)}`);
        refreshStandby(true).catch(() => {});
        return;
      }

      if(arg === "on" || arg === "probe" || arg === "auto" || (arg && !["on", "probe", "auto"].includes(arg))) {
        standby.on = true;
        if(arg === "auto") standby.pinned = null;
        else if(arg !== "on" && arg !== "probe") {
          if(unavailableModels.has(arg)) return void console.log(red(`error: ${arg} has no key or is disabled in the gateway`));
          standby.pinned = arg;
          standby.bad.delete(arg);
        }

        console.log(note("probing ..."));
        await refreshStandby(true);
        return void console.log(show());
      }
    }

    if(prompt === "/skill" || prompt.startsWith("/skill ")) {
      const [first = "", ...more] = prompt.slice("/skill".length).trim().split(/\s+/).filter(Boolean);
      const loadedNames = () => agent.messages.filter(m => m.role === "user" && typeof m.content === "string" && m.content.startsWith('(skill "')).map(m => /^\(skill "([^"]+)"/.exec(m.content)[1]);

      if(!first) {
        const all = listSkills();
        if(!all.length)
          return void console.log(
            note(
              `no skills: ${skillDirs()
                .map(d => d.path)
                .join(" or ")} hold SKILL.md directories`,
            ),
          );

        const have = new Set(loadedNames());
        const w = listWidth();
        const lines = compactTable(
          [["skill", "from", "description"], ...all.map(sk => [`${have.has(sk.name) ? "● " : ""}${sk.name}`, sk.source, sk.description || "-"])],
          w,
          2,
          [28, 6, 0],
          (r, c, text) => (r === 0 ? `\x1b[1m${text}\x1b[0m` : c === 0 ? fgHex(ACCENT, text) : dim(text)),
        );
        console.log(`${waveNote(`${all.length} skills${have.size ? `, ${have.size} loaded (●)` : ""}`)}\n${lines.join("\n")}\n${dim("/skill NAME [request] loads one, /skill off NAME unloads it")}`);
        return;
      }

      if(first === "loaded") return void console.log(loadedNames().length ? loadedNames().join(", ") : "(no skill loaded)");

      if(first === "off" || first === "unload") {
        const marker = more[0] ? skillMarker(more[0]) : '(skill "';
        const before = agent.messages.length;
        for(let i = agent.messages.length - 1; i >= 0; i--)
          if(agent.messages[i].role === "user" && typeof agent.messages[i].content === "string" && agent.messages[i].content.startsWith(marker)) agent.messages.splice(i, 1);
        if(agent.messages.length === before) return void console.log(dim(more[0] ? `(skill "${more[0]}" is not loaded)` : "(no skill loaded)"));
        saveSession();
        return void console.log(waveNote(`unloaded ${before - agent.messages.length} skill${before - agent.messages.length > 1 ? "s" : ""}`));
      }

      const sk = findSkill(first);
      if(!sk) return void console.log(red(`error: no skill "${first}" (/skill lists them)`));
      if(sk.ambiguous) return void console.log(red(`error: "${first}" matches ${sk.ambiguous.join(", ")}`));

      /* the newest copy replaces an older one, so reloading does not pile up */
      for(let i = agent.messages.length - 1; i >= 0; i--)
        if(agent.messages[i].role === "user" && typeof agent.messages[i].content === "string" && agent.messages[i].content.startsWith(skillMarker(sk.name))) agent.messages.splice(i, 1);
      agent.messages.push({ role: "user", content: skillMessage(sk) });
      saveSession();
      console.log(waveNote(`skill ${sk.name} loaded (${fmtNum(sk.body.length)} chars${sk.cut ? ", cut" : ""}) from ${sk.path}`));

      /* /skill NAME request...: then the request is an ordinary prompt */
      if(more.length) return runLine(more.join(" "));
      return;
    }

    if(prompt === "/config" || prompt.startsWith("/config ")) {
      const [verb = "", key, ...value] = prompt.slice("/config".length).trim().split(/\s+/).filter(Boolean);

      if(verb === "set" || verb === "unset") {
        if(!key) return void console.log(`usage: /config ${verb} KEY${verb === "set" ? " VALUE" : ""}   (${Object.keys(SETTINGS).join(", ")})`);
        const err = verb === "set" ? (value.length ? setSetting(key, value.join(" ")) : `usage: /config set ${key} VALUE`) : unsetSetting(key);
        if(err) return void console.log(red(`error: ${err}`));
        return void console.log(waveNote(`${verb === "set" ? `${key} = ${value.join(" ")}` : `${key} unset`} in ${settingsPath()}, used by the next start (a command-line option still wins)`));
      }

      if(verb) return void console.log("usage: /config [set KEY VALUE|unset KEY]");

      const saved = globalSettings();
      const rows = Object.keys(SETTINGS).map(k => [k, k in saved ? String(saved[k]) : dim("-"), String(opts[k] ?? "")]);
      return void console.log(
        `${waveNote(`config  ${configDir()}`)}\n${formatTable([["setting", "saved", "now"], ...rows])}\n${dim("settings.json holds defaults for the options, delegates.json what the sub-agent models did")}`,
      );
    }

    if(prompt === "/agents" || prompt.startsWith("/agents ")) {
      const [verb = "list", arg] = prompt.slice("/agents".length).trim().split(/\s+/).filter(Boolean);
      const rows = bgAgents.list();

      if(verb === "show") {
        const r = arg && bgAgents.get(arg);
        if(!r) return void console.log(arg ? red(`error: no sub-agent ${arg}`) : "usage: /agents show ID");
        return void console.log(
          `${r.id}  ${r.kind}  ${r.state === "running" ? "running" : r.ok ? "done" : "failed"}  ${(r.ms / 1000).toFixed(0)} s\n${dim("task")}  ${r.task}\n${r.state === "running" ? dim("no result yet") : r.text}`,
        );
      }

      const states = { running: r => r.state === "running", done: r => r.state !== "running" && r.ok, failed: r => r.state !== "running" && !r.ok };
      const pick = verb === "list" ? states[arg] : null;
      if(verb !== "list" || (arg && !pick)) return void console.log("usage: /agents [list [running|done|failed]|show ID]");

      const shown = pick ? rows.filter(pick) : rows;
      if(!shown.length) return void console.log(note(rows.length ? `no ${arg} sub-agents` : "no background sub-agents (spawn_agent with background: true starts one)"));

      return void console.log(
        formatTable([
          ["id", "kind", "state", "s", "task"],
          ...shown.map(r => [r.id, r.kind, r.state === "running" ? "running" : r.ok ? "done" : "failed", String((r.ms / 1000).toFixed(0)), r.task.slice(0, 60)]),
        ]),
      );
    }

    if(prompt === "/bounded" || prompt.startsWith("/bounded ")) {
      const arg = prompt.slice("/bounded".length).trim();
      const profileBounded = !!profileFor(statsRef?.last()?.routedVia ?? client?.model ?? opts.model)?.bounded;
      
      if(!arg) {
        opts.bounded = !(opts.bounded ?? profileBounded);
      } else if(arg === "on") {
        opts.bounded = true;
      } else if(arg === "off") {
        opts.bounded = false;
      } else if(arg === "auto") {
        opts.bounded = undefined;
      } else {
        return void console.log("usage: /bounded [on|off|auto]");
      }
      const on = opts.bounded ?? profileBounded;
      console.log(note(`bounded: ${on ? "on" : "off"} (${opts.bounded === undefined ? "auto/profile" : "manual"})`));
      return;
    }

    if(prompt === "/delegate" || prompt.startsWith("/delegate ")) {
      const [verb = "", ...rest] = prompt.slice("/delegate".length).trim().split(/\s+/).filter(Boolean);
      /* `ollama/MODEL` is a model of the local Ollama server whatever the primary's provider is: keyed `ollama:MODEL` */
      const key = id => (/^ollama\//.test(id) ? `ollama:${plainModel(id)}` : (id = plainModel(id)).includes(":") && /^(openai|freellm|ollama|bridge|gemini):/.test(id) ? id : delegateKey(opts, id));
      const plain = id => id.replace(/^[a-z]+:/, "");
      const refreshPrompt = () => {
        if(isDefaultSystem(agent.messages[0], opts.root)) agent.messages[0].content = formatSystemPrompt(opts.root) + systemNotes(opts.root, opts.model);
        else if(agent.messages[0]?.role === "system") agent.messages[0].content = withDelegateNote(agent.messages[0].content, opts.model);
      };

      if(verb === "on" || verb === "off") {
        delegates.enabled = verb === "on";
        refreshPrompt();
        return void console.log(waveNote(`delegation ${verb}${verb === "on" ? "" : ": the model is no longer told it may delegate, spawn_agent still works"}`));
      }

      if(verb === "add") {
        if(!rest[0]) return void console.log("usage: /delegate add MODEL [docs|build|summary|repetitive|other ...]  (the kinds it is pinned for)");
        const kinds = rest.slice(1).filter(k => KINDS.includes(k));
        delegates.add(key(rest[0]), kinds);
        delegateCache.at = 0;
        refreshPrompt();
        return void console.log(waveNote(`${rest[0]} is a delegate${kinds.length ? ` for ${kinds.join(", ")}` : ""}`));
      }

      if(verb === "remove" || verb === "ban" || verb === "unban") {
        if(!rest[0]) return void console.log(`usage: /delegate ${verb} MODEL`);
        if(verb === "remove") delegates.remove(key(rest[0]));
        else delegates.ban(key(rest[0]), verb === "ban");
        delegateCache.at = 0;
        refreshPrompt();
        return void console.log(
          waveNote(`${rest[0]} ${verb === "remove" ? "removed from the delegates set by hand" : verb === "ban" ? "will not get delegated work" : "may get delegated work again"}`),
        );
      }

      if(verb === "pin") {
        if(!KINDS.includes(rest[0])) return void console.log(`usage: /delegate pin ${KINDS.join("|")} [MODEL]  (no MODEL unpins)`);
        delegates.pin(rest[0], rest[1] ? key(rest[1]) : null);
        return void console.log(waveNote(rest[1] ? `${rest[1]} leads for ${rest[0]}` : `${rest[0]} is chosen by memory again`));
      }

      if(verb === "good" || verb === "bad") {
        const target = rest[0] ? { id: key(rest[0]), kind: rest[1] && KINDS.includes(rest[1]) ? rest[1] : (lastDelegate?.kind ?? "other") } : lastDelegate;
        if(!target) return void console.log(red("error: no delegated run yet (or name a model: /delegate good MODEL [KIND])"));
        delegates.vote(target.id, target.kind, verb === "good" ? 1 : -1);
        return void console.log(waveNote(`noted: ${plain(target.id)} did ${verb} work for ${target.kind}`));
      }

      if(verb === "forget") {
        delegates.forget();
        return void console.log(waveNote("the memory of delegated runs is cleared (set-by-hand delegates stay)"));
      }

      if(verb) return void console.log("usage: /delegate [on|off|add MODEL [KIND..]|remove MODEL|pin KIND [MODEL]|ban MODEL|unban MODEL|good|bad|forget]");

      const cands = await delegateCandidates(opts);
      const lines = [waveNote(`delegation  ${delegates.enabled ? (delegateNotesOn ? "on, the model is told it may delegate" : "on, but off for this provider or mode") : "off"}`)];

      for(const kind of KINDS) {
        const ranked = delegates
          .rank(
            kind,
            cands.map(id => delegateKey(opts, id)),
          )
          .slice(0, 3);
        lines.push(
          `  ${dim(kind.padEnd(11))}${ranked.length ? ranked.map(r => `${plain(r.id)}${r.pinned ? " (pinned)" : ""}${r.tried ? ` ${r.ok}/${r.ok + r.fail}` : ""}`).join(", ") : "(no candidate: the primary model does it itself)"}`,
        );
      }

      const peerList = findPeers({ root: opts.root, selfPid: getpid(), all: true });
      lines.push(
        `  ${dim("workers".padEnd(11))}${peerList.length ? peerList.map(p => `${p.name} (${p.provider}/${p.model}${p.worker ? "" : ", not a worker: no /reset"})`).join(", ") : `(none on this project: phalanx --worker --provider gemini --root ${opts.root})`}`,
      );

      const mem = memoryLines(delegates, fmtMs);
      if(mem.length) lines.push("", dim("memory:"), ...mem.map(l => `  ${l}`));
      if(delegates.data.banned.length) lines.push("", `${dim("banned")}  ${delegates.data.banned.map(plain).join(", ")}`);
      lines.push(
        "",
        dim(
          `candidates are found on the ${opts.provider === "openai" ? "gateway" : "Ollama host"}: reliable, fast, tool-capable, not the strongest; /delegate add MODEL pins your own. File: ${configDir()}/delegates.json`,
        ),
      );
      return void console.log(lines.join("\n"));
    }

    if(prompt === "/restart" || prompt === "/restart force") {
      const force = prompt === "/restart force";
      console.log(waveNote(force ? "restarting now with the current session state (no check)" : "restarting with the current session state"));
      console.log(red(await restartHook(force ? { force } : undefined)));
      return;
    }

    if(prompt === "/route" || prompt.startsWith("/route ")) {
      const arg = prompt.slice("/route".length).trim();
      if(!gateway?.enabled) return void console.log(note("/route needs a gateway that routes: --provider freellm, or a chat-bridge"));
      if(keyScope.models && arg && arg !== "list" && arg !== "new")
        return void console.log(red(`error: the model selection is restricted to the keys ${keyScope.ids.join(", ")}, the gateway's own routing would leave it (/model key:off lifts it)`));

      const last = agent.stats.last();
      const sticky = opts.sessionId ? `x-session-id ${opts.sessionId}` : "-";

      if(!arg) {
        const axis = /^auto:(smart|fast|cheap|reliable|balanced)$/.exec(opts.model)?.[1];
        const mode =
          opts.model === "auto"
            ? "the active fallback chain"
            : axis
              ? `all models, ${ROUTE_AXES.find(([n]) => n === axis)[1]}`
              : opts.model.startsWith("auto:")
                ? `profile "${opts.model.slice(5)}"`
                : "pinned: only this model, no failover to others";
        return void console.log(
          [
            `${waveNote(`routing  ${opts.model}`)}`,
            `  ${dim("means")}    ${mode}`,
            `  ${dim("last")}     ${last ? `${routeLine(last.meta ?? last)}${last.fallbacks ? ` (${last.fallbacks} fallback${last.fallbacks > 1 ? "s" : ""} before it)` : ""}` : "(no reply yet)"}`,
            `  ${dim("sticky")}   ${sticky}`,
            `  ${dim("change")}   /route list, /route smart|fast|cheap|reliable|balanced|auto, /route profile NAME, /route MODEL`,
          ].join("\n"),
        );
      }

      const remote = await client.listModels().catch(() => []);

      if(arg === "list") {
        const profiles = remote.filter(m => m.name.startsWith("auto:"));
        const rows = [["route", "what it does", "now"]];
        rows.push(["auto", "the gateway's active fallback chain", opts.model === "auto" ? "◀" : ""]);
        for(const [name, text] of ROUTE_AXES) rows.push([`/route ${name}`, text, opts.model === `auto:${name}` ? "◀" : ""]);
        for(const m of profiles.filter(m => !ROUTE_AXES.some(([n]) => `auto:${n}` === m.name)))
          rows.push([`/route profile ${m.name.slice(5)}`, `named chain${m.available ? "" : " (nothing can serve it now)"}`, opts.model === m.name ? "◀" : ""]);
        rows.push(["/route MODEL", "pin one model; no failover to others", !opts.model.startsWith("auto") && opts.model !== "fusion" ? "◀" : ""]);
        return void console.log(formatTable(rows));
      }

      if(arg === "new") {
        opts.sessionId = `phalanx-${Date.now().toString(36)}-${getpid().toString(36)}`;
        client.extraHeaders = gatewayHeaders(opts.sessionId);
        return void console.log(waveNote(`sticky routing restarts: ${opts.sessionId}`));
      }

      const target = routeTarget(arg);
      const ok = target === "auto" || target === "fusion" || remote.some(m => m.name === target) || ROUTE_AXES.some(([n]) => `auto:${n}` === target);
      if(!ok) return void console.log(red(`error: the gateway does not list "${target}" (/route list; a profile is /route profile NAME)`));

      opts.model = client.model = target;
      repl.setPromptName(target);
      control?.update({ model: target });
      await updateCtxWindow();
      return void console.log(waveNote(`routing: ${target}${!target.startsWith("auto") && target !== "fusion" ? " (pinned, the gateway will not switch to another model)" : ""}`));
    }

    if(prompt === "/compact" || prompt.startsWith("/compact ")) {
      const keep = prompt.slice("/compact".length).trim();
      await compactHook(agent.messages, { force: true, keepTurns: keep ? +keep : undefined });
      return;
    }

    if(prompt === "/handoff-model" || prompt.startsWith("/handoff-model ")) {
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

    if(prompt === "/brief" || prompt.startsWith("/brief ")) {
      const arg = prompt.slice("/brief".length).trim();

      if(arg === "show") {
        const last = lastBrief(opts.root);
        return void console.log(last ? `${last.brief}\n\n${dim(`${last.brief.length} chars, by ${last.by}, ${new Date(last.at).toLocaleString()}`)}` : note("no brief yet: /brief builds one"));
      }

      /* /brief save [FILE]: the last brief to a file (FILE relative to the working directory, else <YYYY-MM-DD-HHMMSS>-brief.txt there) */
      if(arg === "save" || arg.startsWith("save ")) {
        const last = lastBrief(opts.root);
        if(!last) return void console.log(note("no brief yet: /brief builds one"));

        const given = expandHome(unquote(arg.slice("save".length).trim()));
        const ts = new Date().toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "");
        const path = given ? (given.startsWith("/") ? given : `${getcwd()[0]}/${given}`) : `${getcwd()[0]}/${ts}-brief.txt`;
        const f = fopen(path, "w");
        if(!f) return void console.log(red(`(cannot write ${path})`));

        f.puts(`${last.brief}\n`);
        f.close();
        return void console.log(`\x1b[32m✓ Brief saved to:\x1b[0m ${path} ${dim(`(${last.brief.length} chars)`)}`);
      }

      /* /brief from FILE [CHARS]: only the doc files FILE names (and those name), no tree, no source */
      const fromM = /^from\s+(\S.*?)(?:\s+(\d+))?$/.exec(arg);
      if(/^from(\s|$)/.test(arg) && !fromM) return void console.log(note("usage: /brief from FILE [CHARS]"));
      const fromFile = fromM ? expandHome(unquote(fromM[1])) : null;
      const explore = /^explore(\s|$)/.test(arg);
      const sizeArg = fromM ? (fromM[2] ?? "") : explore ? arg.slice("explore".length).trim() : arg;
      const chars = /^\d+$/.test(sizeArg) ? +sizeArg : briefSize(ctxWindowNow ?? opts.numCtx);
      const model = opts.handoffModel ?? HANDOFF_MODEL;
      console.log(
        waveNote(
          `brief: ${chars} chars for ${opts.model}${/^\d+$/.test(sizeArg) ? "" : ` (a ${fmtNum(ctxWindowNow ?? opts.numCtx)}-token window)`}, ${explore ? "explored" : fromFile ? `from the files named in ${relPaths(fromFile)}, condensed` : "condensed"} by ${model} ...`,
        ),
      );

      let cancelled = false;
      agent.abortRef.current = () => {
        cancelled = true;
        stopBrief?.();
        return true;
      };
      let stopBrief = null;
      let briefError = null;

      let r;
      let steps = null;
      try {
        steps = stepLog(relPaths(`brief ${arg}`.trim()));
        const watch = {
          show: relPaths,
          onError: e => (briefError = e),
          onProgress: l => steps.add(relPaths(l)),
          onStep: ev => steps.onStep(ev.text ? { ...ev, text: relPaths(ev.text) } : ev),
          register: stop => (stopBrief = stop),
          onClient: c => watchNet(traceChat(c, localTrace("brief")), "brief"),
        };
        if(fromFile) {
          const x = await briefFrom(fromFile, { size: chars, model, host: opts.host, port: opts.port, cwd: opts.root, ...watch });
          if(x?.missing.length) console.log(note(`not found or not a doc: ${relPaths(x.missing.slice(0, 8).join(", "))}${x.missing.length > 8 ? ` (+${x.missing.length - 8})` : ""}`));
          if(x && !x.brief) return void console.log(note(`${relPaths(fromFile)} names no readable doc files`));
          if(x) {
            storeBrief(opts.root, x.brief, model);
            r = { brief: x.brief, files: x.files, by: model };
          }
        }
        if(explore) {
          const x = await exploreProject(opts.root, { size: chars, model, host: opts.host, port: opts.port, ...watch });
          if(x) {
            storeBrief(opts.root, x.brief, model);
            r = { brief: x.brief, files: x.reads, by: model, explored: x };
          } else if(!cancelled) console.log(note("explore failed, condensing the documents instead"));
        }
        if(!cancelled && !fromFile)
          r ??= await buildBrief(opts.root, {
            onError: e => (briefError = e),
            size: chars,
            model,
            host: opts.host,
            port: opts.port,
            refresh: arg === "refresh",
            onProgress: line => steps.add(line),
            onStep: steps.onStep,
            register: stop => (stopBrief = stop),
            onClient: c => watchNet(traceChat(c, localTrace("brief")), "brief"),
          });
      } finally {
        steps?.close();
        agent.abortRef.current = null;
      }

      if(cancelled) return void console.log(waveNote("brief cancelled"));
      if(!r) {
        /* the cause, as the client raised it: "timed out after 4m" means the server was stuck or looping */
        const why = briefError
          ? String(briefError.message ?? briefError)
              .split("\n")[0]
              .slice(0, 160)
          : [...net.records].reverse().find(x => x.label === "brief" && x.meta.error)?.meta.error;
        return void console.log(red(`error: ${model} failed${why ? `: ${why}` : ""} (ollama running? the model installed? another session using it?)`));
      }

      /* it replaces the automatic scan, else it becomes the base messages */
      const at = agent.messages.findIndex((m, i) => i < agent.baseMessageCount && m.role === "user" && /^\((automatic project scan|project brief)/.test(m.content ?? ""));
      r.brief = relPaths(r.brief); /* safety net: paths inside the documents' own text */
      const content = `(project brief, compiled on request)\n\n${r.brief}`;

      if(at >= 0) agent.messages[at] = { ...agent.messages[at], content };
      else {
        agent.messages.splice(agent.baseMessageCount, 0, { role: "user", content }, { role: "assistant", content: "Got it - I have the project brief above." });
        agent.baseMessageCount += 2;
      }

      saveSession();
      console.log(
        waveNote(
          `brief in place: ${r.brief.length} chars from ${r.files} ${r.explored ? `files read in ${r.explored.rounds} rounds, ~${fmtNum(r.explored.tokens)} tokens` : "documents"}${r.cached ? " (cached)" : ""}; /brief show prints it, /brief refresh rebuilds, /brief CHARS sets the size`,
        ),
      );
      return;
    }

    if(prompt === "/handoff" || prompt.startsWith("/handoff ")) {
      await handoffHook(agent.messages, prompt.slice("/handoff".length).trim());
      return;
    }

    if(prompt === "/tools") {
      console.log(TOOLS.map(t => wrapHanging((t.function?.name ?? t.name).padEnd(14) + " ", (t.function?.description ?? t.description ?? "").split("\n")[0])).join("\n"));
      return;
    }

    if(prompt === "/system" || prompt.startsWith("/system ")) {
      const arg = prompt.slice("/system".length).trim();
      const has = agent.messages[0]?.role === "system";
      const defaultPrompt = formatSystemPrompt(opts.root) + systemNotes(opts.root, opts.model);

      if(!arg) return void console.log(has ? agent.messages[0].content : "(no system prompt)");

      let text;
      let m;
      if(arg === "off") text = null;
      else if((m = /^default(?:\s+(\d+)(?:-(\d+))?)?$/.exec(arg))) {
        /* optionally only lines start[-end] (1-based) of the default prompt */
        const lines = defaultPrompt.split("\n");
        text = m[1] ? lines.slice(m[1] - 1, m[2] ? +m[2] : +m[1]).join("\n") : defaultPrompt;
      } else if(arg.startsWith("file ")) {
        text = loadFile(arg.slice(5).trim());
        if(text === null) return void console.log(red(`error: cannot read ${arg.slice(5).trim()}`));
      } else if(arg.startsWith("+")) text = (has ? agent.messages[0].content + "\n" : "") + arg.slice(1).trim();
      else text = arg;

      if(text !== null && !/^default\b/.test(arg)) text = withDelegateNote(text, opts.model);

      if(has) {
        if(text === null) {
          agent.messages.shift();
          agent.baseMessageCount = Math.max(0, agent.baseMessageCount - 1);
        } else agent.messages[0].content = text;
      } else if(text !== null) {
        agent.messages.unshift({ role: "system", content: text });
        agent.baseMessageCount++;
      }

      saveSession();
      console.log(text === null ? "(system prompt removed)" : `(system prompt set: ${text.length} chars)`);
      return;
    }

    if(prompt === "/stream" || prompt === "/stream on" || prompt === "/stream off") {
      if(prompt !== "/stream") opts.stream = prompt.endsWith("on");
      console.log(`streaming: ${opts.stream ? "on" : "off"}`);
      return;
    }

    if(prompt === "/files") {
      console.log(agent.fileExchange.dump());
      return;
    }

    /* /context usage: where the model's window goes, as a grid and a table per category */
    if(prompt === "/context" || prompt === "/context usage") {
      const used = contextUsage({
        messages: agent.messages,
        baseMessageCount: agent.baseMessageCount,
        tools: TOOLS.filter(x => toolAllowed(opts.mode, x.name)),
        window: ctxWindowNow ?? 0,
        compactAt: opts.compactAt,
      });
      const last = statsRef?.last();
      console.log(renderContextUsage(used, { cols: repl.tui ? repl.tui.cols : (ttyGetWinSize(1)?.[0] ?? 100), lastPrompt: last?.usage?.prompt ?? 0, model: opts.model }));
      return;
    }

    if(prompt === "/context tools") {
      if(opts.debug) console.log(agent.messages.filter(isToolMessage));
      else console.log(summarizeToolCalls(agent.messages) || "(no tool calls yet)");
      return;
    }

    if(prompt === "/log tools") {
      const turns = agent.messages.slice(agent.baseMessageCount);
      if(opts.debug) console.log(turns.filter(isToolMessage));
      else console.log(summarizeToolCalls(turns) || "(no tool calls yet)");
      return;
    }

    /* /context show|save|copy SELECTION [FILE]: messages of the context in full (SELECTION: 1, #1, 1-3, 1,4 or all) */
    if(/^\/context\s+\S/.test(prompt) && prompt !== "/context all") {
      const { verb, sel, rest: args } = parseContextArgs(prompt);

      if(!verb) {
        console.log(
          note(
            "/context [show|save|copy] SELECTION [FILE] - SELECTION is a message number as in /context all (1, #1, 1-3, 1,4, all); show opens the full text, save writes it to FILE (default <YYYY-MM-DD-HHMMSS>-context.txt in the working directory), copy puts it on the clipboard",
            "info",
          ),
        );
        return;
      }

      const picked = sel === null ? null : messageSelection(sel, agent.messages.length);

      if(!picked)
        return void console.log(note(`no such message: ${sel ?? args.join(" ")} (the context has ${agent.messages.length}, numbered 0-${agent.messages.length - 1}; /context all lists them)`, "warn"));

      const text = picked.map(i => messageText(agent.messages[i], i)).join("\n\n");
      const title = `context ${picked.length === agent.messages.length ? "all" : picked.map(i => `[${i}]`).join(" ")} · ${text.length} chars`;

      if(verb === "show") {
        if(tui?.active) repl.openPager(title, text);
        else console.log(text);
        return;
      }

      if(verb === "copy") return void copyText(text, "Context");

      const given = expandHome(unquote(args.join(" ")));
      const ts = new Date().toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "");
      const path = given ? (given.startsWith("/") ? given : `${getcwd()[0]}/${given}`) : `${getcwd()[0]}/${ts}-context.txt`;
      const f = fopen(path, "w");
      if(!f) return void console.log(red(`(cannot write ${path})`));

      f.puts(`${text}\n`);
      f.close();
      return void console.log(`\x1b[32m✓ Context saved to:\x1b[0m ${path} ${dim(`(${text.length} chars)`)}`);
    }

    if(prompt === "/context all") {
      if(opts.debug) console.log(agent.messages);
      else console.log(`context: ${agent.messages.length} messages, ${totalChars(agent.messages)} chars\n${summarizeMessages(agent.messages)}`);
      return;
    }

    if(prompt === "/log") {
      const turns = agent.messages.slice(agent.baseMessageCount);
      if(opts.debug) console.log(turns);
      else console.log(turns.length ? summarizeMessages(turns) : "(no conversation yet)");
      return;
    }

    if(prompt === "/export") {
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

    if(prompt.startsWith("/js ")) {
      repl.evalAndPrintStart(prompt.slice("/js ".length).trim());
      return;
    }

    if(prompt.startsWith("!")) {
      const cmd = prompt.slice(1).trim();
      if(!cmd) return;

      const { output, status, timedOut } = await runCommand(cmd, { cwd: opts.root });
      console.log(note(`exit ${status}${timedOut ? ", timed out" : ""}`));
      console.log(output || "(no output)");

      /* Send the output to the model as a tool result, explicitly telling it
         which command was run and that its output (stdout+stderr, merged)
         now follows, so it can react to it. */
      const turnMsg = { role: "user", content: prompt };
      agent.messages.push(turnMsg);
      agent.messages.push({
        role: "tool",
        name: "run_command",
        toolCallId: "!-user",
        content: `The user ran the shell command: ${cmd}\nIts output (stdout and stderr merged) follows:\n\n${output || "(no output)"}`,
      });
      agent.log.toolResults(`$ ${cmd}\n${output || "(no output)"}`);

      /* The command output is now in the conversation as a tool result, so
         run a model round right away and let it react to it. */
      let reply;
      try {
        reply = await runToolLoop(client, agent.messages, opts, agent.log, confirmRun, askUser, agent.abortRef, forEach);
      } catch(e) {
        PrintError(e);
        /* the command ran and its output was shown: it stays in the conversation, only the failed reaction goes */
        repairTurn(agent.messages, turnMsg, { sideEffects: true, reason: e.message });
        saveSession();
        return;
      }
      saveSession();
      return;
    }

    if(prompt.startsWith("/run ")) {
      const cmd = prompt.slice("/run ".length).trim();
      if(!cmd) return;

      const { output, status, timedOut } = await runCommand(cmd, { cwd: opts.root });
      console.log(note(`exit ${status}${timedOut ? ", timed out" : ""}`));
      console.log(output || "(no output)");
      return;
    }

    /* any other / command is unknown: say so instead of sending it to the model */
    if(prompt.startsWith("/")) {
      const cmd = prompt.slice(1).split(/\s+/)[0];
      return void console.log(red(`error: unknown command "/${cmd}" - type /help for available commands`));
    }

    if(opts.failsafe) {
      agent.log.prompt(prompt, []);

      const turnMsg = { role: "user", content: prompt };
      agent.messages.push(turnMsg);

      let reply;
      try {
        ({ content: reply } = await chatRound(client, agent.messages, opts, agent.abortRef));
      } catch(e) {
        PrintError(e);
        rollbackTurn(agent.messages, turnMsg); // don't leave a dangling/partial turn behind
        return;
      }

      agent.messages.push({ role: "assistant", content: reply });
      agent.log.reply(reply, client.model);
      saveSession();
      return;
    }

    const effectivePrompt = prompt;

    const { text: withFiles, attached, fingerprints } = attachFiles(effectivePrompt, opts.root, agent.fileExchange, ctxWindowNow ?? opts.numCtx, agent.messages);
    agent.log.prompt(effectivePrompt, attached);

    let finalText = withFiles;
    if(looksLikeBindingPrompt(effectivePrompt)) {
      const { text: bindingText, attached: bindingAttached } = bindingContext(opts.root);
      if(bindingText) {
        console.log(note(`attached binding reference: ${bindingAttached.join(", ")}`, "attach"));
        finalText = `${finalText}\n\n${bindingText}`;
      }
    }

    /* a route with a day limit: the files the prompt names go in whole, the model needs no read rounds for them */
    if(requestWindow()) {
      const att = namedFiles(effectivePrompt, opts.root);
      if(att.files.length) {
        finalText += att.block;
        console.log(note(`attached whole, the route has a day limit: ${att.files.map(f => f.path).join(", ")}${att.skipped.length ? ` (too big: ${att.skipped.join(", ")})` : ""}`, "attach"));
      }
    }

    const slices = namedSlices(effectivePrompt, opts.root);
    if(slices.slices.length) {
      finalText += slices.block;
      console.log(note(`attached the named line ranges: ${slices.slices.map(s => `${s.path}:${s.start}-${s.end}`).join(", ")}`, "attach"));
    }

    /* a small model told only "every function" tends to narrate a plan or
       start doing them one by one in a single context - say how to do it */
    if(opts.mode === "plan") finalText += PLAN_NOTE;
    /* only for a change that repeats: a request to look, gather or explain "all of them" is not a batch edit */
    const repeatsJob = opts.mode !== "plan" && repeatsChange(effectivePrompt);
    if(repeatsJob) console.log(note("added to the prompt: use for_each for a repeated job"));
    if(repeatsJob)
      finalText +=
        "\n\n(This job repeats over many things: list ALL of the items the request names (e.g. every function declared in the header - not only the files attached above) and call for_each once - do not do them yourself one by one, and do not just describe a plan.)";

    /* a bare `continue` after earlier tool work: a status line and a short round budget, not the whole loop again */
    const status = isBareContinue(effectivePrompt) ? continueStatus(agent.messages, WRITE_TOOLS) : "";
    if(status) {
      finalText += `\n\n${status}`;
      console.log(note(`continue: at most ${CONTINUE_ROUNDS} rounds, status of the earlier work added`));
    }

    const turnMsg = { role: "user", content: finalText, request: effectivePrompt, attachedFiles: fingerprints };
    const attachments = attachStore.take(effectivePrompt);
    if(attachments.length) {
      turnMsg.attachments = attachments;
      const cache = loadModalities();
      for(const kind of new Set(attachments.map(a => a.kind)))
        if(modalityOf(cache, opts.model, kind) === false) console.log(note(`${opts.model} is not known to take ${kind} input; sent anyway`, "warn"));
    }
    elideOldTurns(agent.messages); // the results of turns before the last one are stubs from here on
    agent.messages.push(turnMsg);

    let reply;
    const writesBefore = writeCount;
    try {
      const direct = directEdit(
        effectivePrompt,
        opts,
        TOOLS.map(t => t.name),
      );
      if(direct && !opts.quiet) console.log(note(`direct edit task: ${direct.tools.length} tools, at most ${direct.opts.maxRounds} rounds`));
      reply = await runToolLoop(
        client,
        agent.messages,
        direct?.opts ?? (status ? { ...opts, maxRounds: Math.min(opts.maxRounds, CONTINUE_ROUNDS) } : opts),
        agent.log,
        confirmRun,
        askUser,
        agent.abortRef,
        forEach,
      );
    } catch(e) {
      if(e.stopped || stopRequested) console.log(note(`stopped (${stopKeys}): the loop was interrupted`, "warn"));
      else PrintError(e);
      /* a turn that changed files or ran commands keeps its finished rounds (the model must know), anything else goes whole */
      const ran = agent.messages.slice(Math.max(0, agent.messages.indexOf(turnMsg))).some(m => m.role === "tool" && m.name === "run_command");
      if(repairTurn(agent.messages, turnMsg, { sideEffects: writeCount > writesBefore || ran, reason: e.message }) === "kept")
        console.log(dim("the finished tool rounds of this turn stay in the conversation"));
      return;
    }

    const written = await applyFileBlocks(reply, opts.root, agent.sentFiles, agent.fileExchange);
    agent.log.modified(written);
    const scratch = scratchFiles(agent.messages.slice(Math.max(0, agent.messages.indexOf(turnMsg))));
    if(scratch.length) console.log(note(`scratch file${scratch.length === 1 ? "" : "s"} left in the project root: ${scratch.join(", ")} (delete ${scratch.length === 1 ? "it" : "them"} unless wanted)`, "warn"));
    saveSession();
    if(split.mode === "git") await refreshGit();
  };

  /* the git pane's text, colored */
  async function refreshGit() {
    const { output, status } = await runCommand("git -c color.ui=always diff --stat && git -c color.ui=always diff", { cwd: opts.root });
    split.git = status === 0 ? output.trimEnd() : `(not a git repository: ${opts.root})`;
    tui?.drawPane();
  }

  /* in the TUI the output of a report command becomes one panel, control
     clients get the plain text as before */
  const reportLine = async line => {
    const prompt = line.trim();
    const name = /^\/[a-z-]+/.exec(prompt)?.[0];
    if(!tui?.active || !REPORT_COMMANDS.has(name)) return runLine(line);

    /* /gateway views run in the background: no waiting for the gateway, no captured stdout (a streamed reply would be swallowed) */
    if(name === "/gateway" && gateway?.enabled) {
      const [what = "usage", ...rest] = prompt.slice("/gateway".length).trim().split(/\s+/).filter(Boolean);
      const make = what !== "login" && what !== "status" && gatewayView(what, rest);
      if(make) return void backgroundReport(prompt, async () => make());
    }

    const puts = stdout.puts;
    let text = "";

    stdout.puts = s => ((text += s), true);
    capturing = true;
    try {
      await runLine(line);
    } finally {
      stdout.puts = puts;
      capturing = false;
    }

    if(!text.trim()) return;
    control?.output(stripAnsi(text));
    mirrorPanel(prompt, text);

    const n = keepPanel(prompt, text);
    tui.write(reportPanel(prompt.length > 40 ? prompt.slice(0, 39) + "…" : prompt, text, tui.width, { max: Math.max(6, tui.rows - 12), more: k => `… ${k} more lines · /view ${n} shows all` }) + "\n");
  };

  prefillHook = text => (
    repl.setPrefill(text),
    control?.activity("suggest", {
      text: String(text ?? "")
        .replace(/\s*\n\s*/g, " ")
        .trim(),
    })
  );
  /* images and audio for the next prompt: Ctrl-V and a pasted path put a label in the line (doc/MODALITIES.md) */
  const attachStore = new AttachStore();
  const keep = (a, what) => {
    if(!a || a.error) {
      console.log(note(a?.error ?? "no image in the clipboard (wl-paste or xclip needed)", "warn"));
      return null;
    }
    const label = attachStore.add(a);
    console.log(note(`attached ${label}${what ? ` ${what}` : ""}`, "attach"));
    return label;
  };

  repl = new ChatREPL(opts.model, reportLine, opts.root, () => (agent.abortRef.current?.() ?? false) || abortSubAgents(), sessionFile(cacheKey, "history"));
  repl.onAttachClipboard = () => keep(readClipboardImage());

  /* the suggestion survives a restart: kept in the session directory until the next prompt is sent or Tab takes it */
  const suggestFile = sessionFile(cacheKey, "suggestion.txt");
  repl.onPrefillChange = text => {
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
  if(kept || fromYield) repl.setPrefill(kept || fromYield);
  repl.onAttachPath = path => keep(readAttachmentFile(path), path.split("/").pop());

  /* the model of the last /model command of this session, unless --model names one now (an uninstalled ollama model is dropped) */
  const lastModel = loadSessionState(cacheKey).model;
  if(lastModel && !opts.modelGiven && lastModel !== opts.model && (opts.provider !== "ollama" || (ollamaModels() ?? []).some(m => m === lastModel || `${m}:latest` === lastModel))) {
    opts.model = client.model = lastModel;
    repl.setPromptName(lastModel);
    control?.update({ model: lastModel });
    await updateCtxWindow();
    console.log(note(`model: ${opts.provider}/${lastModel} - the last /model of this session`));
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
      /^\/verbose(\s|$)/,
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
    instantSources = INSTANT.map(re => re.source);
    repl.immediate = line => INSTANT.some(re => re.test(line.trim()));
    /* a /gateway view typed while the model works goes to the background report, the rest runs as it is */
    repl.onImmediate = line => (GATEWAY_VIEW.test(line.trim()) ? reportLine(line) : runLine(line));
    repl.getModel = () => opts.model;
  }

  if(tui) {
    repl.tui = tui;
    repl.pagerHeader = (cols, label) => gradientRule(cols, label);
    repl.addCleanupHandler(() => tui.close());
    /* plain text only: a key command (Enter) before the REPL runs would call its null readline callback, left-over reply bytes are dropped */
    if(/^[^\x00-\x1f\x7f]+$/.test(typeahead)) repl.insert(typeahead);
  }

  repl.argCompleter = completeArgs;
  repl.commandNames = [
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
    repl.readlinePrintPrompt();
    repl.update();
  };

  /* a line typed on the TUI reaches the Web UI as a note: web-sent lines are echoed by the web itself */
  repl.onTyped = text => {
    const ev = { n: journalN(), note: true, text: `\x1b[38;2;45;212;191m❯\x1b[0m \x1b[1;97m${text}\x1b[0m`, kind: "info" };
    control?.activity("note", ev);
    journal?.add(ev);
  };

  repl.onCycleMode = () => {
    setMode(nextMode(opts.mode));
    keyNote(`(mode: ${opts.mode} - ${MODE_INFO[opts.mode]})`);
  };

  repl.onToggleVerbose = () => {
    setVerbose(!ui.verbose);
    keyNote(`(verbose: ${ui.verbose ? "on" : "off"})`);
  };

  /* everything the REPL prints (console.log goes through it too) is
     copied to the clients of the control socket, once one is open */
  const puts = stdout.puts.bind(stdout);
  stdout.puts = s => {
    control?.output(s);
    return puts(s);
  };

  repl.onIdle = () => {
    flushLive();
    control?.activity("idle");
    control?.event({ type: "ready" });
  };
  repl.onPrompt = (kind, text) => control?.event({ type: "waiting", kind, text });
  repl.onPromptEvent = ev => control?.event(ev); // ask_open / ask_resolved
  repl.onExit = flushState; // every way out (/exit bypass, Ctrl-D) saves the state first
  repl.addCleanupHandler(() => repl.prompts.cancelAll("exit")); // nothing waits on a session that ends
  repl.addCleanupHandler(() => control?.close());
  repl.addCleanupHandler(() => restarting || removeSnapshot());

  /* auto-compaction and /compact: replaces the older turns of a conversation by a summary
     (lib/failover/handoff.js, written by a local model) and keeps the last few verbatim. Auto only
     fires once the window is known and `compactAt` percent of it is in use, and not again
     until the conversation has grown noticeably, so a conversation that stays large
     (one huge recent turn) is not re-summarized every round. */

  compactHook = async (msgs, { force = false, keepTurns } = {}) => {
    if(agent.compacting) return;

    const used = estimateTokens(msgs);
    if(!force) {
      if(!ctxWindowNow || !opts.compactAt || used < (ctxWindowNow * opts.compactAt) / 100) return;
      if(agent.compactedAt.has(msgs) && totalChars(msgs) < agent.compactedAt.get(msgs) + 20000) return;
    }

    agent.compacting = true;
    try {
      const base = msgs === agent.messages ? agent.baseMessageCount : msgs[0]?.role === "system" ? 1 : 0;
      const before = totalChars(msgs);
      const model = opts.handoffModel ?? HANDOFF_MODEL;
      const hopts = { model, host: opts.host, port: opts.port, reason: "compact", clipAlone: false };
      let keep = keepTurns ?? opts.handoffTurns ?? 3;
      const steps = opts.quiet ? { onStep() {}, close() {} } : stepLog("compact");
      let h;
      try {
        /* the one summarizing call is the step; the bar follows the chars to condense */
        steps.onStep({ type: "begin", text: `compacting: ~${fmtNum(used)} tokens${ctxWindowNow ? ` of ${fmtNum(ctxWindowNow)}` : ""}, summarizing older turns with ${model}`, weight: before });
        h = await buildHandoff(msgs, base, { ...hopts, keepTurns: keep });

        /* with fewer user turns than `keep` nothing is older than the kept tail, so nothing is summarized and the
           conversation stays as big (and as stale) as it was: keep fewer turns until something is summarized */
        while((!h || !h.cut) && keep > 1) h = await buildHandoff(msgs, base, { ...hopts, keepTurns: --keep });
      } finally {
        steps.close();
      }

      if(!h) {
        if(force) console.log(waveNote("nothing to compact"));
        return;
      }

      const count = msgs.length;
      msgs.splice(0, msgs.length, ...h.messages);
      agent.compactedAt.set(msgs, totalChars(msgs));
      if(msgs === agent.messages) saveSession();
      console.log(waveNote(`compacted: ${fmtNum(before)} -> ${fmtNum(totalChars(msgs))} chars, ${count} -> ${msgs.length} messages, ${h.cut} older ones summarized by ${h.by}, the last turns kept`));
    } finally {
      agent.compacting = false;
    }
  };

  /** puts text on the clipboard (the tool /export uses) and says so */
  const copyText = (text, what) => {
    const tool = pickClipboardTool();
    if(!tool) return void console.log(red("(no clipboard tool found: install wl-clipboard (wl-copy), xclip, xsel or pbcopy, or save it to a file)"));

    const p = popen(tool === "wl-copy" ? "wl-copy" : tool === "xclip" ? "xclip -selection clipboard" : tool === "xsel" ? "xsel --clipboard --input" : "pbcopy", "w");
    p.puts(text);
    p.close();
    console.log(`\x1b[32m✓ ${what} copied to clipboard\u001b[0m (${tool})`);
  };

  /** writes text to <date>-<session>-<suffix>.txt in the working directory and says where */
  const saveText = (text, suffix, what) => {
    const ts = new Date().toISOString().slice(0, 19).replace("T", "-").replaceAll(":", "");
    const path = `${getcwd()[0]}/${ts}-${sessionName(opts).replaceAll(/[:/]/g, "-")}-${suffix}.txt`;
    const f = fopen(path, "w");
    if(!f) return void console.log(red(`(cannot write ${path})`));

    f.puts(text);
    f.close();
    console.log(`\x1b[32m✓ ${what} saved to:\u001b[0m ${path}`);
  };

  /* /handoff [--local] [--size N] [--replace] TEXT: a document for another assistant (a web chat, another model): what
     this conversation found, guided by TEXT, which is also given to the reader as its instructions. The model in use
     writes it and may read more files first (tool rounds) when the knowledge is not in the conversation yet; --local
     has the local summarizer model take notes from the results already read instead (no tool rounds, no gateway use).
     The conversation stays as it is unless --replace swaps it for the document. */
  handoffHook = async (msgs, argText) => {
    if(agent.compacting) return void console.log(waveNote("compacting is running, try again in a moment"));

    let text = argText;
    let size = 24000;
    let replace = false;
    let local = false;
    for(;;) {
      const m = /^--(size)\s+(\d+)\s*|^--(replace|local)\s*/.exec(text);
      if(!m) break;
      if(m[1]) size = +m[2];
      else if(m[3] === "replace") replace = true;
      else local = true;
      text = text.slice(m[0].length);
    }

    agent.compacting = true;
    let doc = "";

    try {
      const base = msgs === agent.messages ? agent.baseMessageCount : msgs[0]?.role === "system" ? 1 : 0;
      const before = totalChars(msgs);

      /* the model in use, unless the conversation does not fit its window */
      const window = ctxWindowNow ?? opts.numCtx;
      if(!local && estimateTokens(msgs) > window * 0.85) {
        console.log(waveNote(`the conversation (~${fmtNum(estimateTokens(msgs))} tokens) does not fit ${opts.model}'s window, the local model takes the notes`));
        local = true;
      }

      if(!local) {
        console.log(
          waveNote(
            `handoff: ${opts.model} writes a ${fmtNum(size)}-char document from ${fmtNum(before)} chars of conversation, and may read more files first${text ? ` (keeping: ${text.slice(0, 80)})` : ""} - Esc cancels ...`,
          ),
        );

        const n0 = msgs.length;
        msgs.push({
          role: "user",
          request: "(handoff)" /* what asksForChange() reads: this is not a request to change files, so no nudge to edit */,
          content: `Write a handoff document for another assistant (for example a web chat such as Gemini) that has seen neither this conversation nor the files. It must contain everything that assistant needs to continue the work${text ? `: ${text}` : ""}.\n\nUse what is already in this conversation. If a fact the document needs is not in it yet (a file you have not read, an algorithm you have only seen named), read it first with your tools - take as many tool rounds as you need - and only then write the document. Be concrete and complete: names, signal flow, parameters, constants, formulas, file and function names; no history of who did what. About ${size} characters. Begin the document with the instructions for its reader${text ? ` (${text})` : ""}. Reply with the document only.`,
        });

        try {
          doc = String(await runToolLoop(client, msgs, opts, agent.log, confirmRun, askUser, agent.abortRef, forEach)).trim();
        } catch(e) {
          if(/interrupted/i.test(e.message)) return void console.log(waveNote("handoff cancelled"));
          console.log(waveNote(`handoff: ${opts.model} failed (${String(e.message).split("\n")[0].slice(0, 100)}), the local model takes the notes`));
          local = true;
        } finally {
          msgs.length = n0; /* the question, the tool rounds and the document are not part of the conversation */
        }

        if(!local && doc.length < 500) {
          console.log(waveNote(`handoff: ${opts.model} wrote only ${doc.length} chars, the local model takes the notes`));
          local = true;
        }
      }

      if(local) {
        const model = opts.handoffModel ?? HANDOFF_MODEL;
        console.log(waveNote(`handoff: ${model} takes notes from the results in the conversation (${fmtNum(before)} chars) - Esc cancels ...`));

        let cancelled = false;
        let stop = null;
        agent.abortRef.current = () => {
          cancelled = true;
          stop?.();
          return true;
        };

        let r;
        const steps = stepLog("handoff");
        try {
          r = await buildKnowledge(msgs, base, {
            focus: text || undefined,
            instructions: text || undefined,
            size,
            model,
            host: opts.host,
            port: opts.port,
            onProgress: line => steps.add(line),
            onStep: steps.onStep,
            register: fn => (stop = fn),
          });
        } finally {
          agent.abortRef.current = null;
          steps.close();
        }

        if(cancelled || r?.cancelled) return void console.log(waveNote("handoff cancelled"));
        if(!r) return void console.log(waveNote("nothing to hand off"));
        doc = r.doc;
      }

      console.log(waveNote(`handoff: ${fmtNum(before)} -> ${fmtNum(doc.length)} chars${replace ? "" : ", the conversation is unchanged (--replace swaps it for the document)"}`));

      if(replace) {
        const count = msgs.length;
        msgs.splice(base, msgs.length, { role: "user", content: doc }, { role: "assistant", content: "Understood - I will continue from that handoff." });
        agent.compactedAt.set(msgs, totalChars(msgs));
        if(msgs === agent.messages) saveSession();
        console.log(waveNote(`conversation replaced: ${count} -> ${msgs.length} messages`));
      }

      /* like /export: the document itself, to paste into another tool or session */
      if(!piped) {
        const k = await repl.choose("Output the handoff document", ["Copy to clipboard", "Save to file", "Both", "Neither"]);
        if(k === 0 || k === 2) copyText(doc, "Handoff");
        if(k === 1 || k === 2) saveText(doc, "handoff", "Handoff");
      }
    } finally {
      agent.compacting = false;
    }
  };

  /* /restart, /provider and the restart_harness tool: run the new process in the foreground, leave with its
     status. Restarts do not nest: a process that was itself started by a restart (PHALANX_RESTART_FILE
     names a file) writes what to run next there and exits with RESTART_EXIT; the process that started it
     (the first one, which keeps the terminal) runs that, so a session restarted ten times is still two
     processes, not eleven */
  restartHook = async overrides => {
    flushState(); /* the exec below drops the quota snapshot and cooldowns that wait for their timers */
    const r = overrides?.session ? prepareSwitch(opts, overrides.session, overrides.saved) : await prepareRestart(opts, agent.messages, agent.baseMessageCount, overrides);
    if(typeof r === "string") return r;

    if(r.moved) console.log(waveNote(`restarting from the source tree ${r.moved} (this session runs the installed copy, which does not see its edits)`));

    let started = Date.now();
    restarting = true;
    for(const handler of repl.cleanupHandlers) handler.call(repl);

    /* only the process that started this one may take the request: a session this one started (a worker, say)
       inherits the variables but has another parent */
    const via = getenv("PHALANX_RESTART_FILE");

    if(via && +getenv("PHALANX_RESTART_PARENT") === parentPid()) {
      const f = fopen(via, "w");
      f.puts(JSON.stringify({ argv: r.argv, fallback: r.fallback, backup: r.backup }));
      f.close();
      exit(RESTART_EXIT);
    }

    /* each run gets the file; a run that asks for the next one leaves its request in it */
    const file = `/tmp/phalanx-restart-${getpid()}.json`;
    const run = (argv, block = true) => exec(argv, { block, env: { ...getenviron(), PHALANX_RESTART_FILE: file, PHALANX_RESTART_PARENT: String(getpid()) } });
    let req = r;
    let code;

    for(;;) {
      code = run(req.argv);

      /* the edited harness died at startup (not a signal, not a quit, not a restart): run the version this one started from */
      if(code > 0 && code < 128 && code !== RESTART_EXIT && Date.now() - started < 15000 && req.fallback) {
        console.log(waveNote(`the restarted harness failed after ${Math.round((Date.now() - started) / 1000)}s (status ${code}), running the previous version`));
        code = run(req.fallback);
      }

      rmSync(req.backup, { force: true });
      if(code !== RESTART_EXIT) break;

      /* the restarted harness restarted again */
      try {
        req = JSON.parse(loadFile(file));
      } catch(e) {
        break;
      }
      rmSync(file, { force: true });
      started = Date.now();
    }

    rmSync(file, { force: true });
    removeSnapshot();
    purgeSnapshots();
    exit(code);
  };

  /* the control socket, from --listen or later from /remote-control */
  startControl = path => {
    const name = sessionName(opts);
    opts.name = name;
    control = new ControlSocket(
      { name, model: opts.model, provider: opts.provider, root: opts.root, cwd: getcwd()[0], mode: opts.mode, worker: !!opts.worker },
      (line, now) => {
        // as if typed: shown on the terminal so the user sees who asked
        if(!tui?.active) console.log(piped ? green(`[remote]> ${line}`) : `\r\x1b[K${remoteMark()} ${remoteText(line)}`);
        if(now) repl.sendNow(line, "remote");
        else repl.handleCmd(line, "remote");
      },
      () => repl.busy,
      path,
      {
        /* an ask_reply from any client: choice (an index) or text, once; the broker answers the rest */
        reply: ({ promptId, choice, text, note, by }) => repl.prompts.reply(promptId, { choice, text, note }, by),
        pending: () => repl.prompts.pending(),
      },
    );

    try {
      control.start();
    } catch(e) {
      PrintError(e);
      control = null;
      return false;
    }

    /* the web console draws its panes in the TUI theme: sent now, and again after every theme change */
    const pushTheme = () =>
      control === mine &&
      control.event({ type: "theme", data: { types: panelTheme(), roles: { accent: ACCENT, stops: [...STOPS], numbers: NUMBERS, tokens: TOKENS, tools: TOOL_COLORS }, instant: instantSources } });
    const mine = control;
    pushTheme();
    onThemeChange(pushTheme);

    /* the web console's network pane: the sockets once a second while a client listens, only when changed */
    let lastNet = "";
    let lastInspect = null;
    let gitAt = 0;
    const pushNet = () => {
      if(control !== mine) return;
      if(control.hasClients) {
        try {
          const socks = ownSockets();
          const data = netState(socks);
          /* the requests of the TUI's network pane (running and just done), in what the browser needs */
          const requests = net.records.map(r => ({
            label: r.label,
            phase: r.phase,
            done: r.done,
            t0: r.t0,
            endedAt: r.endedAt,
            model: r.meta.routedVia && r.meta.routedVia !== r.meta.requested ? `${r.meta.requested} → ${r.meta.routedVia}` : r.meta.requested,
            url: r.meta.url,
            status: r.meta.status,
            error: r.meta.error,
            subject: r.meta.subject,
            bytesIn: r.meta.bytesIn,
            bytesOut: r.meta.bytesOut,
            chunks: r.meta.chunks,
            tail: r.meta.tail?.slice(-120),
          }));
          const cards = netCards(socks, net.records, Date.now(), netRoute);
          const json = JSON.stringify([data, requests, cards]);
          if(json !== lastNet) {
            lastNet = json;
            control.event({ type: "net_state", data, requests, cards });
          }

          /* the other tabs of the web inspector (lib/agent/inspect.js); the git diff is refreshed every 5 s */
          if(Date.now() - gitAt > 5000) {
            gitAt = Date.now();
            refreshGit().catch(() => {});
          }
          split.sockets = socks;

          const next = inspectPayload({
            messages: agent.messages,
            baseMessageCount: agent.baseMessageCount,
            tools: TOOLS.filter(x => toolAllowed(opts.mode, x.name)),
            window: ctxWindowNow ?? 0,
            compactAt: opts.compactAt,
            last: statsRef?.last(),
            changes,
            git: split.git ?? "",
            status: statusPane(80),
            root: opts.root,
            quota: (() => {
              if(!gateway?.enabled) return null;
              const route = paceWindows(gateway.modelQuota(routeMeta()), recentRate(statsRef?.records ?? [])).map(w => ({
                tag: w.tag,
                f: w.f,
                hit: w.hit,
                ttx: w.ttxMs != null ? spanShort(w.ttxMs) : null,
              }));
              const qd = gateway.quotaData();
              const queue = (routeQueue?.queue ?? []).map(x => ({ id: x.id, platform: x.platform, pct: x.q?.pct ?? null, what: x.q?.what ?? null, state: x.state }));
              return qd ? { ...qd, route, queue } : route.length || queue.length ? { total: null, rows: [], route, queue } : null;
            })(),
          });
          const patch = changedKeys(lastInspect, next);
          lastInspect = next;
          if(Object.keys(patch).length) control.inspect(patch);
        } catch(e) {}
      } else ((lastNet = ""), (lastInspect = null));
      setTimeout(pushNet, 1000);
    };
    setTimeout(pushNet, 1000);

    /* the web console's model table: the usable models as plain rows, the model in use and the /model a,b,c scope;
       looked at every 5 s while a client listens, sent only when changed */
    let lastModels = "";
    const pushModels = async (once = false) => {
      if(control !== mine) return;
      if(control.hasClients) {
        try {
          const remote = await client.listModels().catch(() => null);
          const usable = remote ? getFilteredModels(null, remote).filter(m => m.available && !m.limited?.blocked && m.status !== "exhausted" && (m.tools !== false || opts.noTools)) : [];
          /* the routes of /route: auto, auto:AXIS and the gateway's named chains; cmd is what a tap on the row types */
          const routes =
            gateway?.enabled && remote
              ? [
                  { name: "auto", cmd: "/route auto", text: "the gateway's active fallback chain" },
                  ...ROUTE_AXES.map(([n, text]) => ({ name: `auto:${n}`, cmd: `/route ${n}`, text })),
                  ...remote
                    .filter(m => m.name.startsWith("auto:") && !ROUTE_AXES.some(([n]) => `auto:${n}` === m.name))
                    .map(m => ({ name: m.name, cmd: `/route profile ${m.name.slice(5)}`, text: m.available ? "named chain" : "named chain, nothing can serve it now" })),
                ]
              : [];
          const data = { current: opts.model, scope: modelScope.set ? modelScope.names : [], routes, rows: likelyModels(usable, 400, Date.now(), true, opts.requestReserve ?? 3).map(c => c.row) };
          const json = JSON.stringify(data);

          if(json !== lastModels) {
            lastModels = json;
            control.event({ type: "models", data });
          }
        } catch(e) {}
      } else lastModels = "";
      if(!once) setTimeout(pushModels, 5000);
    };
    control.onGetModels = () => void pushModels(true);
    /* a ping is for the person at the terminal, never for the model: one note, here and in the Web UI */
    control.onPing = payload => {
      const text = typeof payload === "string" ? payload : (JSON.stringify(payload) ?? "");
      const line = `ping: ${text.length > 300 ? `${text.slice(0, 300)}...` : text}`;

      console.log(note(line));
    };
    setTimeout(pushModels, 1500);

    tui?.drawStatus();
    console.log(controlNote(control.path, name));
    return true;
  };

  /* a --listen that cannot be honoured ends the run: whatever should have attached would wait for nothing */
  if(opts.listen !== undefined && !startControl(opts.listen || undefined)) exit(1);

  /* over a chat-bridge, a pinned site that hits its limit hands the turn to the
     next available one by itself, with a compacted conversation (lib/failover/failover.js);
     auto is routed by the bridge */
  if(gateway?.isBridge && !opts.noFailover) {
    const failover = new Failover(client);

    failoverHook = {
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
        repl.setPromptName(name);
        control?.update({ model: name });
        updateCtxWindow();
      },
    };
  }

  repl.addCleanupHandler(() => {
    saveSession();
    agent.log.close();
    client.destroy();
    bridgeProc?.stop();
  });

  repl.onStop = keys => {
    stopRequested = true;
    stopKeys = keys;
  };
  repl.pendingSubAgents = () => activeSubClients.size;

  /* a kill (SIGTERM, a closed terminal) must not lose the 20 s quota snapshot, the 5 s cooldowns and the ratings */
  for(const sig of [15, 1]) signal(sig, () => (flushState(), repl.exit(128 + sig)));

  /* where the loop stalls: /events lag, ~/.cache/phalanx/lag.jsonl (lib/lag.js) */
  startLagWatch({ describe: () => `${phase.name}${phase.tool ? ` ${phase.tool}` : ""}`, name: () => opts.name });
  await repl.run();
  flushState();
}

/* qjsm drops an error thrown before main's first await (silent exit 0), so it is reported here */
try {
  await main();
} catch(e) {
  console.error(`phalanx: ${e?.name ?? "Error"}: ${e?.message ?? e}\n${e?.stack ?? ""}`);
  exit(1);
}
