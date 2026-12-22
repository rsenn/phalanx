# phalanx TODO (rewritten 2026-12-22)

Open work only, in priority order. Done tasks are removed (git history, `ChangeLog`, `README.md`, `doc/ARCHITECTURE.md`
have them). IDs stay where `doc/PLAN.md`, `BUGS` or the `ChangeLog` use them. Size: S under an hour, M a session, L
several sessions. Owner: U the user, H this harness, G the freellmapi gateway, Q the qjs-modules session. Defects are in
`BUGS`; facts behind the health work in `doc/HEALTH-EXPERIMENTS.md`, gateway wishes in `doc/GATEWAY-PROPOSALS.md`
(policy A2: nobody patches freellmapi, the harness mitigates).

Checks before a commit: `for t in tests/test-*.js; do qjsm $t >/dev/null 2>&1 || echo FAIL $t; done`,
`qjsm tests/test-check-scopes.js`, `bash smoke.sh`. Known failures that are not regressions: `test-shells-pane.js` (needs
a terminal: `script -qec "qjsm tests/test-shells-pane.js" /dev/null`), `test-triage-handoff-repro.js` (truncated WIP,
untracked). `tests/test-theme-sample.js` skips itself without a tty. Install: `cmake -S . -B build/$(gcc -dumpmachine) &&
sudo -n cmake --install build/$(gcc -dumpmachine) && sudo -n sv restart phalanxd`, then `/restart` the sessions.
Scripts that talk to the gateway use `FREELLMAPI_URL` and `FREELLMAPI_KEY`, never `OPENAI_API_URL`.

## P1. Defects with a code-only fix (do first)

1. **Y11-2 agnes 400 on content arrays** (H, S): `agnes-2.5-flash` answers 400 (MessageContent) when the history holds a
   content-array message after an image turn. Send `content` as a string for old turns on that route (`lib/clients/`).
   Test with a fake history; no live model needed.
2. **model-switch-does-not-pin-under-failover** (BUGS, H, S-M): `/model NAME` through `phalanx-ctl` is undone by the next
   failover and the session keeps the fallback. A switch the user asked for pins until it is switched again; failover returns
   to it when it recovers (`lib/failover/`). Also lets sweeps run without `--no-failover`.
3. **Y11-4 `considerTakeover` under `--no-failover`** (H, S): it still suggests a better model (only a note); silence it.
4. **provider-error-rate-not-routed-around / slow-models-stay-in-the-route** (BUGS): the breaker landed (X6,
   `lib/failover/breaker.js`); re-measure on `usage.jsonl` since 2026-12-17, close both entries or tune the windows
   (20 requests / 20% / 30 s are a first guess).
5. **Learned-cooldown events are gone** (H, S): `68c5555` (another session) removed both emits from `availability.js`
   after the zero-length gate of `8d36a57`. `cooldownSecs` / `positiveCooldownModels` stay (tested). Decide: leave it, or
   emit one `failover` line when a learned average above 0 s is first learned (not per model per pass).

## P2. Close the loop on what landed (verify, then delete the bullet)

- **Y-overnight** (H, S): the four PASS task files (`task-28`, `task-29`, `task-30`, `task-wave1-p5`) have no `.done`:
  `qjsm tools/rerun-failed-tasks.js --root . --since 2026-12-20T23:00 --skip task-1-s1-sigpipe.txt --mark-done`.
- **Y-turn-guards** (H, S): in the next overnight run check eager read withdrawal, overlap refusal, the no-write warning and
  the 200000-token cap for task-file turns (`BUGS` `read-only-spiral-never-edits`, X10: repeat the triage with
  `--since 2026-12-17`, the failure rate is the measure).
- **Y-supervisor / Z-triad** (H, M): both landed and default off; one live run each (`--supervisor MODEL`, `/triad watch`),
  record what they cost per turn.
- **Landed 2026-12-22, one look in a real session each** (U/H, S): I3 compaction (gateway summarizer, pinned skills), I7
  Context block in the Status pane, Y2 resize re-wrap, T2 SGR cache, T5 palette entries, G1 quota/standby/provider events,
  F10 saved `/model` lists, G6 local-model panels, F12 gateway details, S2 sliced `/brief from`, `/model skip` hints.
- **Y14 web image upload** (U, S): after `/restart`, `/queue list` mid-turn shows the Monitor panel; `/model OTHER` mid-turn
  answers from the image. Postponed: audio upload, a page-wide drop zone.

## P3. Live checks that need a real session or a model

