# doc/

Design, plans, measurements and reference. Introduction and installation: [README.md](../README.md); open work:
[TODO.md](../TODO.md).

## Start here

| Document | What |
|---|---|
| [17_ARCHITECTURE.md](17_ARCHITECTURE.md) | developer primer: overview, source map, wiring, gotchas, tests |
| [24_CONTEXT-SELECTION.md](24_CONTEXT-SELECTION.md) | selecting and editing the context, message specifier (proposed) |
| [25_SELECTORS.md](25_SELECTORS.md) | model, view and message selectors on one base class (proposed) |
| [29_SESSION-OVERVIEW.md](29_SESSION-OVERVIEW.md) | sessions grouped by what they need from the user (proposed) |
| [30_ENGINE.md](30_ENGINE.md) | engine under `phalanxd`: detachable, resumable, movable sessions (proposed) |
| [31_COMMANDS.md](31_COMMANDS.md) | every command declared as data, the rest generated (wanted) |
| [32_MESSAGE.md](32_MESSAGE.md) | pure data models in `lib/data/`: message, conversation and model |
| [22_MANUAL.md](22_MANUAL.md) | user manual: every feature, option, command and key |
| [18_PLAN.md](18_PLAN.md) | the open work as coarse tasks with steps and order |
| [runtime-environment.md](runtime-environment.md) | what qjsm and qjs-modules give a phalanx or qjs-* script |
| [project-brief.md](project-brief.md) | `/brief`: what it collects and how a local model condenses it |

## Numbered documents

| Document | What |
|---|---|
| [00_J1-STATE.md](00_J1-STATE.md) | several conversations in one process: state inventory of `repl.js` |
| [01_UX-REWORK-HANDOVER.md](01_UX-REWORK-HANDOVER.md) | handover notes of the UX rework |
| [02_UX-REWORK.md](02_UX-REWORK.md) | UX rework (quota first, one way to ask): ideas and decisions |
| [03_LIMITS.md](03_LIMITS.md) | loop limits and waste detectors in one changeable table |
| [04_MIGRATION-TOOLS.md](04_MIGRATION-TOOLS.md) | moving an entry point into `lib/`: planner, plan script, executor |
| [05_TOOL-MODES.md](05_TOOL-MODES.md) | tool modes native, emulated and none |
| [06_MODEL-SWEEP-2026-12-18.md](06_MODEL-SWEEP-2026-12-18.md) | model usefulness sweep (incomplete) |
| [07_TURN-DATA.md](07_TURN-DATA.md) | what is recorded per turn and how to use it |
| [08_PROPOSAL-gateway-hold.md](08_PROPOSAL-gateway-hold.md) | the freellmapi reasoning hold: diagnosis and proposal |
| [09_MODALITIES.md](09_MODALITIES.md) | which gateway models take images and audio |
| [26_REPORT.md](26_REPORT.md) | `/report`: its data model and rules |
| [27_OVERLAY.md](27_OVERLAY.md) | the userscript and the chat view it frames: parts, protocol, install, use, state, pending |
| [33_APPLY.md](33_APPLY.md) | `/apply`: handoff tasks with a finished patch run as a script, the `handoff` block |
| [34_REPLACE-DECLARATION.md](34_REPLACE-DECLARATION.md) | the `replace_declaration` tool: what it replaces and refuses |
| [35_EXTRACT.md](35_EXTRACT.md) | tool calls, files and scripts out of pasted or model text (`lib/extract/`) |
| [36_Y-TASKS.md](36_Y-TASKS.md) | the pending Y tasks and what each waits for |
| [38_AGENT-SYNC.md](38_AGENT-SYNC.md) | how far an agent has seen the session, recap, switching its modes |
| [28_IMAGES.md](28_IMAGES.md) | picture generation and editing: `/image`, the web panel, mask, gallery, events |
| [10_GATEWAY-PROPOSALS.md](10_GATEWAY-PROPOSALS.md) | gateway changes the harness cannot make, and its mitigations |
| [11_DRAFT-gemini-qwen-recovery.md](11_DRAFT-gemini-qwen-recovery.md) | draft: evidence on recovering Gemini and Qwen turns |
| [12_TRIAGE.md](12_TRIAGE.md) | why the guardrails are shaped as they are |
| [13_PROJECT-EXPLORATION.md](13_PROJECT-EXPLORATION.md) | `/brief` modes: measurements and decisions |
| [14_MIGRATION-PLANNER.md](14_MIGRATION-PLANNER.md) | the `repl.js` migration tools and the layout of `tools/lib/` |
| [15_DESIGNATORS.md](15_DESIGNATORS.md) | `provider/model` routing designators with masks |
| [16_HEALTH-EXPERIMENTS.md](16_HEALTH-EXPERIMENTS.md) | model health, exploration and switchover data |
| [19_LOCAL_SCENARIOS.md](19_LOCAL_SCENARIOS.md) | what a small local model can do (`tools/scenario-bench.js`) |
| [19_TANDEM-TRIAD.md](19_TANDEM-TRIAD.md) | architect, worker, supervisor: operation with several models (plan) |
| [20_CLAUDE-SESSIONS.md](20_CLAUDE-SESSIONS.md) | Claude Code sessions as phalanx sessions (plan) |
| [21_TUI-PERF.md](21_TUI-PERF.md) | TUI performance findings, ranked |
| [21_tui-perf/](21_tui-perf/README.md) | the profiling harness behind 21_TUI-PERF.md |
| [23_SHARED-STATE.md](23_SHARED-STATE.md) | what sessions share and what is always asked from the gateway |

## Web planner

| Document | What |
|---|---|
| [web-planner-design.md](web-planner-design.md) | design: a planner model steers executor models |
| [web-planner-ux.md](web-planner-ux.md) | TUI and web UI walkthrough, testable end to end |
| [web-planner-requirements.txt](web-planner-requirements.txt) | the user's requirements |
| [web-planner-ideas.txt](web-planner-ideas.txt) | raw ideas, not yet requirements |

## Other

| Document | What |
|---|---|
| [architect-briefing.md](architect-briefing.md) | protocol for Claude Code as external architect of a session |
| [port-to-bun.md](port-to-bun.md) | what stops phalanx from running on Bun, and the plan |
| [session-analysis.md](session-analysis.md) | what phalanx did with the work it was given (2026-12-24) |

## phalanx/ (the stack with shish)

| Document | What |
|---|---|
| [PITCH.md](phalanx/PITCH.md) | the idea and what exists of it |
| [SPEC.md](phalanx/SPEC.md) | technical specification (draft) |
| [JS-API.md](phalanx/JS-API.md) | the shish host API in JS (draft) |
| [WASI.md](phalanx/WASI.md) | one browser WASI host for shish, QuickJS and phalanx |

## history/ (finished migrations)

| Document | What |
|---|---|
| [COMMANDS-PLAN.md](history/COMMANDS-PLAN.md) | every slash command into `lib/commands/` |
| [MIGRATION-ROADMAP.md](history/MIGRATION-ROADMAP.md) | `repl.js` into `lib/`: tooling status and acceptance |
