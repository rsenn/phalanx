#!/usr/bin/env qjsm
/* repl.js: thin entry point; the harness lives under lib/.
 *
 * run: qjsm repl.js [--provider ollama|gemini|openai|bridge]
 *        [--model NAME|list] [--root .]   (installed: phalanx ...)
 *
 * startup flow (main() below):
 *   parseArgs -> bootSession -> bootSessionState -> bootModels
 *   -> bootResume -> bootStart -> bootApprovals -> bootRepl
 *   -> runtime.repl.run() -> flushState
 *
 * map, by task (all under lib/):
 *   slash commands   commands/index.js (registry), commands/*.js
 *   one prompt       agent/turn.js (shell and model turns)
 *   tool loop        agent/tool-loop.js, loop-control.js, loop-budget.js
 *   limits           agent/limits.js, commands/limits.js; doc/LIMITS.md
 *   turn recording   agent/turn-record.js, session/persist.js
 *                    (turns.jsonl), session/turn-stats.js; doc/TURN-DATA.md
 *   tool modes       agent/tool-mode.js, tool-loop.js, commands/view.js
 *                    (/tools); doc/TOOL-MODES.md
 *   delegates        agent/delegates.js, spawn-agent.js
 *   models, routing  gateway/*.js (availability, rating, exploration,
 *                    quota-trend, headroom, freellm, key-events, skips)
 *   failover         failover/*.js (failover, standby, takeover, breaker)
 *   provider clients clients/*.js (ollama, openai, gemini)
 *   session          session/*.js (persist, session-store, session-cache,
 *                    transcript, scratchpad, session-log)
 *   boot phases      boot/*.js
 *   terminal UI      tui/*.js (tui, chat-repl, panes, pager, keys-help)
 *   file references  project/file-refs.js, project/file-blocks.js
 *   config, CLI      config.js, paths.js, cli/parse-args.js
 *
 * extend:
 *   a slash command: commands/<group>.js, then an entry in
 *     commands/index.js (tests/test-commands-registry.js pins it)
 *   turn behaviour: agent/turn.js, agent/loop-control.js
 *   a limit: the table in agent/limits.js
 *   boot order: main() here and the matching boot/<phase>.js
 *   new state: <area>/state.js (agent, gateway, session) or
 *     session/runtime.js; never in this file
 *
 * --failsafe: bare conversation, no system prompt, project scan, file
 *   attachment, tool loop or "File:" auto-write.
 *
 * logs: session.log (transcript, session/session-log.js); request
 *   logs in ~/.cache/phalanx/logs/ (-x, --debug or DEBUG=1); native
 *   socket traffic with TRAFFIC=<path>.
 *
 * docs: doc/ARCHITECTURE.md, doc/COMMANDS-PLAN.md, TODO.md; tests in
 *   tests/test-*.js
 */

import { exit } from 'std';
import { runtime } from './lib/session/runtime.js';
import './lib/agent/state.js';
import './lib/session/state.js';
import './lib/gateway/state.js';
import { parseArgs } from './lib/cli/parse-args.js';
import { makeSupervisor } from './lib/agent/supervisor-client.js';
import { makeArchitect } from './lib/agent/architect-client.js';
import { selectModelForRole } from './lib/agent/agent-selection.js';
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
  if(runtime.opts.supervisor) runtime.supervisor = makeSupervisor({ model: runtime.opts.supervisor, opts: runtime.opts });

  /* triad wiring: when not in solo mode, auto-select supervisor/architect models
     by strength+tools and instantiate their clients on the runtime. */
  if(runtime.opts.triad && runtime.opts.triad !== "solo") {
    const workerModel = runtime.opts.worker || selectModelForRole("worker", runtime.opts, runtime)?.id || runtime.opts.model;
    const supervisorModel = runtime.opts.supervisor || selectModelForRole("supervisor", runtime.opts, runtime)?.id || null;
    const architectModel = runtime.opts.architect || (runtime.opts.triad === "refine" ? selectModelForRole("architect", runtime.opts, runtime)?.id : null);
    runtime.triad = { mode: runtime.opts.triad, workerModel, supervisorModel, architectModel };
    if(supervisorModel) runtime.supervisor = makeSupervisor({ model: supervisorModel, opts: runtime.opts });
    if(architectModel) runtime.architect = makeArchitect({ model: architectModel, opts: runtime.opts });
  }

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