- **R1** (U/H, S) hard cancel, Ctrl-C x3, `/stop` mid-request, `for_each` stopping at the first miss, `build` in a usage row.
- **R2** (H, S) triage items of 2026-12-09 measured live: near-miss names, read-only streak hint, bare `continue`, capacity wait.
- **R3** (U/H, S) `/split net` while a reply streams (flicker; panel frame vs wrapped text in `/view` panels).
- **R5** (U, S) project exploration judged on more projects: read `CMakeLists.txt`/`README.md` first, never cut root files.
- **R6 / R7** (H, S) `/events lag` stalls of 2.27 s every 6.5 s and `writeQuota` rows of 300-980 ms (`perf record -g -p PID`);
  `/split status` spawns `ss` every 3 s (byte counters on LWSSocket, qjs-lws side).
- **Y10 background shells** (U/H, S): check after `/restart` (background `sleep 5` while idle, Down panel, `/exit` prompt).
  Open: output tee lost after "Move to background and exit" in harness mode; foreground jobs keep no log; no web jobs
  view; `/restart` kills the shells (carry them over the re-exec).
- **Y13 model sweep batch 1** (U/H, M, INCOMPLETE; `doc/MODEL-SWEEP-2026-12-18.md`): only qwen3.8-27b measured. Start with
  `--no-failover` (or after P1.2): gemini-flash, agnes-2.5-flash, nemotron-3-ultra-550b-a55b, qwen3.8-flash,
  gemini-3.1-flash-lite, then both Gemini models; T1 and T2 per model, answer prompts with `phalanx-ctl reply ID "Yes, this
  edit"`, read each row's `models`, not `requested`; update the report. No limit/rating/breaker changes.
  Check whether other boot modules destructure `runtime` at load time (the `prefillHook` class of bug).
- **C6** (U/H, M) one sitting in a real terminal: pager filter and multi-select, colours, long reasoning panel, Ctrl-O.
- **C1 rest, C2, C3, C5, C4, D5, C8, C9, L1/L2** (H, S-M each): live checks of the give-up panel, likely-routes list,
  `/model key:ID`, tier sweep, Tor/proxy policy, agents (`spawn_agent`, `restart_harness`), `--provider bridge`,
  `lib/agent/edit-check.js` (tune `MAX_INSERT_LINES`, 40 is a guess). Every failure becomes a `BUGS` entry.
- **W-checks** (H, S): W1 live activity stream, W4 spinner and quips, W5 installable console and token login (cookie across
  browser restarts, new release replaces the cached shell); the W-net panes; S3 fluent progress bar.
  Web gaps vs the TUI: sidebar MODEL ROUTING is a mock, Raw view has no backlog, pickers/pager/theme editor are TUI only.

## P4. Measured failover and rating work

- **B1** (H, S) full-day re-run with `usage-baseline.js --since`; fill the "after" column.
- **F8** (H, M) after a few weeks of `turns.jsonl` (`doc/TURN-DATA.md`): fit rating weights, quality term in `score()`.
- **B3 rest / B4 / B5** (H, S-M) headroom for platforms without a month budget (needs a load-share term, decide after B1);
  the req/day meter feeds rating and exit; which tokens `budget.totalUsed` counts (584M vs 876M), then the quota bar text.
- **G2 rest** (H, S) feed the trend to B4; mark a stale (`quotaStale`) preloaded quota in the status bar.
- **E4 rest / E5** (H, S-M) `ipLimitedPlatforms`/`clearCooldowns` from real address changes; `/proxy keyless fix` second model.
- **F4 / F6 rest / F1** (H, S-M) explored identity decision; TCP check to the model's upstream; probe Ollama and Gemini at tier 0.
- **B6** (H, S) 400/1500 tier 1 rerun for `nemotron-3.5-lightning` when usable.
- Speed-up of long turns (H, M): switch-and-return failover for a cooling pinned model, pacing below the key limit,
  low reasoning effort for read/edit turns, one-line stubs for old results, `/continue N`.
- Open decisions (U): the last-resort fallback still answers a turn with local Ollama `qwen3:4b-instruct` (switch off by
  default or keep as stop-gap?); a load-share term for the rating.

## P5. Long sessions and quality

- **I1 rest** (H, S) attachments: absolute paths under an extra root, `/noattach` or a leading `!`.
- **I4 / I5 / I6** (H, M) takeover aborts an expensive in-flight request and holds sub-agents; handoff-aware prompt budget for
  duck; periodic tool-use reminder, "already shown" set, cached directory reads.
- **improve-48 `OpenAIError.partial`** (H, S) a partial answer cut by a gateway error frame must not re-ask silently.
- **prompt-cost-of-long-turns** (BUGS, H, M) 41M prompt tokens/24 h at 71% cached.
- **P5 loop control** (H, S) fuzzy rules for `grep`/`list_directory` loops; an optional `done` tool.
- **L4 / L6 / L7 / M1** (H, S-M, need a model) rename across files; piped input at `ask_user`; comment task on other
  providers; re-run the binding demo for the README.
