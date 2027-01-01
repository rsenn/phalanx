# phalanx index (read this first; paths relative to repo root)
Sub-indexes: lib/INDEX.md (implementation by area), web/INDEX.md (web console), tools/INDEX.md (developer tools),
doc/INDEX.md (design, manual), scripts/INDEX.md, runit/INDEX.md, reference/INDEX.md.

Jump targets (open directly, no search needed):
- main(), boot order: repl.js, lib/boot/
- command line options, parseArgs: lib/cli/parse-args.js
- typed line, reportLine: lib/tui/session-ui.js
- runLine, turn dispatch: lib/commands/run-line.js
- slash commands, runSlashCommand: lib/commands/index.js
- one prompt, runPromptTurn: lib/agent/turn.js
- tool loop, runToolLoop: lib/agent/tool-loop.js
- tool schemas TOOLS, executeTool: lib/agent/tool-requests.js
- chat round, failover, chatRound: lib/agent/chat-round.js
- provider clients, makeClient: lib/clients/make-client.js
- model availability, loadAvailability: lib/gateway/availability.js
- input line, ChatREPL: lib/tui/chat-repl.js
- command forms, TUI and web: lib/form.js, lib/form/
- screen drawing, class Tui: lib/tui/tui.js
- keyboard table, KEY_SECTIONS: lib/tui/keys-help.js
- limits table: lib/agent/limits.js
- settings, env file: lib/config.js
- live session state: lib/session/runtime.js
- persistence, persistState, logTurn: lib/session/persist.js
- updated install, restart offer, clickable /help /restart: lib/session/update.js, lib/tui/status-click.js
- /screenshot, the screen as plain text: lib/tui/screenshot.js, Tui.screenText (lib/tui/tui.js), cmdScreenshot (lib/commands/capture.js)
- /record, the terminal as asciicast: lib/tui/recorder.js, cmdRecord (lib/commands/capture.js)
- /image, pictures through the Images API: lib/commands/image.js (cmdImage, saveLinkedImages), lib/image/request.js, lib/image/library.js, lib/image/save.js, lib/image/jobs.js (startJob, endJob, runningJobs, cancelJob)
- control a running session: ctl.js, lib/agent/control-socket.js

Task -> files:
- build and install: CMakeLists.txt, cmake/Functions.cmake
- web build version, update notes: cmake/web-version.cmake
- tests: tests/ (one `test-<name>.js` per facility, run with qjsm)
- how it is built, gotchas: doc/17_ARCHITECTURE.md
- open work, known defects, history: TODO.md, BUGS, ChangeLog, doc/18_PLAN.md
