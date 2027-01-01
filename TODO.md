# phalanx TODO (rewritten 2026-12-22)

Open work only, in priority order. Every item has a tick box: `[ ]` open, `[✓]` done (then delete it). Done tasks
are removed (git history, `ChangeLog`, `README.md`, `doc/17_ARCHITECTURE.md` have them). IDs stay where `doc/18_PLAN.md`, `BUGS` or the `ChangeLog` use them. Size: S under an hour, M a session, L
several sessions. Owner: U the user, H this harness, G the freellmapi gateway, Q the qjs-modules session. Defects are in
`BUGS`; facts behind the health work in `doc/16_HEALTH-EXPERIMENTS.md`, gateway wishes in `doc/10_GATEWAY-PROPOSALS.md`
(policy A2: nobody patches freellmapi, the harness mitigates).

Handed to smaller models, one file each in `handoff/` (untracked), still open there: N5, N18, J13.2,
H12.3, H12.4, Y28.3.

## Task IDs: what each letter has in common

Every item with a tick box has an ID, `<LETTER><number>[.<sub-task>]` (rule: `CLAUDE.md`, "Task IDs in
TODO.md"); the letter says what kind of work it is. `doc/18_PLAN.md` has the long form of A-N (its sections have
the same letters); R-Y come from later work and are described here. P1-P9 are the priority sections of this file,
not task IDs. The ids of session analysis are another series and are named as "session-analysis ...".

Open = IDs with an open box (sub-tasks not counted). Size is the S/M/L of the items (S under an hour, M a
session, L several); Owner as at the top of this file. "Alone?" says whether it needs only the checkout (yes), a
decision or data first (partly), or a live session, model, terminal or another repository (no).

| Letter | What the tasks share | Open | Size | Owner | Blocked by | Alone? |
|---|---|---|---|---|---|---|
| A | decisions and housekeeping that wait on the user (cleanup of big files) | 7 | S | U | the user's decision (A3: strace logs, `harness.mp4`) | no |
| B | health plan: measured experiments on failover and quota use (`doc/16_HEALTH-EXPERIMENTS.md`), "after" columns to fill | 3 | S-M | H | B1 needs a full day of real use; B3-B5 wait on B1 and on the load-share decision | partly |
| C | live verification debts: code that exists and passes fake tests but never ran against real providers, a proxy, a bridge or a terminal | 5 | S-M (C6 M) | H, U | real quota (429s), Tor or SOCKS, chat-bridge, a real terminal | no |
| D | gateway and failover behaviour (what to ask of freellmapi, what the harness mitigates) | 0 | S-M | H | live check; gateway wishes are policy A2 (nobody patches freellmapi) | no |
| E | proxy, Tor and the exit address | 1 | S-M | H | real address changes, a second model for `/proxy keyless fix` | no |
| F | exploration and rating: probing models, identity, tiers, rating weights | 3 | S-M (F8 M) | H, U | F8 weeks of `turns.jsonl`; F1 and F10/F12 a user decision or a look; probes spend quota | partly |
| G | events, statistics and persistence (quota history, `/events`) | 1 | S | H, U | G2 waits on B3/B4; G1 and G6 need one look in a session | partly |
| H | terminal UI: panes, popovers, keys, layout | 3 | S-M | H, Q | a real terminal; H7 moves helpers to qjs-modules (the Q session) | partly |
| I | files, context and compaction: attaching, takeover, prompt budget, Context view | 2 | S-M | H | I4 design (abort and resume), I5 lives in chat-bridge, I6 needs live runs | partly |
| J | agents, peers, sessions, providers (`Agent` class, delegation, headless Claude) | 10 | L (J5, J6 S) | H | big refactor of `main()` locals; J4 must never read the OAuth token | yes, but large |
| K | chat-bridge parity: what the bridge sites lack compared with real providers | 7 | not sized | H | chat-bridge work only resumes in the qjs-lws checkout | no |
| L | coding quality of the models: assessments of how well they edit and use tools | 4 | S-M | H | a model has to run each task; every failure becomes a `BUGS` entry | no |
| M | documentation and the demo (README, `/help`, ARCHITECTURE kept true) | 1 | S-M | H | M3 is continuous; M1 re-runs the binding demo with a model | partly |
| N | open bugs, numbered as in `BUGS` | 7 | M | H | profiling a live session (`perf record -g -p PID`) | no |
| R | review of recent runs: re-check something that already landed (cancel paths, triage fixes, lag) | 9 | S | U, H | a real session; R6/R7 need `perf` during a stall | no |
| S | shell and small additions: shish gaps, the shell AST, the progress bar | 1 | S | H, U | S1 needs days of `shish-gaps.jsonl`; S2 a live shell turn | partly |
| T | theme and terminal rendering: palettes, SGR cache, panel styles, light backgrounds | 1 | S-M | U, H | a real terminal and the user's eye | no |
| W | the web console: activity stream, spinner, installable console, net panes | 1 | S | H, Q | a browser and a phone; W2/W3 touch qjs-modules (Q) | no |
| X | triage of overnight and task-file runs (failure rates, spirals, stalls) | 1 | S-M | H | the next overnight run | no |
| Y | newer features, mixed: audio and image upload, resize, background shells, model sweep, Bun port, extraction from qjs-lws | 19 | S-M (Y3 L) | U, H | live sessions and the phone; Y3 and Y6 wait on user decisions | partly |

The letter of a task you add: use the one that fits; a new kind of work gets a new letter and a row here.

## Open right now