- **Y11 rest** (H, M) no test drives a whole emulated tool round and `/tools probe` was not run; `/model` filter by modality
  and `/attach PATH`; audio needs a gateway capability flag per route (`doc/GATEWAY-PROPOSALS.md` 4.2). **Y1** audio probe
  (`qjsm tools/modality-probe.js --probe --kind audio`, uses quota).

## P6. Responsiveness and bugs in `BUGS`

- **loadavailability-stalls-the-loop**, **ui-stalls-in-pane-and-model-lists** (X8, N1 rest), **stream-dropped-in-long-reasoning**
  (H, M each): read `lag.jsonl` / `/events lag`; the remaining sections are `drawStatus.lines`, `statusLines`,
  `getFilteredModels`, `likelyModels`; fetch `/api/models` with an ETag (gateway wish).
- **piped-prompt-syscallerror**, **subagent-bare-readme-without-files**, **smoke-start-too-slow-under-load**,
  **shell-ast-test-needs-new-shish** (H, S each): see `BUGS`.

## P7. Agents and providers

- **J1 / J2 / H3 rest** (H, L) the `Agent` class around per-agent state (`doc/J1-STATE.md`), several conversations in one
  process, `phalanx-ctl -a NAME`; `main()` locals first.
- **J4** (H, L) Claude Code as a provider through headless `claude -p` stream-json; pure-model client vs front-end over
  Claude's loop, undecided. Never read the subscription's OAuth token out of `~/.claude/`.
- **J5 rest / J6 rest / Y5** (H, S) Gemini has no delegation; N waiting `qjsm` processes after N restarts; does a small model
  load the right skill; re-judge the `docs` delegate record for qwen3 (20 ok / 5 fail).
- **C7 / C8** (H, M) client metadata follow-ups; agent live checks (see P3).

## P8. UI polish

- **T1, T3, T4, T6** theme: panel styles in a real terminal, hex entry in the picker, named themes and light backgrounds,
  drag on a slider; T2 prompt flicker and mouse drag in a real terminal.
- **P1 pager rest** scroll while dragging past an edge, "select all" in the context menu, click on a header to focus its
  filter; **P2/P3/P4** keyboard drift test, session browser mouse/delete/rename, `/sessions prune 7` first use.
- **H1, H2 rest, H4/H5, H6, H7, H8, W2, W3** net pane scrolling, pinned exploration panels, kitty keyboard, verbose
  colouring, `/context` subcommands, move helpers to qjs-modules `terminal` (Q), web Diff colour, async-ask queue.
- **Y4** remote prompts in their own pane (ask before building); **UX rework** (`doc/UX-REWORK.md`): per-key breakdown and
  next likely model in the Status pane, token ledger, waste detection, quota calendar; the user answers section 5 first.
- **A3 rest** keep or move `harness.mp4` (2.5 MB); decide on `qwen2.5-coder.json`.

## P9. Structure and tooling

- **repl.js migration** is done (`repl.js` 113 lines). Open: split `lib/session/state.js`, `lib/agent/state.js`,
  `lib/gateway/state.js` by owner; the import cycles with `lib/tui/session-ui.js`. `doc/COMMANDS-PLAN.md` and
  `doc/MIGRATION-ROADMAP.md` are history; delete or archive them.
- Migration tooling (`tools/extract-js.js`, `move-function.js`): `main()` split by size only, guessed state areas,
  `--wrap-arrows` untested on a real entry point; coderank v2 measurement; the planner TUI check on `repl.js`, groups.
- **Y3 port to Bun** (`doc/port-to-bun.md`, no code, H, L): 8 steps; decided: own input loop over `LineEditor`, SOCKS stays,
  `phalanxd` stays on qjsm, generic `LLMClient` base. Open: Bun first-class or convenience.
- **Y6 extracted from qjs-lws**: create the GitHub repo and push; the full qjs-lws/libwebsockets compile from the clone
  (`BUILD_QJS_LWS`), a cross build, a machine without quickjs untested; a self-contained `CLAUDE.md` is the user's decision.
- **S1 rest** read `~/.cache/phalanx/shish-gaps.jsonl` after a few days; **S2 shell AST** a live `shell_execute_harness`
  turn under `--shell-ui`; the visitor only blocks `rm -r /` and `/*`.
- **K1-K4** (H) bridge work, only when chat-bridge resumes.
- **M3** (continuous) keep `README.md`, `/help` and `doc/ARCHITECTURE.md` true; a new slash command touches the six places of
  section 16; update this file when a task closes.
