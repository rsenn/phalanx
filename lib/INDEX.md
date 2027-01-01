# lib/ index (read this first; paths relative to lib/)
Task -> files:
- pure data models, functions over plain objects: data/message.js (a conversation message), data/conversation.js (the history and its base), data/model.js (a model name; gateway/model.js adds what the gateway knows); doc/32_MESSAGE.md
- slash commands: commands/index.js, commands/*.js; to=TARGET (a command's output to an agent, main or all): commands/send-to.js
- one prompt / chat round: agent/turn.js, agent/chat-round.js
- /goal, turns until the goal is met: commands/goal.js
- question before an agent's shell script, dry run verdict, ALWAYS answers: agent/shell-approval.js
- /apply, handoff tasks with a finished patch, no model: commands/apply.js, apply/apply-run.js, apply/apply-block.js (pure); pasted tool calls and scripts: apply/paste-calls.js
- tool calls, files, patches, scripts out of text: extract/parts.js (`extractParts`), extract/call-shapes.js, extract/loose-json.js (all pure); doc/35_EXTRACT.md
- a tool call that throws: agent/tool-exception.js
- tool loop & tools: agent/tool-loop.js, agent/tool-requests.js, agent/tool-schemas.js, agent/tool-read.js, agent/command-output.js, agent/file-edit.js, agent/replace-declaration.js, agent/tool-mode.js, agent/limits.js, agent/loop-control.js, agent/loop-budget.js
- sub-agents: agent/delegate-tools.js, agent/spawn-agent.js, agent/subagent-dir.js, agent/doc-stream.js, agent/delegates.js, agent/delegate-candidates.js, agent/open-agents.js (`spawn_agent` to an `/agent`), agent/harness-command.js (the main model's `harness_command`: agent commands, agreed by the user)
- models/gateway/failover: gateway/*.js, failover/*.js, clients/*.js
- session/boot: session/*.js, boot/*.js
- -r / --resume [ID]: boot/resume-id.js, tui/resume-picker.js
- TUI: tui/*.js
- command forms (/brief, /handoff, /agent, /review, /config ?, model selector): form.js (`Form`: data model, line
  grammar), form/index.js (readForm, writeForm), one class per form in form/; renderers form/tui.js (FormView),
  form/dialog.js (optionDialog), form/web.js (paintForm)
- a command declared (name, summary, fixed words, typed options): commands/spec/*.js; what is generated from it:
  commands/declared.js (dispatch matching, usage errors, completion, web/commands.js by `UPDATE=1 qjsm tests/test-declared.js`)
- project scan/files: project/*.js
- `planner/review-tasks.js`: what follows a review that did not approve (handoff files, planner round)
- `planner/reply-text.js`: a reply's action written as keyword lines (`READ:`, `TASK:`, `DONE:`...), read as the
  object the JSON gave
- `planner/review-reply.js`: the reviewer's structured verdict (`VERDICT:`, `## GAP n:`, `COMMIT:`)
- planners (/agent, /planner): planner/command.js, planner/remember.js, planner/monitor.js, planner/keep-loaded.js, planner/run.js, planner/session.js, planner/protocol.js, planner/missed-replies.js, planner/rolling.js (rolling review), planner/activity.js (popup pane), planner/live.js (`live=on` watch), planner/bridge-limits.js, planner/site-chat.js, planner/primed.js, planner/apply-reply.js, planner/take.js (/plan-take, commands/plan-take.js); /review: planner/review-report.js, review-options.js
- raw view (Ctrl-W), what went over HTTP: wire/wire-log.js
- status and agents views of the main pane (Alt-V): tui/views.js
- images and clipboard: attach/attachments.js, attach/clipboard.js
- /image, picture generation: commands/image.js, image/request.js, image/library.js (stored images; both pure), image/save.js, image/jobs.js (running requests)
- running shell commands: run-command.js, shell-record.js, shell-trace.js
- folded panels (Alt-R, Alt-A): tui/collapse.js; what a message holds: content-kind.js
- colours and look of the TUI: palette.js, look.js, agent-colors.js
- the line diff under an edit's tool call: tui/line-diff.js
- "which ones" grammar, base class and word helpers: selector.js (doc/25_SELECTORS.md); message selector: selector/message.js; model selector: selector/model.js, gateway/selector.js; view selector: selector/view.js (/view, /copy, /say goals)
- paths and globs: paths.js, rel-path.js, match.js
- event loop stalls: lag.js, perf-stalls.js
- config/CLI: config.js, cli/parse-args.js, paths.js
Key files:
agent/tool-loop.js 824 — tool-calling loop
agent/tool-requests.js 1159 — tool implementations (read_file, list_directory, outline, write_file, run_command, ...)
agent/tool-schemas.js — TOOLS schemas, DONE_TOOL, withDoneTool, unboundedTools, READ_FILE_BOUNDED
agent/tool-read.js — read_file and list_directory: paths, read dedupe, near names
agent/command-output.js — how long tool output is cut before the model sees it
agent/replace-declaration.js — replace_declaration: one JS declaration by name (doc/34)
agent/file-edit.js — path guard, write_file and edit_file, the /undo journal
agent/chat-round.js 487 — failover/streaming chat round
agent/spawn-agent.js 306 — sub-agent dispatch
agent/state.js 294 — runtime state, DOCS_BRIEF, systemNotes
agent/system-prompt.js 133 — built-in system prompt
agent/outline.js — function/class/heading outline extractor
gateway/availability.js 812, gateway/auto-proxy.js 654, gateway/freellm.js 669
clients/ollama-client.js 645, clients/openai-client.js 897, clients/gemini-client.js 479
tui/session-ui.js 900, tui/changes-pane.js — views of /split diff, tui/proxy-pane.js — /split proxy, tui/pane-pager.js — a click on panes 5-8 opens the pager, tui/tui.js 1360, tui/ansi.js — ANSI escape helpers, tui/chat-repl.js 1908, tui/lamp.js 110 — status-bar activity lamp
tui/line-window.js — the wheel-scrolled window of a long panel
tui/life.js — Game of Life world, its creatures, the window on it
tui/sextant.js — SextantMatrix: bit matrix to sextant characters
tui/spinner-anim.js — spinner patterns and colour sweeps
session/session-cache.js, session/persist.js 329, session/runtime.js
commands/project.js 607, commands/view.js 645, commands/help-text.js
project/project-brief.js 420, project/file-refs.js 423
project/doc-refs.js — the files a project's docs refer to