- [ ] **Y49** `$SCRATCH/name` in the planner's `READ:`, `PATCH_FILE:` and `WRITE_FILE:` (`TASK:` `files:` stays):
  proposed, waits for a yes. Today only `sh` blocks reach the scratchpad (`lib/planner/session.js:inside`,
  `lib/planner/run.js:projectFiles`)
- [ ] **Y48** planner and reviewer replies as structured text, JSON still read
  (`doc/web-planner-design.md`, "Reply format"): built; open: not tried with a real web chat
- [ ] **Y47** popup lamp button for "replies take effect", `live=on` (`doc/38_AGENT-SYNC.md`, "Replies take
  effect"): built; open: not seen in the browser, not tried with a real web chat
- [ ] **J21** rolling review: a `role=reviewer` agent follows the main model lap by lap and may nudge, stop, clear and reprompt it, or take over as planner (`doc/17_ARCHITECTURE.md`, "Rolling review"). Built; open: not tried with a real web chat; clear and takeover not seen in a running TUI
- [ ] **J20** follow-up in a chat a planner reopens: `role=reviewer` tells the chat its role on connecting
  (`doc/38_AGENT-SYNC.md`, "Connecting as reviewer"): built; open: not tried with a real web chat
  - [ ] **J20.1** `/review` takes the messages from the task's start (prompt or task-file read), with or without an uncommitted change (`doc/17_ARCHITECTURE.md`, "What /review reviews"). Replaces the `since=COMMIT` idea.
- [ ] **J22** a chat told the rules of an older version of phalanx counts as primed; not designed
- [ ] **Y43** rebuild agent settings from a chat's history (next, after the Y42 resume prompt is committed): on
  taking a chat, tell which turns are harness <-> agent (planner rules, tool results, monitor reports, mode
  notices) by their framing, and from them the `/agent` configuration: role, tools=, write=, style=, monitor.
  Source: chat-bridge `.../items` (as `lib/planner/primed.js` reads it); framing in `lib/planner/protocol.js`,
  `session.js`, `monitor.js`. Decide and record in `doc/38_AGENT-SYNC.md` before code
- [ ] **Y46** structured review reply (`VERDICT:`, `## GAP n:`, must/minor): built; open: not tried
  with a real web chat.
- [ ] **Y44** activity pane instead of the `/agent` form for a chat with an agent: built; open: not seen in
  the browser, and the counts start over with the session
- [ ] **Y45** popup pane while a `/review` runs: built with Y44 (`doc/38_AGENT-SYNC.md`, "Activity pane");
  open: not seen in the browser
- [ ] **Y42** agent sync, recap and live mode switches (`doc/38_AGENT-SYNC.md`). Built and unit tested; open:
  - [ ] **Y42.1** try with a real web chat: behind line, recap, `/agent set` mid-run, a shell block asked and run,
    `write=heredoc`, `/apply to=agent-1` with a pasted reply
    Also the resume question: an unanswered tool call, at reopen and after typing in the chat
  - [ ] **Y42.2** postponed: `msg:+agent` trace filter in `lib/selector/message.js`
  - [ ] **Y42.3** popup has no field for a goal (`/say`); a form change overwrites what is typed in the message box
- [ ] **Y41** format detection on bytes, `lib/detect/` (`37_DETECT.md` under doc, in the Y41.1 patch). Task files in
  `handoff/format-detect/`: Y41.1-Y41.4 are finished patches, the rest move one site each onto them.
  - [ ] **Y41.1** lib/detect/bytes.js, blocks.js: input forms, fences, diffs, patch markers; the design doc 37_DETECT.md
  - [ ] **Y41.2** lib/detect/marks.js: markdown marks, language and diff sign of one line
  - [ ] **Y41.3** lib/detect/probe.js: JSON, XML, binary, shebang, image type
  - [ ] **Y41.4** lib/detect/path.js: what a token has of a file name
  - [ ] **Y41.5** migrate: scriptOf on the block scanner (lib/project/scenarios.js)
  - [ ] **Y41.6** migrate: File: blocks on the block scanner (lib/project/file-blocks.js)
  - [ ] **Y41.7** migrate: extractJson on the block scanner (lib/agent/bounded-prompt.js)
  - [ ] **Y41.8** migrate: numberBlocks on the block scanner (lib/project/scenarios.js)
  - [ ] **Y41.9** migrate: extract/parts fences on the scanner rules (lib/extract/parts.js, lib/detect/blocks.js)
  - [ ] **Y41.10** migrate: content-kind on the detectors (lib/content-kind.js)
  - [ ] **Y41.11** migrate: isMarkdown and isCode on the detectors (lib/tui/markdown.js)
  - [ ] **Y41.12** migrate: markdown stream fences (lib/tui/markdown.js)
  - [ ] **Y41.13** migrate: isJson on the probe (lib/tui/rawcolor.js)
  - [ ] **Y41.14** migrate: colorContent fence state (lib/tui/rawcolor.js)
  - [ ] **Y41.15** migrate: colorReasoning fence state (lib/tui/rawcolor.js)
  - [ ] **Y41.16** migrate: blockPainter on the scanner (lib/planner/block-ink.js)
  - [ ] **Y41.17** migrate: wire log body kind (lib/wire/wire-log.js)
  - [ ] **Y41.18** migrate: scenario view XML test (lib/project/scenario-view.js)
  - [ ] **Y41.19** migrate: argSyntax diff and JSON tests (lib/look.js)
  - [ ] **Y41.20** migrate: imageExt from the probe (lib/image/request.js)
  - [ ] **Y41.21** migrate: looksLikePath of file refs (lib/project/file-refs.js)
  - [ ] **Y41.22** migrate: doc refs path and fence tests (lib/project/doc-refs.js)
  - [ ] **Y41.23** migrate: looksLikePath of the delegate check (lib/agent/delegate-check.js)
  - [ ] **Y41.24** migrate: looksLikeReport on line marks (lib/session/report.js)
- [ ] **Y39** one tolerant parser for tool calls, files and scripts (`doc/35_EXTRACT.md`). `/apply` and model
  replies use `lib/extract/` ✓. Postponed: **Y39.1** `lib/planner/protocol.js` and the chat-bridge's
  `tool-calls.js` (in qjs-lws) still parse with their own code.
- [ ] **Y40** left over from finished tasks:
  - [ ] **Y40.1** try live: `/plan-take`, `/agent replay` and `delete`, background jobs across a real `/restart`
  - [ ] **Y40.2** multi-select in the `/model skip` chooser and in web clients
  - [ ] **Y40.3** web: audio upload and a page-wide drop zone
  - [ ] **Y40.4** `replace_declaration` for other languages than JavaScript

- [ ] **W9** agent switch on the chat view: the TUI's `/agent`, `/brief`, `/handoff` and `/review` forms and a
  Resume button (`doc/27_OVERLAY.md` "Agent switch"). Run with a stand-in bridge; left: one run on a real chat site.
- [ ] **W8** link of a web chat and a session (`doc/27_OVERLAY.md` "Link dialog"): the dialog is removed, auto-connect
  stays. Left: the chat's system prompt, `chat=new`/title agents.
  Then more modes, not designed (doc/27 "More modes"): the chat runs tool
  calls, either side reads the other's history, the main model steers the
  chat, briefs and handoffs both ways.

- [ ] **H22** idea only, not planned (2026-12-31): a 5x3 cell spinner (10 x 9 pixels) running a Pac-Man and ghost
  chase (no maze) or Space Invaders with a ship. Colour is per cell. A third row needs a line above the rule,
  which the two-row spinner decision (doc/17) rules out today.
- [ ] **H23** idea (2027-01-01): when a turn is done and the transcript has stopped, the snake escapes the spinner,
  flees up into the blank space, slips behind paragraphs and hides. Blank cells only; any output, scroll or key
  takes it away.
- [ ] **J19** engine: detachable, resumable, movable sessions under `phalanxd`, asked 2026-12-31 (no tmux). Design in
  `doc/30_ENGINE.md`, proposed; nothing built. In this order:
  - [ ] **J19.1** (M) engine mode without a terminal; `phalanxd` starts, stops and lists engines, which survive its
    restart and get the asker's environment.
  - [ ] **J19.2** (L) checkpoints in `runToolLoop`, loop counters into one object, owner lock, no call run twice;
    `/restart` keeps the running turn.
  - [ ] **J19.3** (L) TUI as a client of the engine: structured events for all it draws, detach and attach; then the
    H18 screen attaches and starts background sessions.
  - [ ] **J19.4** (L) move between machines; postponed until J19.1-3 are done.
- [ ] **H18** session overview, asked 2026-12-31: `/sessions` grouped into Needs input, Working and Completed, one
  status line per session, read from a state file each session writes. Design in `doc/29_SESSION-OVERVIEW.md`,
  **waiting for approval**.
- [ ] **W7** (built, not tried on a chat site) overlay redesign, asked 2026-12-31: chat view served by the web server,
  userscript only frames and relays it (`doc/27_OVERLAY.md`). Left: live test on a site with the frame (kimi, deepseek,
  qwen) and one with the `⧉` window (gemini, chatgpt; version 10 offers the window there by itself); the "no relay" on kimi.ai (console tab was in another browser).
- [ ] **A12** batch of 2026-12-31, "do those tasks", in this order, each tested, installed, committed and
  pushed: Done: 1-6 (6 was already in), 8; 9 (was already in), 10; 7 (a live edit, uses quota) waits for a yes.
  (1) BUGS task-file-cap-counts-session, (2) js-result-escapes-capture,
  (3) rename-keeps-old-cache-key (with N5), (4) planner-done-without-writes, (5) C15, (6) C14, (7) Y23.3 (ask
  before sending), (8) Y26 live check, (9) H9.2, (10) I8.4.
- [ ] **J17** get the open tasks of `handoff/status.md` done by any route (`/agent`, `spawn_agent`, a
  main model: deepseek, glm, qwen, nemotron, gpt), and note which routes work. Running now:
  `handoff/RUN2.md` in session `phalanx`, agnes planning, `deepseek-v4-flash` sub-agents. Other models
  go into their own sessions and git worktrees, so nothing collides. N5 is not in that run.

- [ ] **H16** views of the main pane (Alt-V, `lib/tui/views.js`), still in the conversation: the boxed panels of
  planner and monitor agents (`lib/planner/run.js`), the retry and failover notes of `lib/agent/chat-round.js`
  (kept there on purpose, they explain why a turn waits), takeover cards; a sub-agent's tool line in the agents view
  cannot be opened by a click; one view per agent; a mark in the conversation view when status has something new.

- [ ] **L11** analyze the triage of the "phalanx" session run that works through `handoff/RUN.md` (planner with a
  qwen3.8-27b executor): `qjsm tools/triage.js --session phalanx --all`. Postponed until the run has ended.

### Image generation and editing (Y23-Y29, from the review of 2026-12-30)

In this order; C13 (live checks) belongs to it and stays below.

- [ ] **Y23** (H, S) picture requests reach the gateway (`doc/09_MODALITIES.md`): built and tested against a mock,
  waits for the live check.
  - [ ] **Y23.3** live check, ask before sending: one edit and one masked edit. Open: which mask pixels aihorde
    repaints (`-m` means the see-through ones)
    2026-12-31: the whole-picture edit works (`freellm/@cf/black-forest-labs/flux-2-klein-4b`; asked `.png`
    512x512, got `.jpg` 1024x1024). That model refuses a mask; only aihorde takes one, and `freellm/Deliberate`
    gave no picture in 600s. The mask question is still open.
    Tried 2026-12-30 with `freellm/Dreamshaper` (aihorde): the gateway took both requests, neither gave a picture
    (one `Image generation timed out`, one no answer within 900s). The mask question is still open.
    A FLUX.2 klein edit failed inside the gateway (`doc/10_GATEWAY-PROPOSALS.md` 4.5): the edit path waits for that
    fix or for aihorde.
    With Cloudflare bypassing the proxy a FLUX.2 picture was made; the edit then hit the daily neuron allowance
    (429). Send it again on a later day.
- [ ] **Y27** (H, S-M each) TUI
  - [ ] **Y27.4** inline preview with kitty or sixel where the terminal can. Not done: the transcript rewraps
    and redraws its lines, which breaks those escape sequences; needs picture support in the TUI first.
- [ ] **Y29** (H, M) after C15: an image tool the chat model calls, and the result given back to it to judge.

- [ ] **Y21** capability probes from inside phalanx: `tools/modality-probe.js` with the saved dashboard login, and
  a probe from a slash command (`/model caps`, `/gateway media` are in).

- [ ] **K5** shared chat-bridge runit service: installed disabled (2026-12-28). Open:
  enable it when the user says so, then check the display and Chrome access.

- [ ] **N9** (in progress, fix asked of the `qjs-lws-2` session) `USER ... TX n bytes` traces on the TUI from the control socket's
  `Bun.listen`. After it is installed: run a `Bun.listen` script, check no RX/TX line, `/restart` the sessions.
- [ ] **A6** (postponed, waits for the user) resend `/brief from scratchpad/brief-agent-brief-handoff-input.md` to the `phalanx`
  session (it was cancelled); `/brief from` reads only the doc files it names, not the sources.
- [ ] **L8** (in progress) lfm3 scenarios (also run all eight with `--repeat 5`, with and without `--think`), `doc/19_LOCAL_SCENARIOS.md`: `tools/scenario-bench.js` (recon, shell, edit).
  Then run it on lfm3 when no other client holds the model and the load is low
- [ ] **N10** (waiting for evidence) BUGS batch 2026-12-28, one commit each, in this order:
  - [ ] **N10.2** `ui-stalls-in-pane-and-model-lists`: the perf slices of `tools/perf-stalls.js` name C functions only and are mostly of one session. Seen
    2026-12-31 in `lag.jsonl`: most slow timed sections are `paneLines` (about 200 ms), the view not recorded.
    Its rows are now `paneLines:MODE`; after some days of use read which view it is and fix that
  - [ ] **N10.3** `stream-dropped-in-long-reasoning` (qjs-lws lib/lws/protocols.js): not reproduced over TLS/h2, no code change, waits for a real drop
- [ ] **N11** why the chat-bridge processes of the qjs-sound session died (ECONNREFUSED; they are restarted now)
- [ ] **L9** (paused) USB-MIDI bridge through the planner; executor qwen3.8-27b (`/model pin qwen3.8-27b`, no quotes;
  read the model in the worker's first turn row). Planner bridge:qwen, its code blocks read since 449a6d0; the
  last run was stopped by a restart of all sessions at 22:33, before its first reply. Rules and tasks at the top
  of `~/Sources/USB-Stack/TODO.md`; skill `phalanx-drive`. Next: a new run, then verify both builds (MIDI and CDC)
  and the 101-byte descriptor in the hex, then the hardware test (user)
- [ ] **K6** deepseek through chat-bridge: the site answers "Send failed. Try again later.", the bridge reports a 504
  (queued in the qjs-lws-2 session)
- [ ] **C10** (S, U) restart the running chat-bridge so it takes the DSML tool-call fix (qjs-lws `d7321f3`), then one
  live deepseek turn with a tool call: tested there, never tried against the site
- [ ] **A7** keep lfm3 warm with ollama `keep_alive` "30m": offered 2026-12-27, not decided
- [ ] **K7** chat-bridge, in the qjs-lws-2 session (after its upload work). At 22:50 qjs-lws has committed upload
  notes (`db9b393`), none of these yet
  - [ ] **K7.1** reuse an open unused tab before creating one and close the other unused ones (keep 1 per provider)
  - [ ] **K7.2** switch between the 2 Google logins for gemini (`https://gemini.google.com/u/N/app`)
  - [ ] **K7.3** reported: qwen code blocks carry line numbers
- [ ] **H11** configuration forms for `/brief`, `/handoff`, `/agent` (approved 2026-12-27)
  - rule: the command line is the only state; typing updates the form, the form rewrites the line in place
    (words the form does not show stay as they are); partial input shows a fault, the text is not touched
  - two views of one form: modal (bare command, Run executes) and docked under the live prompt (focus key)
  - qjs-modules `terminal/form` (stateless `form`/`formKey`, plain JSON fields): asked session `qjs-modules`
  - tried 2026-12-27 in a TUI with the installed `qjsm`: the `/config ?` dialog saves; the `/brief`, `/handoff`,
    `/agent` forms open; `/agent` run with Enter; docked `/handoff` (Ctrl-X f) edits the line. The web forms are not
    tried
  - [ ] **H11.3** the user's own look, in the terminal and the web console
- [ ] **K8** chat-bridge file blocks (`qjs-lws/examples/chat-bridge`, asked 2026-12-27, DeepSeek first)
  - `WRITE_FILE:` and `PATCH_FILE:` code blocks become `write_file` / `edit_file` calls; its README, "File blocks"
  - [ ] **K8.4** needs the user's OK: install (a full qjs-lws install would take other sessions' uncommitted work
    along; meanwhile `CHAT_BRIDGE=<checkout>/examples/chat-bridge/chat-bridge.js`)
- [ ] **L10** PIC experiment: DeepSeek web chat decides the engineering, a local model executes (USB-Stack, USB-MIDI)
  - goal: find out whether the pair can do PIC firmware; DeepSeek plus agnes-2.5-flash: not shown yet
  - [ ] **L10.1** next run, local executor: qwen3.5:9b, nemotron-3.5-bolt:e4b or gemma4:e4b (8 GB GPU, needs 16k+ context)
  - [ ] **L10.2** before it, proposed and not approved yet:
    - the check is a real build (`make` to a .hex), required by the planner protocol
    - empty completion goes to another model (pins kept); abort runaway reasoning
    - harness copies files itself; refuse contradictory or oversized tasks
    - planner gets the USB-MIDI descriptor facts from a file, not from memory
    - recon returns lines of a range instead of "outline only"; make the re-read hint followable
    - small: `.-<ts>.md` transcript name, "Copy/Download" text in replies, "idle" while the planner runs
  - [ ] **L10.3** proof: flash the picstick, `lsusb -v` and `amidi -l`
  - [ ] **L10.4** small-model comparison (under 4 GB, untested): qwen3:4b-instruct (2.5 GB, first try), lfm3 (1.1 GB),
    lfm3-omni (2.0 GB); all list tool support
    - a fixed set of 3-4 small tasks on each model; count first-try compiles
    - one file per task, the text to change and a compile check; back to DeepSeek after 1-2 failed builds
    - exact edits go through the planner's `patch`, so they do not count for the model
  - done: token cap counts fresh tokens, no accept of a failed task, planner pane
  - [ ] **L10.5** run 2026-12-27 (USB-Stack, agent-2, 28 replies) read; open findings:
    - checks were grep/test only; `usb_app.c` does not compile (3 conflicting types, XC8 2.46), the device
      descriptor is a `uint16_t` array, AC header / OUT jack / IN endpoint association are wrong, OUT is never
      re-armed, `configurations.xml` still lists the CDC files, no `main.c`, `Makefile.picstick`, ChangeLog
    - about 15 exploration rounds against the "2 or 3" rule
- [ ] **C11** takeover (`chat=URL|TITLE`) and option dialogs: built and installed 2026-12-26. Open:
  - [ ] **C11.1** no dialog tried in the web page
  - [ ] **C11.2** live takeover not proven: DeepSeek said "done" from memory (fixed, not retried, signed out); the Gemini
    retry passed but printed no "taking over" note, check which chat it used
  - [ ] **C11.3** `chat=resume|new` (2026-12-28): done on both sides (chat-bridge d5d7609). Open: no `chat=new` run tried from
    phalanx; the sidebar title search is not proven live

- [ ] **Y18** web planner build (in progress, spec `doc/web-planner-ux.md`), in slices, each with its test:
  - not built: a goal typed in the web chat watched live, resume of a web chat after a restart
  - decided 2026-12-26: `patch`, `probe`, `ask_planner` are in; agents drive or watch only main; mixed log, status
    pane above sub-agents, context pane with turns loaded, `/context` for an agent; close never deletes a chat
  - the user has not tried it yet
  - decided: the report after a task is sent by itself in auto mode, answered `ACCEPT` or `REDO`
  - done 2027-01-01: `/context agent-1` and the agents in the context pane
  - open: lessons kept between runs; a goal typed in the web chat
    is read only when the agent is opened again, not watched live; dialogs for `/limits`, `/delegate`, `/tandem`
    (proposed, your decision)

- [ ] **Y20** web planner helper (`doc/web-planner-design.md`, requirements `doc/web-planner-requirements.txt`).
  Exists: `/agent` and `/planner` (kept planners, web chats bound, restored after `/restart`), `/monitor`, `/review`,
  `/export tools`, `/handoff for=planner`. Done: `/plan-take` for a pasted reply (2, lists only; not yet tried in a live session).
  Open, by the design's build order:
  `spawn_agent keep: true` (4), the triggered reports and per model lessons of the loop (6), the `peer:` backend and
  pin (7), `/gates` (8). The bridge work handed to `qjs-lws-2` (2026-12-25) is checked there, not here.
- [ ] **R9** session-analysis M1-M5, L1, C1-C3, D1-D3, implemented 2026-12-25. Open: a live check in daily use (the nudge
  and the card with a gateway model; C3: Esc checked live on a local Ollama turn, the other sources not).

- [ ] **A8** survey (see `HANDOFF.md`): the `physical-modelling` session is idle and none of the 67 names is filed (checked
  2026-12-24 18:15). Needs the user: restart or drop it.

Planner, Worker, Reviewer loop (2026-12-24, user; ahead of the two batches below; `doc/19_TANDEM-TRIAD.md`; tested with
fake clients; one commit each). A to D done.
- [ ] **J9** left: one live run with real gateway models (quota); per-role context for planner and reviewer.

UI and readout batch (2026-12-24, ahead of the batch below; no user, no eyes; one commit each, installed, pushed):
Left out: C6, R3, W-checks, T1-T6 (eyes, a real terminal or browser), H4, H5, Y4, UX rework (your decision), H8 (other
repository), Designators step 4 (which rows: your call).

Backlog from the "rsenn" session (2026-12-24; done as far as no decision is needed, reported back). Still open:
`piped-prompt-syscallerror` (not reproduced), the two stall entries (perf on a long-used session), prompt cost and the
rest of P4/P5 (your targets and decisions).

Batch of 2026-12-24 (every task that needs no user, quota, eyes or other repository). One commit each, in this
order: unit test, full suite, `smoke.sh`, install, commit, push `origin`; sync `local` once at the end.

- [ ] **A9** I4 rest (abort an expensive request at a takeover: needs a rule for "expensive"), I6 (needs live runs): your call.
- [ ] **A10** your call: split the `state.js` files and import cycles; J1 in the steps of `doc/00_J1-STATE.md`.
  Looked at 2026-12-24: 55 modules are one import cycle (agent, commands, gateway, failover, project, session,
  `tui/session-ui`), so splitting `state.js` alone cuts none of it; it needs a rule for which layer may import which.
  J1 asks for a real-session check after each step.

Not in the batch: A3, P4 open decisions, B3-B5, G2, Y3, Y4, UX rework, Y6 repo (user decisions); Y13, Y1, F probes,
B6, most C items (provider quota or real 429s); T items, W-checks (eyes, phone, browser); F8, X10, B1 (elapsed
time); K, I5, H7, W2, W3 (other repositories).

## Session analysis (2026-12-24)

Findings, metrics and the full tables are in the document; the ids below are its ids.

- [ ] **R11** session-analysis M9, M10, C6, C8, D5 (P2): see the document.

## Checks and install

Checks before a commit: `for t in tests/test-*.js; do qjsm $t >/dev/null 2>&1 || echo FAIL $t; done`,
`qjsm tests/test-check-scopes.js`, `bash smoke.sh`. Known failures that are not regressions: `test-shells-pane.js` (needs
a terminal: `script -qec "qjsm tests/test-shells-pane.js" /dev/null`), `test-triage-handoff-repro.js` (truncated WIP,
untracked). `tests/test-theme-sample.js` skips itself without a tty. Install: `cmake -S . -B build/$(gcc -dumpmachine) &&
sudo -n cmake --install build/$(gcc -dumpmachine) && sudo -n sv restart phalanxd`, then `/restart` the sessions.
Scripts that talk to the gateway use `FREELLMAPI_URL` and `FREELLMAPI_KEY`, never `OPENAI_API_URL`.

## P1. Defects with a code-only fix (do first)

(empty)

## P2. Close the loop on what landed (verify, then delete the bullet)

- [ ] **X13** turn guards (H, S): in the next overnight run check eager read withdrawal, the no-write warning and
  the 200000-token cap for task-file turns (`BUGS` `read-only-spiral-never-edits`, X10: repeat the triage with
  `--since 2026-12-17`, the failure rate is the measure).
- [ ] **J10** tandem build (H, L; `doc/19_TANDEM-TRIAD.md`): steps 1-5 done (`/tandem`, bounded-prompt contract, prompt id + critique row). Next: 6 measure solo vs tandem vs triad; then the Claude headless client (`claude:NAME`).
- [ ] **F13** designators (H, M; `doc/15_DESIGNATORS.md`): steps 1-2 done (`lib/gateway/designator.js`, `/gateway where MODEL`, `/gateway has PROVIDER[#KEY]`; try them live, they need the dashboard session). Step 3 `/model` pin done. `/model skip` and key scope are on it too (try live). `/route` and `/tandem` done. Step 4 open: `routedVia` in status and net panes is already `provider/model`; say which events and turn rows should change too.
- [ ] **J11** supervisor and triad (H, M): both landed and default off; one live run each (`--supervisor MODEL`, `/triad watch`),
  record what they cost per turn.
- [ ] **R12** landed 2026-12-22, one look in a real session each (U/H, S): I3 compaction (gateway summarizer, pinned skills), I7
  Context block in the Status pane, Y2 resize re-wrap, T2 SGR cache, T5 palette entries, G1 quota/standby/provider events,
  F10 saved `/model` lists, G6 local-model panels, F12 gateway details, S2 sliced `/brief from`, `/model skip` hints.

## P3. Live checks that need a real session or a model

- [ ] **R1** rest (U/H, S): one Ctrl-C (hard cancel) while a command runs; `for_each` stopping at the first miss, `build` in a usage row (need a model that calls them).
- [ ] **R2** (H, S) triage items of 2026-12-09 measured live: near-miss names, read-only streak hint, bare `continue`, capacity wait.
- [ ] **R3** (U/H, S) `/split net` while a reply streams (flicker; panel frame vs wrapped text in `/view` panels).
- [ ] **R5** (U, S) project exploration judged on more projects: read `CMakeLists.txt`/`README.md` first, never cut root files.
- [ ] **R6** (with R7) (H, S) `/events lag` stalls of 2.27 s every 6.5 s and `writeQuota` rows of 300-980 ms (`perf record -g -p PID`);
  `/split status` spawns `ss` every 3 s (byte counters on LWSSocket, qjs-lws side).
- [ ] **Y13** model sweep batch 1 (U/H, M, INCOMPLETE; `doc/06_MODEL-SWEEP-2026-12-18.md`): only qwen3.8-27b measured. Start with
  `--no-failover` (or after P1.2): gemini-flash, agnes-2.5-flash, nemotron-3-ultra-550b-a55b, qwen3.8-flash,
  gemini-3.1-flash-lite, then both Gemini models; T1 and T2 per model, answer prompts with `phalanx-ctl reply ID "Yes, this
  edit"`, read each row's `models`, not `requested`; update the report. No limit/rating/breaker changes.
  Check whether other boot modules destructure `runtime` at load time (the `prefillHook` class of bug).
- [ ] **C13** (U/H, S) `/image` against the real Gemini web (quota: about 3 pictures a day, ask before sending):
  one generation with a reference, `-e last`, `-e last -m MASK.png`, and a `--model gemini-image` chat turn.
  And `/image refine ID region=... composite=on` (`edits` by `image_id` has no live run); list, info,
  link, ops and get are verified against the live bridge.
  Tested otherwise only against mocks and chat-bridge's `imageApi` with a faked page. Postponed: an image tool the model
  can call itself, and showing the pictures in the web console.
- [ ] **C6** (U/H, M) one sitting in a real terminal: pager filter and multi-select, colours, long reasoning panel, Ctrl-O.
- [ ] **C12** (H, S-M each) live checks, was C1 rest, C2-C5, D5, C8, C9, L1/L2. Every failure becomes a `BUGS` entry.
  - [ ] **C12.1** the give-up panel
  - [ ] **C12.2** the likely-routes list
  - [ ] **C12.3** `/model key:ID`
  - [ ] **C12.4** tier sweep
  - [ ] **C12.5** Tor/proxy policy
  - [ ] **C12.6** agents (`spawn_agent`, `restart_harness`)
  - [ ] **C12.7** `--provider bridge`
  - [ ] **C12.8** `lib/agent/edit-check.js` (tune `MAX_INSERT_LINES`, 40 is a guess)
- [ ] **W6** web checks (H, S): W1 live activity stream, W4 spinner and quips, W5 installable console and token login (cookie across
  browser restarts, new release replaces the cached shell); the W-net panes; S3 fluent progress bar.
  Web gaps vs the TUI: pickers/pager/theme editor are TUI only.

## P4. Measured failover and rating work

- [ ] **F8** (H, M) after a few weeks of `turns.jsonl` (`doc/07_TURN-DATA.md`): fit rating weights, quality term in `score()`.
- [ ] **B3** rest (with B4, B5) (H, S-M) headroom for platforms without a month budget (needs a load-share term, your call; B1 is in `doc/16_HEALTH-EXPERIMENTS.md`);
  the req/day meter feeds rating and exit; which tokens `budget.totalUsed` counts (584M vs 876M), then the quota bar text.
- [ ] **G2** rest (H, S) feed the trend to B4 (waits for the B3/B4 headroom decision).
- [ ] **E4** rest (with E5) (H, S-M) `ipLimitedPlatforms`/`clearCooldowns` from real address changes; `/proxy keyless fix` second model.
- [ ] **F4** (with F6 rest, F1) (H, S-M) explored identity decision; TCP check to the model's upstream; probe Ollama and Gemini at tier 0.
- [ ] **B6** (H, S) 400/1500 tier 1 rerun for `nemotron-3.5-lightning` when usable.
- [ ] **B10** speed-up of long turns (H, M): switch-and-return failover for a cooling pinned model, pacing below the key limit,
  low reasoning effort for read/edit turns, one-line stubs for old results, `/continue N`.
- [ ] **A11** open decisions (U): the last-resort fallback still answers a turn with local Ollama `qwen3:4b-instruct` (switch off by
  default or keep as stop-gap?); a load-share term for the rating.

## P5. Long sessions and quality

- [ ] **I4** (with I5, I6) (H, M) takeover aborts an expensive in-flight request; handoff-aware prompt budget for
  duck; periodic tool-use reminder, "already shown" set, cached directory reads.
- [ ] **N12** `prompt-cost-of-long-turns` (BUGS, H, M) cached share is 88% now; target is your call.
- [ ] **L4** (with L6, L7, M1) (H, S-M, need a model) rename across files; piped input at `ask_user`; comment task on other
  providers; re-run the binding demo for the README.
- [ ] **Y11** rest (H, M) `/tools probe` was not run live; audio needs a gateway capability flag per route (`doc/10_GATEWAY-PROPOSALS.md` 4.2). **Y1** audio probe
  (`qjsm tools/modality-probe.js --probe --kind audio`, uses quota).

## P6. Responsiveness and bugs in `BUGS`

- [ ] **H12** TUI performance (H, S each; numbers and method in `doc/21_TUI-PERF.md`, 2026-12-27; the user picks
  which of the rest to fix):
  - [ ] **H12.1** lws share with the pane open (`lwsjs_log_user_line`, `cclosure_call`)
  - [ ] **H12.4** resize: cap panel text before rendering; why two redraws per resize
  - [ ] **H12.5** pane: redraw per scrolled line (1 MB for a 10 kB reply)
- [ ] **N1** rest (with X8): `loadavailability-stalls-the-loop`, `ui-stalls-in-pane-and-model-lists`, `stream-dropped-in-long-reasoning`
  (H, M each): 24 h on 2026-12-23: 145 stalls, 143 with no timed section and CPU-bound; next is `perf record -g -p PID`
  on a session that has been used for hours (a fresh one has no stalls, 2026-12-23); fetch `/api/models` with an ETag (gateway wish, 160 ms parse).
- [ ] **N13** `piped-prompt-syscallerror` (H, S): not reproduced on 2026-12-23; stays in `BUGS` until it shows again.

## P7. Agents and providers

- [ ] **J1** (with J2, H3 rest) (H, L) the `Agent` class around per-agent state (`doc/00_J1-STATE.md`), several conversations in one
  process, `phalanx-ctl -a NAME`; `main()` locals first.
- [ ] **J4** tandem Claude role (H, L) Claude Code as a provider and as a tandem/triad role through headless `claude -p` stream-json (way A in `doc/19_TANDEM-TRIAD.md`); locate sessions with `claude agents --json`. Widened 2026-12-25 to full Claude Code sessions: plan and phases in `doc/20_CLAUDE-SESSIONS.md`, nothing built. Never read the subscription's OAuth token out of `~/.claude/`.
- [ ] **J5** rest (with J6 rest, Y5) (H, S) N waiting `qjsm` processes after N restarts; does a small model
  load the right skill; re-judge the `docs` delegate record for qwen3 (20 ok / 5 fail).
- [ ] **C7** (with C8) (H, M) client metadata follow-ups; agent live checks (see P3).

## P8. UI polish

- [ ] **T1** (with T2, T3, T4, T6) theme: panel styles in a real terminal, hex entry in the picker, named themes and light backgrounds,
  drag on a slider; T2 prompt flicker and mouse drag in a real terminal.
 scroll while dragging past an edge, "select all" in the context menu, click on a header to focus its
  filter; **P2/P3/P4** keyboard drift test, `/sessions prune 7` first use.
- [ ] **H1** (with H2 rest, H4-H8, W2, W3) net pane scrolling, pinned exploration panels, kitty keyboard, verbose
  colouring, `/context` subcommands, move helpers to qjs-modules `terminal` (Q), async-ask queue.
- [ ] **Y37** **UX rework** (`doc/02_UX-REWORK.md`): per-key breakdown and
  next likely model in the Status pane, token ledger, waste detection, quota calendar; the user answers section 5 first.
- [ ] **A3** rest keep or move `harness.mp4` (2.5 MB); decide on `qwen2.5-coder.json`.

## P9. Structure and tooling

- [ ] **J12** `repl.js` migration is done (`repl.js` 113 lines). Open: split `lib/session/state.js`, `lib/agent/state.js`,
  `lib/gateway/state.js` by owner; the import cycles with `lib/tui/session-ui.js`.
- [ ] **J13** split the 3 biggest files (plan of 2026-12-28; file editing, reading and output cutting are out). Targets: tool-requests.js ~250 lines
  (now 1159), tui.js ~450 (1360), chat-repl.js ~650 (1908). One commit per step, its tests green before the next.
  - `lib/agent/tool-requests.js` (move-function, `--dry` first, then `--move`, reviewed picks into
    `tools/dest-map.json`; the destinations extract-js proposes for it are mostly wrong, give them by hand):
    - [ ] **J13.5** (cutting moved to `command-output.js`) still to do: cut the run_command and grep branches out of
      runTool (191 lines) with `extract-js --list-branches` / `--split-branch`, or by hand
  - `lib/tui/tui.js` (class methods: the tools do not move them). Each block becomes a class that owns its
    #fields and gets the Tui as host (`live()`, `write()`); Tui keeps one-line delegates and getters, so callers
    and tests stay. No prototype mixins: they cannot reach `#` fields.
    - [ ] **J13.7** `tui-pane.js`: paneWidthFor .. #paintOverlay (lines 232-481, ~250)
    - [ ] **J13.8** `transcript.js`: history arrays, write (155 lines), panels, shown lines, scrollBy, #drawHistory
      (~420; if over 500, panels go to `panels.js`)
    - [ ] **J13.9** `tui-status.js`: rule, progress, activity, status line, input area (896-1256, ~200)
  - `lib/tui/chat-repl.js` (same pattern; overrides of REPL methods stay as delegates). Easiest first:
    - [ ] **J13.13** openPager, openSessionBrowser, openThemeEditor into `pager-host.js`
    - [ ] **J13.14** linePrompt, confirm, ask, askSecret, choose, #drawDialog into `prompt-dialogs.js`
    - [ ] **J13.15** completion, ghost, #comp* into `completion.js`
    - [ ] **J13.16** one `#modal` slot for pager/dialog/form/shells: render, paintLine, readlinePrintPrompt repeat the chain
    - [ ] **J13.17** handleCmd (130), #run into `submit-line.js`; sigintHandler .. requestExit into `interrupt.js`
    - [ ] **J13.18** last: handleKey (110), handleMouse (82), pasteChar into `key-input.js`
  - Per step: ChangeLog, the source map in `doc/17_ARCHITECTURE.md`, build/install. B and C: also try the changed
    keys and mouse in a real terminal.
- [ ] **J14** migration tooling (`tools/extract-js.js`, `move-function.js`): `main()` split by size only, guessed state areas,
  `--wrap-arrows` untested on a real entry point; coderank v2 measurement; the planner TUI check on `repl.js`, groups.
- [ ] **Y3** port to Bun (`doc/port-to-bun.md`, no code, H, L): 8 steps; decided: own input loop over `LineEditor`, SOCKS stays,
  `phalanxd` stays on qjsm, generic `LLMClient` base. Open: Bun first-class or convenience.
- [ ] **Y6** extracted from qjs-lws: create the GitHub repo and push; the full qjs-lws/libwebsockets compile from the clone
  (`BUILD_QJS_LWS`), a cross build, a machine without quickjs untested; a self-contained `CLAUDE.md` is the user's decision.
- [ ] **S1** rest (with S2): read `~/.cache/phalanx/shish-gaps.jsonl` after a few days; S2 shell AST: a live `shell_execute_harness`
  turn under `--shell-ui`; the visitor only blocks `rm -r /` and `/*`.
  Skipped in the batch of 2026-12-24: the guard is `src/harness/harness_run.c` in the shish repository, and what
  else it blocks is your decision (`~`, `$HOME`, the project root, `/usr`, `/etc`?).
- [ ] **K1** (with K2-K4) (H) bridge work, only when chat-bridge resumes.
- [ ] **M3** (continuous) keep `README.md`, `/help` and `doc/17_ARCHITECTURE.md` true; a new slash command touches the six places of
  section 16; update this file when a task closes.
