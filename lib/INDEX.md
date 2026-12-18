# lib/ index (read this first; paths relative to repo root)
Task -> files:
- slash commands: commands/index.js, commands/*.js
- one prompt / chat round: agent/turn.js, agent/chat-round.js
- tool loop & tools: agent/tool-loop.js, agent/tool-requests.js, agent/tool-mode.js, agent/limits.js, agent/loop-control.js, agent/loop-budget.js
- sub-agents: agent/delegate-tools.js, agent/spawn-agent.js, agent/subagent-dir.js, agent/doc-stream.js, agent/delegates.js, agent/delegate-candidates.js
- models/gateway/failover: gateway/*.js, failover/*.js, clients/*.js
- session/boot: session/*.js, boot/*.js
- TUI: tui/*.js
- project scan/files: project/*.js
- config/CLI: config.js, cli/parse-args.js, paths.js
Key files:
agent/tool-loop.js 621 — tool-calling loop
agent/tool-requests.js 1127 — tool implementations (read_file, list_directory, outline, write_file, run_command, ...)
agent/chat-round.js 444 — failover/streaming chat round
agent/spawn-agent.js 308 — sub-agent dispatch
agent/state.js 271 — runtime state, DOCS_BRIEF, systemNotes
agent/system-prompt.js 133 — built-in system prompt
agent/outline.js — function/class/heading outline extractor
gateway/availability.js 782, gateway/auto-proxy.js 654, gateway/freellm.js 595
clients/ollama-client.js 588, clients/openai-client.js 876, clients/gemini-client.js 459
tui/session-ui.js 843, tui/tui.js 1246, tui/chat-repl.js 1624
session/session-cache.js, session/persist.js 335, session/runtime.js
commands/project.js 507, commands/view.js 409, commands/help-text.js
project/project-brief.js 400, project/file-refs.js 397
