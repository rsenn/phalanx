import { ollamaModels } from '../clients/ollama-client.js';
import { exit, getenv } from 'std';
import { PROVIDERS, resolveProvider } from '../clients/openai-client.js';
import { formatUsage } from '../session/usage.js';
import { MODES, DEFAULT_MODE } from '../agent/modes.js';
import { expandHome } from '../paths.js';
import { FREELLM_URL } from '../gateway/freellm.js';
import { globalSettings, loadEnvFile } from '../config.js';
import { red } from '../ansi.js';
import { limitOf } from '../agent/limits.js';
import { ui } from '../session/ui-state.js';

export const DEFAULT_MAX_ROUNDS = limitOf("maxRounds"); /* the other limits: lib/agent/limits.js */

export const DIRECT_TOKEN_BUDGET = 1000000;

export const THINK_VALUES = ["detect", "on", "off", "true", "false", "auto", "low", "medium", "high"];


export const USAGE = [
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
  ["--done-tool", "offer a `done` tool: the model ends the turn with a summary (for models that call tools reliably)."],
  ["--no-takeover", "the async exploration never offers a better model to take over the running task (it only logs it)."],
  [
    "--no-auto-proxy",
    "do not send the keys of keyless providers, and of providers with several keys while they are limited per IP address, through the socks proxy by itself (other keys go direct) (also /proxy auto off); it also keeps the exit address as it is when every keyless provider is exhausted (otherwise changed by itself, at most every 10 minutes).",
  ],
  ["--no-stream", "wait for the whole reply instead of printing it as it arrives (streaming is the default; also /stream off)."],
  ["--doc-stream", "docs sub-agents stream emulated write_file content into a live panel instead of using native tool calls (default: off, native tool calls, the file arrives whole; /config set docStream on)."],
  ["--temperature T", "sampling temperature (default 0.2)."],
  ["--num-ctx N", "context window requested from Ollama (default 16384; Ollama itself defaults to 4096)."],
  [
    "--think [MODE]",
    'ollama: let the model think before answering. MODE is detect (default: on if `ollama show` lists the "thinking" capability, else off), on (default when the flag has no MODE), off, auto (send nothing, the model decides) or low|medium|high (gpt-oss). `on` errors on models without that capability; thinking is much slower on a model running partly on the CPU.',
  ],
  ["--triad [MODE]", "enable triad mode: solo|watch|refine|off (default: solo). Auto-selects models by strength+tools."],
  ["--supervisor MODEL", "a second model that monitors the worker without tool calls: sees a small observation per round and may NUDGE or INTERRUPT (default: off)."],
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
    "--bounded", "enable the bounded task guard (<=400 line read_file cap, cmd->command, bare /tmp guard)"],
  [
    "--mode MODE",
    `what the model may do without asking: ${MODES.join(", ")} (default ${DEFAULT_MODE}). plan: read-only, answers with a plan. auto: nothing asks. manual: every file change and command asks. edits: file changes run, commands ask. Shift-Tab (or Alt-Tab) cycles them.`,
  ],
  ["--yes, -y", "same as --mode auto: run_command and file changes without asking (unattended agents)."],
  ["--fallback-model NAME", "model to switch to when the current one fails (also /fallback)."],
  ["-r, --resume [ID]", "continue the saved session with key or name ID; without ID pick one from a list. (/restart passes a state file here, deleted after loading.)"],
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
  ["--first-token-timeout SECS", "a streamed request that shows no first token or reasoning within SECS seconds is cancelled and fails over like an error (default 90; 300 for a local Ollama model, 600 with --num-ctx 32768 or more; 0 = off)."],
  ["--no-handoff", "replay the whole conversation to the next model instead of compacting it."],
  ["--handoff-turns N", "turns kept verbatim when compacting (default 3); older ones are summarized."],
  ["--handoff-model NAME", "local ollama model that writes the summary (default qwen3:4b-instruct; /handoff: lfm3 if installed)."],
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


/* `args` without the options `names` and their values; a resume option has a value only if one follows.
 *
 * withoutOptions(['-r', '--yes', '--name', 'a'], ['-r', '--name']) -> ['--yes']
 */
export function withoutOptions(args, names) {
  const out = [];
  for(let i = 0; i < args.length; i++) {
    if(!names.includes(args[i])) out.push(args[i]);
    else if(!["-r", "--resume"].includes(args[i]) || (args[i + 1] !== undefined && !args[i + 1].startsWith("-"))) i++;
  }
  return out;
}

export function parseArgs(argv) {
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
      docStream: false,
      debug: false,
      failsafe: false,
      numCtx: 16384,
      temperature: 0.2,
      maxRounds: DEFAULT_MAX_ROUNDS,
      yes: false,
      listen: undefined,
      noSystem: false,
      name: undefined,
      think: "detect",
      supervisor: undefined,
      triad: "solo",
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
    else if(arg === "--doc-stream") opts.docStream = true;
    else if(arg === "--no-doc-stream") opts.docStream = false;
    else if(arg === "--done-tool") opts.doneTool = true;
    else if(arg === "--no-takeover") opts.noTakeover = true;
    else if(arg === "--no-auto-proxy") opts.noAutoProxy = true;
    else if(arg === "-x" || arg === "--debug") opts.debug = true;
    else if(arg === "--failsafe") opts.failsafe = true;
    else if(arg === "--bounded") opts.bounded = true;
    else if(arg === "--no-system") opts.noSystem = true;
    else if(arg === "--name") opts.name = argv[++i]?.trim();
    else if(arg === "--supervisor") opts.supervisor = argv[++i]?.trim();
    else if(arg === "--think") {
      const v = argv[i + 1];
      if(v !== undefined && THINK_VALUES.includes(v)) i++;
      opts.think = v !== undefined && THINK_VALUES.includes(v) ? (v === "on" || v === "true" ? true : v === "off" || v === "false" ? false : v) : true;
    } else if(arg === "--triad") opts.triad = argv[++i] || "solo";
    else if(arg === "--num-ctx") opts.numCtx = +argv[++i];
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
    else if(arg === "--resume" || arg === "-r") opts.resume = argv[i + 1] !== undefined && !argv[i + 1].startsWith("-") ? argv[++i] : "";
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
