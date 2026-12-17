#!/usr/bin/env qjsm
/* repl.js: thin entry point; the harness lives under lib/.
 *
 * flow (main() below):
 *   parseArgs -> bootSession -> bootSessionState -> bootModels
 *   -> bootResume -> bootStart -> bootApprovals -> bootRepl
 *   -> runtime.repl.run() -> flushState
 *
 * where things are:
 *   lib/session/runtime.js   the live session (runtime.*)
 *   lib/<area>/state.js      state an area owns: agent, gateway, session
 *   lib/boot/*.js            the boot phases main() calls, in order
 *   lib/commands/index.js    slash-command registry, first match wins
 *   lib/commands/*.js        the commands, one cmdX per command
 *   lib/agent/turn.js        what one prompt does (shell and model turn)
 *   lib/agent/tool-loop.js   the tool loop; limits.js has its limits
 *   lib/agent/*.js           chat round, tools, delegates, approvals
 *   lib/gateway/*.js         models, availability, ratings, exploration
 *   lib/failover/*.js        failover, standby, takeover, handoff
 *   lib/session/*.js         persistence, cache, transcript, scratchpad
 *   lib/tui/*.js             terminal UI, chat-repl, panes, pager
 *   lib/clients/*.js         ollama, openai, gemini clients
 *
 * extend:
 *   a slash command: lib/commands/<group>.js, then an entry in
 *     lib/commands/index.js (tests/test-commands-registry.js pins it)
 *   turn behaviour: lib/agent/turn.js, lib/agent/loop-control.js
 *   boot order: main() here and the matching lib/boot/<phase>.js
 *   new state: assign it in a lib/<area>/state.js, never in this file
 *
 * docs: doc/ARCHITECTURE.md, doc/COMMANDS-PLAN.md, TODO.md
 */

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

import { exit } from 'std';
import { runtime } from './lib/session/runtime.js';
import './lib/agent/state.js';
import './lib/session/state.js';
import './lib/gateway/state.js';
import { parseArgs } from './lib/cli/parse-args.js';
import { ShellUi } from './lib/tui/shell-ui.js';
import { startShellUi } from './lib/tui/shell-ui-server.js';
import { flushState } from './lib/session/persist.js';
import { bootSession } from './lib/boot/session.js';
import { bootSessionState } from './lib/boot/state.js';
import { bootModels } from './lib/boot/models.js';
import { bootResume } from './lib/boot/resume.js';
import { bootStart } from './lib/boot/start.js';
import { bootApprovals } from './lib/boot/approvals.js';
import { bootRepl } from './lib/boot/repl.js';

/* repl.js is the entry: parse the command line, run the boot phases (lib/boot/), hand over to the REPL.
   The state of the session lives in lib/session/runtime.js and the state modules of lib/agent, lib/gateway and lib/session. */
async function main() {
  runtime.opts = parseArgs(scriptArgs.slice(1));

  if(runtime.opts.shellUi) {
    runtime.shellUi = new ShellUi();
    startShellUi(runtime.shellUi, runtime.opts.shellUi);
    console.log(`shell view: http://127.0.0.1:${runtime.opts.shellUi}/`);
  }

  await bootSession();
  await bootSessionState();
  await bootModels();
  await bootResume();
  await bootStart();
  await bootApprovals();
  await bootRepl();
  await runtime.repl.run();
  flushState();
}

/* qjsm drops an error thrown before main's first await (silent exit 0), so it is reported here */
try {
  await main();
} catch(e) {
  console.error(`phalanx: ${e?.name ?? "Error"}: ${e?.message ?? e}\n${e?.stack ?? ""}`);
  exit(1);
}
