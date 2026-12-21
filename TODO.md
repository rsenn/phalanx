# phalanx TODO (reorganized 2026-12-10)

Every open task has a designator `<letter><number>`; done tasks are removed (git history, `ChangeLog`, `README.md` and
`doc/ARCHITECTURE.md` have them). Old IDs stay where `doc/PLAN.md`, `BUGS` or the `ChangeLog` use them; the letters
without a plan entry are new (R, P, T, W, X, S, Y). Size: S under an hour, M a session, L several sessions. Owner: U the
user, H this harness, G the freellmapi gateway, Q the qjs-modules session. Defects are in `BUGS`; the facts behind the
health work in `doc/HEALTH-EXPERIMENTS.md`, the gateway wishes in `doc/GATEWAY-PROPOSALS.md`.

| Letter | Area |
|---|---|
| R | real-session checks of what is built (install first) |
| P | pager, session browser, keyboard help, loop control |
| T | theme editor |
| W | web console and async asks |
| X | triage of the session cache, token cost |
| S | shish integration |
| Y | other open work |
| B C D E F G | failover, live verification, proxy, rating, events and persistence (plan IDs) |
| H I J K L M N | terminal UI, files and compaction, agents, bridge, model quality, docs, responsiveness (plan IDs) |

Checks before a commit: `for t in tests/test-*.js; do qjsm $t >/dev/null 2>&1 || echo FAIL $t; done` and
`node --expose-internals check-names.cjs repl.js $(find lib -name '*.js')` (undeclared and doubly declared names).
`node --expose-internals check-scopes.cjs repl.js ctl.js $(find lib tools -name '*.js')` (a name used outside the scope that declares it;
`tests/test-check-scopes.js` runs it).
`tests/test-theme-sample.js` skips itself when stdout is not a tty (the loop counts that as a pass): run it as
`script -qec "qjsm tests/test-theme-sample.js" /dev/null`. Install: `cmake -S . -B build && cmake --install build` (alone,
`--install` copies a STALE tree: the installed files are rewritten at configure time), then `/restart`. Experiment rule:
scripts that talk to the gateway use `FREELLMAPI_URL` and `FREELLMAPI_KEY`, never `OPENAI_API_URL` (another service here).

## Uncommitted and open right now

- **Y14 Web image upload, follow-ups** (2026-12-18; the feature is done, `doc/MODALITIES.md` "Images from the web page"):
  audio upload and a drop zone over the whole page are postponed. After a `/restart` check by hand: `/queue list` while a
  turn runs shows a panel in the web Monitor; `/model OTHER` mid-turn answers from the image.
- **Y13 Model sweep batch 1, 2026-12-18** (INCOMPLETE; report `doc/MODEL-SWEEP-2026-12-18.md`): only qwen3.8-27b was
  measured (T1 correct, T2 passes); both Gemini models failed upstream and failover hid it. Open, in order: (1) start the
  session again with `--no-failover`; (2) run gemini-flash, agnes-2.5-flash, nemotron-3-ultra-550b-a55b, qwen3.8-flash,
  gemini-3.1-flash-lite, then the two Gemini models when their routes are back, T1 and T2 per model, answering the
  harness prompt with `phalanx-ctl reply ID "Yes, this edit"` (never "whole session" unasked); (3) read each row's
  `models`, not `requested`; (4) update the report: useful, demote, dark horses. No limits/rating/breaker changes, no
  freellmapi edits. Defects found are in `BUGS` (prefillhook-repl-undefined, false-nudge-after-answer-only-reply,
  model-switch-does-not-pin-under-failover). `lib/boot/approvals.js` and other boot modules that destructure `runtime`
  at load time may hold the same bug as `prefillHook`: check them.
- **Y11 Tool modes + multimodal test, 2026-12-17** (image part DONE, audio parked 2026-12-18; design `doc/TOOL-MODES.md`,
  `doc/MODALITIES.md`): built and pushed: `/tools auto|on|off|emulated|probe`, `phalanx-ctl send --attach|--image|--audio`,
  `--no-failover` at every switch point, the route-aware modality probe, the stale-`control` boot fix. Image verified on
  agnes-2.5-flash, qwen3.8-27b, llama-4-scout, gemini-3.5-flash. Open, in order:
  (1) audio: the route decides (`nvidia/...:free` hears it, `nvidia/...` drops it); needs a gateway capability flag per route
  (`doc/GATEWAY-PROPOSALS.md` 4.2) or a retry on another route; (2) `agnes-2.5-flash` answers 400 (MessageContent) when the
  history holds a content-array message after an image turn: send `content` as a string for old turns on that route;
  (3) tool modes: only the refusal path (native -> text) was run live; no test drives a whole emulated tool round, and
  `/tools probe` was not run; (4) `considerTakeover` still suggests a better model under `--no-failover` (only a note);
  (5) `/model` filter by modality and an `/attach PATH` command (doc/MODALITIES.md "Open").
- **Y10 Background shells, 2026-12-17** (built, tests green; design in `doc/ARCHITECTURE.md` "Background shells"): registry,
  exit events with idle wake-up, `wait_background`, `/bg`, the Down panel, the exit prompt. Open, in order: (1) check in a
  real session after `/restart` (a background `sleep 5` while idle starts a turn; Down panel; `/exit` prompt); (2) a job moved
  to the background by "Move to background and exit" in harness mode (`shish --ast-harness`) loses its output tee: the log
  stops at the exit; (3) foreground jobs keep no log file, the panel shows their live tail only; (4) the web console has no
  jobs view (`/bg` works there as a command); (5) `/restart` kills the shells: carry them over the re-exec.

- **Limits table and small items, 2026-12-17** (DONE, committed; plan and rules in `doc/LIMITS.md`, how to add a limit in
  `doc/ARCHITECTURE.md`): every loop limit and detector is one entry of `lib/agent/limits.js` (`/limits`, `settings.json`
  `limits`, `session.json`); `phalanx-ctl kill|list` state, `run_command background`, grep guard, retry measurement, plugin
  skills, quota trend, compaction on the model's own count, tests follow the migration. What is left of each is in its own item
  (G2 status bar, I1 absolute paths and `/noattach`, I3 summarizer, L3 `thinkingLevel`, X3 handoff repro).

- Migration tooling: planner `extract-js.js --migrate-plan` + executor `move-function.js --step=` + `tools/lib/migrate.js` done
  (2026-12-17). Open: the planner splits `main()` by size only (names `bootPhaseN`; pass `--phase-names`); state areas are
  guessed from names (`--areas=MAP.json`); `--wrap-arrows` is untested on a real entry point.

In progress (a detour from the one above it; postponed parts are named):

- **Speed-up requests of the shish session, 2026-12-17** (detour from the session-context task below): DONE a5c3231: 400/1500 bounded
  reads, `outline` tool, job nudge for `@x.tmp` tasks without `.done`, wider announcement nudge. OPEN, in order: (1) switch-and-return
  failover for a pinned model that cools down (only models that returned tool calls lately; return when it is back) and pacing below
  the key limit (`lib/failover/`, `repl.js` chatRound limit branch ~1790); (3) low reasoning effort for read/edit turns; (4) one-line
  stubs for old edit/read results; `/continue N` auto-continue; (6) per-task known-failures list, near-duplicate call steering.
- **repl.js migration, 2026-12-17** (DONE): commands, registry, turn, boot phases and state moved to `lib/`; `repl.js` is 128 lines and
  the `expose()` table is gone. Open: split `lib/session/state.js`, `lib/agent/state.js`, `lib/gateway/state.js` further by owner
  (they are cohesive by area only), and the import cycles between them and `lib/tui/session-ui.js` (smoke imports each file alone).

- **repl.js -> lib/ migration, free steps and the combined system, 2026-12-16** (`doc/MIGRATION-ROADMAP.md` has the whole
  task, the findings, the vetted table and the acceptance status; it replaces `improve-41` and `improve-45`):
  (1) DONE, committed: local model analysis (`tools/lib/ollama*.js`, `--explain`/`--json`/`--apply-jsdoc`); `modelGlobRe`
      and `isModelGlob` moved (`4eed534`, `5b4d478`).
  (2) NEXT, IN PROGRESS: apply the 15 vetted free steps, `migration-free.sh` (spec `migration-free-spec.json`, repo
      root, untracked). Trialled in a worktree: 15/15, smoke green each step, repl.js 9012 -> 8786 lines. Left to do:
      commit or stash the user's tree first, update `tools/dest-map.json` (compactTable, formatElapsed ->
      `lib/session/usage-stats.js`), ChangeLog, reinstall. Postponed: totalChars, thinkNote, sessionsCommand,
      sessionName, taskDir/subAgentDir (reasons in the doc).
  (3) postponed, in order: wiring-cost signal + decision source in `--explain`/`--json`; pin challenge rules; cache matrix
      (`PROMPT_VERSION`, `cache: hit|miss|stale`); backends Ollama -> chat-bridge -> static; LLM arbitration; script dry
      run and a clean-tree check that ignores untracked files; the TUI check on `repl.js` itself.
- **repl.js -> lib/ migration tooling, 2026-12-15** (`tools/extract-js.js`, `tools/move-function.js`, `doc/MIGRATION-PLANNER.md`):
  (1) DONE, uncommitted: `--lift-helper`, setter for shared `let` (`setX()`), refusal of `++`/`+=` writers
      (`tools/move-function.js`, `tests/test-move-function.js`); commit and push when the user says so.
  (2) RUNNING: coderank v2 index is built (870 exports); the measurement runs (`scratchpad/v2-combine.txt`, `v2-legacy.txt`);
      v1 copy in `scratchpad/coderank-index-v1.json`. Compare
      `bun tools/extract-js.js repl.js --semantic --semantic-mode=combine --check-map` against 14/30 (lexical only) and
      10/30 (v1 semantic); tune `--semantic-weight`; keep what scores higher. Not started: the measurement.
  (3) IN PROGRESS: migration planner in `extract-js.js --tui` (design in `doc/MIGRATION-PLANNER.md`). Done: a., b., c. (core, `--plan-spec`,
      `--model-out`, `tests/test-planner-e2e.js`; TUI panes `needs` and `plan`, `tests/test-extract-tui.js`). Open: d. docs/README, the
      TUI check on `repl.js` itself, groups (mutual recursion) in the TUI. Order of work:
      a. mover can do every choice the planner offers: top-level dep lifted to an argument, state moved to its own
         destination (a `let`/`const` as the migratee, `--dep-dest`), tests in `tests/test-move-function.js`;
      b. planner core (pure): decisions per dependency, gating, ordering, `--plan-spec=FILE` JSON in/out, script emitter
         shared with `buildMigrationPlan`; end-to-end fixture test (arg-lift + state elsewhere + helper);
      c. TUI: "needs" pane, plan pane, keys; d. docs, ChangeLog, README. Postponed: mutual-recursion group steps in the
         TUI (the core and the mover take several functions per call), the free-items run on `repl.js`
         (plan in the scratchpad: `free.sh`; pins in `tools/dest-map.json`).
- **Triage follow-ups, 2026-12-15** (from the 24 h triage run; task order):
  (1) DONE: read tools (READ_ONLY) withdrawn after a 2nd hinted read-only streak, after the 1st for few-turns or
  bounded tasks: `createReadStreak` `withdrawn()` / `hold` / `eager` in `lib/agent/loop-control.js`, `offered` tools in
  `repl.js`; still to do: tests in `tests/test-loop-control.js`, ChangeLog, reinstall.
  (S) shish session tasked (message sent 2026-12-15 20:05) with every recorded gap and bug: `grep --exclude-dir/--exclude`
  first, `-a`, `pgrep -a`, `tar -f`, `ls --time-style`, `env --default-signal`, the SIGPIPE noise (326 of 344 records,
  `pipe-1` in its FIX.md), 5 parse errors (`<(...)`, multi-line `for`, leading `#` lines). Waiting for its report; then
  S1 DONE 2026-12-21 (wrap with `env --default-signal=PIPE`, `lib/run-command.js`, commit 3ba28c6) and drop the `grep --exclude-dir` fallback if any.
  Postponed (not asked): X5-X9 in "Triage 2026-12-15" at the end of this file; the matching defects are in `BUGS`.
- **UX rework: quota first, one way to ask** (started 2026-12-13, collecting only, `doc/UX-REWORK.md`; nothing built):
  (1) spinner during `ask_user`: fixed 2026-12-13, install and check,
  (2) merge the overlapping `/gateway`, `/model`, `/usage` views by use-case, (3) quota, rate limit and token use always
  visible with a projection of the running work. Next: the user answers the open questions in section 5.
  Built 2026-12-13: honest probe cell (? unverified, probed Nh ago), (N% window) in `/model health`, one quota segment in
  the status bar. Also built: probe timeouts 150 s, `spentUntil` (no offering/picking of spent models), mark in the quota pane, `/gateway models`
  and the web. Still open: the mark in exploration reports, per-key breakdown and the next likely model in the Status pane,
  Google AI Studio keys check, an automatic standby discovery check, token ledger, waste detection, quota calendar; the
  gateway's own 60 s upstream timeout (not the harness's) needs a gateway setting.
  Built 2026-12-13, to check live: direct-before-exit (section 10), dead-key announce and loopback-proxy fix, events in both UIs.
  Still open: per-key breakdown and next likely model in the Status pane, token ledger, waste detection, quota calendar.
  Idea 2026-12-13 (`doc/UX-REWORK.md` section 12): request budget guard for tight limits (20 req/day), attach-first, multi-strike
  tool calls; waiting for the user's answers on the reserve and the stop behaviour.
- **2026-12-16, improve-48**: `OpenAIError.partial` (an error frame after text went out) is set by
  `lib/clients/openai-client.js` but not special-cased anywhere yet: a partial answer that is interrupted
  by a gateway error frame must not re-ask silently; decide how the turn reports and continues it.
- **Web gaps vs the TUI** (listed 2026-12-10; built: Quota tab, live panels, backlog from `transcript.jsonl`, system messages,
  full prompts, web-only Verbose; `/restart` + `sv restart phalanxd`, then check; remove when seen). Still open: the sidebar
  MODEL ROUTING table is the hard-coded `ROUTES` mock; the Raw view has no backlog; pickers (`/model next`, `/model health`, `/sessions`), `/view` pager and theme editor are TUI only;
  the Alt-key split-pane choice is not synced.
- **I7 Context breakdown in the Status pane** (idea 2026-12-10, `doc/PLAN.md` I7, not started): a "Context" block like Claude
  Code's /context: `13% used  67.4K / 500K`, stacked bar, rows per part (system prompt, tools, skills, brief, files,
  messages, reasoning, free space, compaction buffer) with tokens and share; same data as `lib/tui/context-view.js`.

- **W-net panes of the TUI and the web** (built 2026-12-10; `/restart` every session, then check; remove when seen): net pane
  request lines with host:port, the web net pane drawn from the TUI's cards (`netCards`: kind, route, colours); spinner and quips
  during /brief and other local-model calls; pane divider repainted on every rule draw; status pane with a `local work` section
  and theme colours (TIMES, SIZES, TOKENS, NUMBERS, FILE, ACCENT; the web gets the same RGB); `/split context` (Alt-5); web
  Overview merged into Status. Postponed: connections not owned by lws (plain `fetch`/curl) are in neither net pane; the
  `/handoff`, `/compact`, `/each` calls may bypass `watchNet` (PLAN G6).
- **S3 fluent progress bar for local-model work** (built 2026-12-10 for /brief and /brief explore; check in a real session, then remove): one bar in the transcript
  (a live panel, above the log lines) that fills 0-100% per step, e.g. per file condensed, with the estimate "~12s left";
  `progressBar` of `terminal/widgets`. The estimate is the step's chars over a learned chars/s (`lib/tui/fluent-progress.js`,
  asymptotic so the bar never stops), steps reported by `onStep` of `briefFrom`, `buildBrief`, `exploreProject` (a round).
  Postponed: compaction (`/compact`, `/handoff`) uses the same `Estimator`, wire it after the brief; web console bar.
- **S2 `/brief from FILE`** (IN PROGRESS, asked 2026-12-10): FILE names other files; the harness extracts the paths (no model),
  keeps existing doc files (md/txt/rst, named docs; never source code), follows references inside them to depth 2, and the local
  model condenses each; nothing else of the project is read. Files: `lib/project/brief-from.js`, `/brief` in `repl.js`,
  `tests/test-brief-from.js`, README, ARCHITECTURE. Postponed: `phalanx-ctl` cannot switch a running session's provider
  (the gateway/ollama question from the same prompt); big files are cut to 40000 chars, not sliced.
- **J1 / H3 step 3** (IN PROGRESS, asked 2026-12-09; J3, J5, J6, J7 built). Steps: (1) `doc/J1-STATE.md` sorts every local of
  `main()` and every module-level global into per-agent or shared (DONE; decision: pass an explicit `ctx`, not a current-agent
  pointer, confirm it), (2) H3 pure parts out of `main()` into `lib/` with tests (started: `aboutRows`), (3) the `Agent` class
  around the per-agent state (17 fields, `main()` uses `agent.NAME`, tests + smoke ok; install and check in a real session;
  rest: `client` needs a nested redeclaration renamed first, then `opts`, module-level hooks, then `ctx` through
  `runToolLoop`/`chatRound`), (4) a second agent + the TUI list, (5) J2 `-a NAME`. Postponed: steps 4-5 until 2 and 3 are
  checked in a real session. `main()` is ~3400 lines with ~80 locals.
- **Y1 Modalities** (IN PROGRESS, asked 2026-12-10, `doc/MODALITIES.md`): paste images/audio into the TUI (Ctrl-V clipboard, path
  paste, `attachments` on the user message, parts in the three clients; decisions in the doc). `qjsm tools/modality-probe.js`
  caches the dashboard's vision/speech lists; `--probe --kind audio` still to run (uses quota; chat-model audio input is not
  declared anywhere; the probe runs in the background, log in the scratchpad). Postponed: `/model` filter by modality, `/attach`.
- **Y2 TUI resize artifacts** (IN PROGRESS, no code yet): the split pane is done (`lib/tui/rewrap.js`, `#soft`, checked in
  tmux). Left: `Tui#resize` clears the screen (`CSI 2J`, home) and redraws from history, re-wrapped at the new width
  (`#soft`/`#carry` rows, joined and wrapped again), remembers the pane function (a pane hidden under 80 columns returns when
  wide), panels keep their owner ids; verify with tmux `resize-window` and `/split net`. Hard-wrapped rows (boxes, panels) are
  clipped, not re-wrapped, by design.
- **P1 Multi-select in the pager lists** (IN PROGRESS, spec in `doc/ARCHITECTURE.md` openPager "Selecting many rows", built in
  `lib/tui/pager.js`). Open: scroll while dragging past an edge, a "select all" entry in the context menu (it does not open in
  a pager), a click on a header to focus its filter; the usage recording gaps (platform on failed rows, test-traffic flag,
  exploration history); theme editor: a click on a slider moving the focus to the picker (asked, not decided).

## Next up (order of leverage; the detail of each ID is in its section)

1. Real sessions: R1, R2, R3, R4, then C6.
2. Verify: C1 rest, B1 (with `--since` in `usage-baseline.js`), L1+L2 (`lib/agent/edit-check.js`, tune `MAX_INSERT_LINES`, 40 is a guess).
3. Failover and routing: B2 rest, B3 rest, D5, B4, C2, C3, B5, F3, B6.
4. Long sessions and quality: I3, L3, P5, I6, I5, L4, I1, I4, L7, M1, L6.
5. Cost and triage: X3 (handoff repro).
6. Exploration and rating: F8, F9, F4, F10, F6 rest, C5, C4, E4 rest, E5, G1 rest, G2, G4, G6, F12, F11, F1.
7. Responsiveness: N1 rest, BUGS `loadavailability-stalls-the-loop`, BUGS `stream-dropped-in-long-reasoning`, H3 rest.
8. Agents: C7, C8, C9, J4, J1, J2, Y5 (delegation).
9. UI polish: T1-T6, H2 rest, H1, H6, H7, H8, H4/H5, P2-P4, A3 rest (keep or move `harness.mp4`, 2.5 MB; decide on `qwen2.5-coder.json`).
10. Lowest: K2, K3, K1, K4, M3 (continuous).

Open decisions (the user):
- The last-resort provider fallback still answers a user turn with the local Ollama model (`qwen3:4b-instruct`), although the local models are only meant for summaries (compaction, handoff). Switch it off by default (`--no-failover` is the switch) or keep it as a stop-gap?
- A load-share term for the rating (a platform that carried most of the recent requests is the one likeliest to be limited next): kilo has no budget or limit in the gateway's tables, so B3's headroom cannot lower its share. Decide after B1.
- Gateway policy (A2, decided 2026-12-04): nobody patches freellmapi, the harness mitigates; the gateway wishes D4, D6, D7, D8, E3 stay in `doc/GATEWAY-PROPOSALS.md`, not tracked here.

## R. Real-session checks (install, start a NEW session, `/restart` old ones)

- **R1** (U/H, S) new code since b9baa82 (hard cancel, force quit, caps, build id, soft reads, sticky-warning routing, web
  inspector push, async asks, `/stop`, `/brief explore`): one real usage row has `build`; Ctrl-C x3 in a real terminal; Ctrl-C
  with a queue; `/stop` mid-request; does `/stop` stay in the input line afterwards (asked); does an interrupt count as "1 failed"
  (the one seen was a real 502). Also the `for_each` batch now stops at the first miss (`itemMissed`): re-check on a real run.
- **R2** (H, S) triage items built 2026-12-09 and not yet measured live: near-miss names on not found, read-only streak hint,
  bare `continue` (status line, 12 rounds, `/compact` note at 90k), transcript read from its tail, capacity wait takes the stated time.
- **R3** (U/H, S) side pane (built 2026-12-09, not seen in a real terminal): open `/split net` while a reply streams; if it
  flickers, look at the rows written per scrolled line and at the 1 s poll. Open: the panel frame (right border at the pane
  width) against text wrapped at the transcript width in `/view`-style panels (screenshot 2026-12-09 22:36).
- **R4** (H, S) forced and custom-prompt delegation (`DELEGATE_REQUIRED`; `withDelegateNote` now adds the profile note after a
  custom `/system` text, built 2026-12-10): fixed - delegation is now optional; DELEGATE_REQUIRED removed; DELEGATE_NOTES appears
  once; read-only nudge no longer pushes spawn_agent. Verified: install, `/restart`, `/delegate add ...`, check prompt has one
  delegation block with "optional" framing, no mandatory text, loop-control nudge encourages direct action.
- **R5** (U, S) project exploration: judged on phalanx (accurate layout, but only 2 files read: build/test section guessed, `PROMPTS.md`
  mistaken for prompt templates, root listing cut at 12 entries hides `repl.js`/`ctl.js`). Ideas: read `CMakeLists.txt`/`README.md`
  first, never cut root files; judge on more projects. Postponed: exploration result for `spawn_agent` kind docs; a default switch from condense to explore.
- **R6** (H, S) after the install, confirm `/events lag` no longer names `limitsText` or `modelStatusTable` and no `getFilteredModels`
  rows come in bursts; stalls of ~2.27 s every 6.5 s in phase `waiting` (lag.jsonl 00:37:59-00:38:12) and `writeQuota` rows of
  300-980 ms are still unexplained: record `perf record -g -p PID` while it happens, read `/events lag` or `~/.cache/phalanx/lag.jsonl` first.
- **R7** (H, S) `/split status|net` spawns `ss` every 3 s while the pane is open (1 s with a request in flight): dropping it needs byte
  counters on LWSSocket (qjs-lws TODO.md; the `node:net` counters of 73ab8cb may cover it: check).

## P. Pager, sessions, keys, loop control

- **P2 Keyboard help and context menu**: not tried: a real streaming reply, a terminal that does not report right clicks.
  Postponed: a drift test between the keys table and the base REPL's own keys (copied by hand from qjs-modules `repl.js`) and the
  pager, session browser and theme editor key handlers; today only the keys `chat-repl.js` binds are checked.
- **P3 Session browser**: open: mouse and sharing the code with the pager's `select`; delete, rename from the list; a session that
  another process runs is refused (a takeover needs that process's consent); the screen test is tmux by hand only.
- **P4 Session management** (design in `doc/ARCHITECTURE.md` "Sessions"): the `--resume` temp file stays (it carries `allowPaid`
  and the `--no-*` switches); not tried in a real terminal with a model; `/sessions prune 7` never ran against the 147 `auto-*` directories (first use by the user).
- **P5 Loop control** (design in `doc/ARCHITECTURE.md`): fuzzy rules for `grep` and `list_directory` if such loops show up; an
  optional `done` tool for models that call tools reliably. (`--max-stale` is saved in `session.json` since 2026-12-17.)
- **T1** panel styles: not tried in a real terminal with live panels (reasoning, tool call) and the net pane open while flipping
  modes. Postponed: a text colour per type.
- **T2** look for a flicker of the prompt in a real terminal when the map is built; the mouse was reported not to work (click mode
  only reports presses, so drag cannot work); `sgrLines` costs 61 ms for 2700 cells (cache the parsed cells per entry, postponed).
- **T3** typing a hex value in the picker.
- **T4** named themes and light backgrounds (design in the doc first).
- **T5** move the colour literals into `palette.js`: left are the ten of `STRENGTH_COLORS` in `repl.js` (ten new entries, decide
  first), the `net-pane.js` card rows and route chips (`ROUTES`), `ip-pane.js`, `look.js`; add them to the sample so the test sees them.
- **T6** follow a drag on a slider (the editor asks the TUI for mouse mode `drag`); confirm in a long session that no module still caches a colour.

## W. Web console and async asks

- **W1** web remote-control console (`web/*`): (2) the chosen session survives a reload (`localStorage`, built 2026-12-10); (5) the real activity stream was only
  checked with synthetic events, watch a live turn; the verbose button can be stale (Ctrl-O sends no event); history older than 200
  messages and sessions without `--name` are not covered; no `Bun.listen` under qjsm. Do not write to `web/index.html` (older generated page).
- **W5** (H, S) installable web console + token login built 2026-12-10 (manifest, `sw.js`, icons, `auth.js`): install, `sv restart phalanxd`, run `--show-token`, sign in once under /phalanx/ and check the cookie survives a restart of the browser, the install prompt and that a new release replaces the cached shell. Postponed: maskable icon with safe-zone padding, push notifications.
- **W4** (H, S) spinner and quips in the web console built 2026-12-10 (`spin()` in `web/app.js`): look at it in a browser during a live turn; install (`quips.js` is copied next to the page) and check the 404-free load. It also runs during /brief and other local-model calls (from the running requests). Postponed: a spinner per session in the left list.
- **W2** web inspector (right-pane tabs): live data needs `/restart`. Postponed: the Diff tab has no syntax colour.
- **W3** async ask prompts (`phalanxd` restarted 2026-12-09). Postponed: a client `note` shows only in the transcript (not injected as a
  steer line); concurrent prompts need a queue of dialog views (`#dialog` is one slot); the web card is drawn in the Monitor view only.

## X. Triage and token cost (`qjsm tools/triage.js --all`)

- **X3** the triage itself: `--incidents` shows 3 per model and old data first; `/triage handoff` readings from the 4B model are weak.
  Change: `--since`, rank by recency, let the handoff run the repro and attach its result before the local model reads it.
  DONE 2026-12-17: `--since` existed; `--sort recent` ranks incidents and sessions newest first. DONE 2026-12-15: the handoff repro (`reproOutput` in triage JSON, attached in the handoff).

## S. shish

- **S1** harness records what the model uses and shish lacks (`lib/shish-gaps.js`, `~/.cache/phalanx/shish-gaps.jsonl`). The 7
  records left are `X: write error: Broken pipe` before `| head` (QuickJS ignores SIGPIPE, the child shell inherits it); the shish
  half is task `pipe-1` in `~/Sources/shish/FIX.md`. DONE 2026-12-21: `env --default-signal=PIPE` wrapping in `lib/run-command.js`
  (probe once, fall back to plain argv), `shellIsShish` checks the whole argv, comment in `lib/shish-gaps.js` updated, `tests/test-shish-gaps.js` added.
  OPEN: read the gaps file after a few days.
- **S2** shish.wasm in-process / shell AST tools (built 2026-12-08): a live turn with a model calling `shell_execute_harness` under
  `--shell-ui`; y/n from the page; the exact blocked range; the visitor only blocks `rm -r /` and `/*` (nothing in `$(...)`/`eval`);
  later bind Wasmtime as a third backend and have shish ship an exnref or no-EH build (`~/Sources/quickjs/qjs-modules/doc/wasm-runtime-evaluation.md`);
  the in-memory VFS in the wasm bridge; a Bun run of `shell_execute_harness`.

## Y. Other open work

- **Y-supervisor: tandem monitor/guide model (no tool calls)** — observation seam (task-23), the no-tool client with `--supervisor MODEL` / `/supervisor [MODEL|off]` (task-24), and the lockstep `task_complete` signal (task-25) landed; default off.
- **Z-triad: triad runtime with architect landed** — dynamic agent selection by strength+tools (`selectModelForRole`), the architect role with the reset/refine protocol and lockstep `nextTask` handoff, and `/triad [MODE]` (solo|watch|refine|off).
- **Y3 Port to Bun** (plan in `doc/port-to-bun.md`, no code): 8 steps from node names for `std`/`os` to the Bun TUI on the common API
  qjs-modules has. Decided: own input loop over `LineEditor`, SOCKS stays, `phalanxd` stays on qjsm, common HTTP client = a generic
  `LLMClient` base class (transport interface, lws and fetch) under `OllamaClient`, `OpenAIClient`, `GeminiClient`. Open: Bun first-class or convenience.
- **Y4 Remote prompts in the TUI**: the long "remote >" line is abbreviated (53f1537); open: show remote commands in their own pane,
  ruby-red border by default (theme key, needs the theme editor entry). Ask before building.
- **Y5 Delegation quality**: re-judge the `docs` delegate record for qwen3 (20 ok / 5 fail) after more real runs.
- **Y6 Extracted from qjs-lws** (2026-12-08): no remote yet: create the GitHub repo, then push (the qjs-lws side is 2ee1ad8 there,
  not pushed). NOT run: the full compile of qjs-lws and libwebsockets from the clone (`BUILD_QJS_LWS`), a cross build, a machine
  without quickjs. A self-contained `CLAUDE.md` instead of the import is the user's decision. Saved transcripts (`20*-*.txt`) are ignored, not deleted.

## Plan IDs (details; the plan has steps, files and checks)

### Bugs and enablers

- **N1 rest** (H, S) availability load is cheaper but still blocks the loop 0.3-1 s; confirm with `/events lag` that no section is left (`loadAvailability compute`, `JSON.parse`).
- **H3 rest** (H, S) the rest of the wiring of `repl.js` is only testable inside `main()`: move pure parts into `lib/` as touched; prerequisite for H1, H2, J1.

### Live verification (one real session each; every failure becomes a `BUGS` entry, every pass removes its bullet)

- **C6** (U/H, M) one sitting in a real terminal and tmux: net pane, `SOCKS`/`DIRECT` chips, split-pane keys, live panels, tool call panels, pickers and chooser filter, `/brief save`, sync frames, reply colour, hop line, long reasoning panel, Ctrl-O. Driven in tmux already (net pane, chips, `/split`, Ctrl-O lamp, `/brief save`, `/model health` pager); NOT checked by hand: pager filter and multi-select, colours, the long reasoning panel (scripted keys collide with the async takeover dialog, use real keys).
- **C1 rest** (H, M) the give-up panel after 3 backoffs (a fake server answering 502 shows it), a probe failure with status and code (E7), the `/last` trail on a skip.
- **C2** (H, M) startup likely-routes list, `/model health` columns, `/gateway usage` key spread, persisted quota stand-in, dashboard success path.
- **C3** (H, S) key restriction `/model key:ID,ID`: status mark, `/route` refusal, warning for shared platforms.
- **C5** (H, M) a tier 0/1 sweep, diagnosis steps, the `12k?` busy display, takeover end to end, the prompt-cache question for the fixed needles.
- **C4** (H, M) Tor: `autoExit`, `/proxy keyless fix`, proxy policy, PATCH/DELETE key calls, chips against real sockets; tune the 10 minute gap and the "all exhausted" rule. Feeds E4.
- **C7** (H, M) Ollama and Gemini `onMeta` token counts and failed-request records, `OllamaClient` with `tools` and streaming `tool_calls`, `/brief` built by the local model.
- **C8** (H, L) agents: `spawn_agent` with `kind`, read-only switch, a worker waiting for approval, `restart_harness`, self-edit dialog, `ask_user`, repeat guard, standby switch-over on a real 429/5xx, `phalanx-ctl monitor`.
- **C9** (H, M) `--provider bridge`: names and context meter, standby switch-over, strength, the "/min" label, the dropped-input report.
- **D5** (H, S) live check after a `/restart` (needs a rate_limited provider in `/v1/providers`) and the success measure (fewer probes failing on a listed-usable model).
- **L1, L2** (H, S) `lib/agent/edit-check.js`: one live run on the slugify and `lib/path.h` tasks; tune `MAX_INSERT_LINES` (40, a guess) from real item logs.

### Measured failover work (against the health baseline)

- **B1** (H, S) re-run on a full day (after 2026-12-05 14:30), `--since` is in `usage-baseline.js` (built 2026-12-17); fill the "after" column: failed turns, failed hops (harness exceptions 0), time to next success, kilo share, retries, rating ties, transient verdict share, used share of verified models.
- **B3 rest** (H, M) headroom for platforms without a month budget (kilo); needs the load-share term.
- **B4** (H, S-M) the req/day meter feeds the rating and the exit decision; shares the headroom definition with B3.
- **B5** (H/G, S) which tokens `budget.totalUsed` counts (584M of 2.3G vs 876M); then fix the quota bar text.
- **B6** (H, S) repeat the 400/1500 tier 1 rerun for the base `nemotron-3.5-lightning` when usable.

### Proxy and exit address (after C4)

- **E4 rest** (H, S) adjust `ipLimitedPlatforms`/`clearCooldowns` to the kinds that really lifted after real address changes.
- **E5** (H, M) `/proxy keyless fix` tests a second model of a provider and turns its steps into `proxy` events.

### Exploration and rating

- **F6 rest** (H, S) the TCP check goes to the gateway: make it connect to the model's upstream where exposed.
- **F4** (H, M) decide on the explored identity: re-add a cheap identity field for routing, or drop the idea and the stale wording.
- **F10** (H, M) save `/model a,b,c` and the last sweep with the session, show in `/status`, accept a sweep list split over lines, show the request-rate window in `/model next`.
- **F11** (H, M) one flexible column in `compactTable`, more selectable pagers, numeric and regex filters, mouse selection, `test-pager-select.js` under a pty in `smoke.sh`.
- **F12** (H, M) `/gateway` details: exact day reset, IP limits, `/model list FILTER`, narrow layout of `/gateway limited`, unexposed gateway features (fusion, cache/compress headers, profiles).
- **F9** (H, M) benchmark table by model family as a strength tie-break; replace `MODEL_STRENGTH_PATTERNS`.
- **F8** (H, M) `usage.jsonl` cannot rank models (99% of requests work for every model that carries traffic). `turns.jsonl` records the outcome of each turn since 2026-12-17 (`doc/TURN-DATA.md`: fields, limits of the data, how to use it, decision rules for the fit; `qjsm tools/turn-stats.js`). After a few weeks of daily use: fit the rating weights (a quality term from `done`/`verified`/rounds to first edit, compared per task group), add it to `score()` in `lib/gateway/rating.js`; gateway-usage evidence term; map provider rows to catalog ids.
- **F1** (H, M, after C7) probe Ollama and Gemini with tier 0 when selected.

### Events, statistics, persistence

- **G1 rest** (H, S each) more events: learned cooldowns, rating moves of 10+, key quota, quota stand-in replaced, keyless fix steps, provider status changes, standby as sub-agent.
- **G2** (H, M) the trend is in `/gateway forecast` (2026-12-17, `lib/gateway/quota-trend.js`); open: feed it to B4, mark a preloaded (stale, `quotaStale`) quota in the status bar.
- **G4** (H, M) config cleanup: briefs to the cache, restore the `/model` cycle position, `/rename` moves session files, migrate old `<model>.json/.log`, debug logs out of the cwd, tests for `lib/session/session-cache.js` and the env parser (DONE 2026-12-17: `tests/test-session-cache.js`, `tests/test-config.js`).
- **G6** (H, M) verbose panels and net-pane labels for local-model calls (`/handoff`, `/compact`, `/handoff-model`, `/each`); cap the `/brief` panel.

### Terminal UI

- **H7** (H, S each) `/context` subcommands for `/log`, a quips switch, the "thinking:" label, in-transcript panel scroll, other Alt-PgUp/PgDn sequences, scrollback push at start, wrapped status line, Ctrl-C while a stream flows, lws connections in `/split status`.
- **H2 rest** (H, M) pin exploration panels, close every tool panel on a throw (after H3 rest); not watched in a real terminal with streaming and live panels: a streaming row is repainted whole by `write()`.
- **H1** (H, M) net pane: scrolling, replace the fixed 90 s bar by the client's timeouts, reply tails, better request-to-socket pairing, an `explore` filter, naming the key, short subjects for handoff prompts.
- **H6** (H, M) verbose colouring: per-language highlighting, `/last` and plain `--verbose` lines, diff view of edit calls, panel history limit, Ctrl-O in plain mode.
- **H8** (Q, M) move `piped`, `termWidth`, `wrapHanging`, `Pager`, `colorJson`, `MarkdownStream` to qjs-modules `terminal`; check the installed qjsm has the faster width functions (`lib/tui/shared-spinner.js` stays).
- **H4, H5** (H, L each) kitty keyboard and focus events; the line editor (`terminal.LineEditor` vs `showColors`). Decide on the editor first; both need a kitty terminal.
- **A3 rest** keep or move `harness.mp4` (2.5 MB); decide on `qwen2.5-coder.json`.

### Files, context, compaction

- **I1** (H, S each) attachment: the limits are `/limits` entries now (`attachFileBytes`, `attachTotalBytes`, `attachFiles`); open: absolute paths under an extra root, `/noattach` or a leading `!`.
- **I3** (H, M) compaction accuracy (real token counts as trigger: DONE 2026-12-17, `lib/failover/compact-trigger.js`): a gateway model as summarizer, pinned skills, gentler cuts of one long turn.
- **I4** (H, M) takeover: abort an expensive in-flight request, hold sub-agents too.
- **I5** (H, M) a handoff-aware prompt budget for duck (16000 chars); `tools: false` in `/v1/models` so the repl switches to `--no-tools` by itself.
- **I6** (H, M, live runs) periodic tool-use reminder, "already shown" set, cached directory reads, show the `.so` project guess to the model, verify the shorter system prompt on a gateway model.

### Agents, peers, providers

- **J5 rest** (H, S) Gemini has no delegation; N waiting `qjsm` processes after N restarts are documented only (no `execve`); a session started before the AF_UNIX fix holds the abstract socket name. Decided: the primary is not told the candidates (token cost).
- **J6 rest** (H, S) (DONE 2026-12-17: plugin skills from `~/.claude/plugins/cache/*/*/<newest>/skills` as `plugin:skill`, listed after the user's own in the note; `argument-hint` and `allowed-tools` shown in the loaded message, not enforced) Check live: does a small model load the right skill, is the ~15-line list worth its tokens.
- **J1** (H, L, after H3 and J3) several conversations in one process; steps in "right now".
- **J2** (H, M, after J1) `phalanx-ctl -a NAME` and a `multi` NDJSON mode.
- **J4** (H, L) Claude Code as a provider through headless `claude -p` stream-json. Spike DONE (`doc/PLAN.md` J4); next: a pure-model `ClaudeCodeClient` (Claude's tools off, phalanx's tool format) vs a front-end over Claude's own loop, undecided. Never read the subscription's OAuth token out of `~/.claude/`.

### Bridge (when chat-bridge work resumes)

- **K2** (H, S) start the browser or print it clearly, no stray bridge child after a hard kill, a `--new-tabs` option.
- **K3** (H, S) a strength table for the bridge sites; standby switch-over for a bridge (after C9).
- **K1** (H, L) backend interface: `lib/gateway.js` with freellmapi and bridge backends, chat-bridge serving the metadata.
- **K4** (H, S) the bridge names the chats it creates (`cb-xxxxxx <session>`, `GET /v1/chats`): show the designator in `/status`, look the chat up by session after a bridge restart (decide where the history lives first).

### Coding quality of the models

Decided 2026-12-04: local Ollama models (`gemma4:e4b`, `qwen3.5:9b`, `qwen3:4b-instruct`) only write the summaries of compaction and handoff; coding quality is judged on gateway models.

- **L6** (H, S) re-test piped input at `ask_user` and `[y/N]` (the 90 s timeout at EOF).
- **L3** (H, S) several `for_each` items per request (`think` per round and Gemini `thinkingLevel`: DONE 2026-12-21, stored globally per effective model in `settings.json` `thinkByModel`; longer retries on a busy 503: DONE 2026-12-17, `retryDelays` in `gemini-client.js`).
- **L4** (H, M) a rename across files (grep, `for_each(files)`, build step).
- **L7** (H, S) the comment task on other providers; check free tiers at the provider.
- **M1** (H, S, needs a model) re-run the binding demo, record the result in the README demo section.

### Continuous

- **M3** keep the docs true: `README.md` and `/help` agree; a new slash command touches the six places of `ARCHITECTURE.md` section 16; update this file and the plan when a task closes.

## Triage 2026-12-15 (24 h run, X designators kept)

From the 24 h triage run of 2026-12-15; the matching defects are in `BUGS` (entries dated 2026-12-15).

- **X5** DONE 2026-12-16 (digest in the stub). (2026-12-15, M, H) digest for elided tool results: `(output elided ... run the tool again if needed)` becomes a line with file, range
  and what was found (symbols, match count, first match), so the model does not repeat the search. Files: `lib/agent/context-trim.js`,
  `repl.js` (`elideToBudget`). Bug: `elided-reads-restart-the-search`. 2026-12-21: elided read_file spans no longer count as repeats/overlap (tool-loop.js). Check: a turn like nemotron#1 with fewer overlapping reads.
- **X6** DONE 2026-12-16 (`lib/failover/breaker.js`, windows 20 / 20% / 30 s are a first guess, tune from usage.jsonl). (2026-12-15, M, H/G) per-model circuit breaker in the route: a model with a 429/5xx rate over 20% of its last 20 requests, or a median
  over 30 s, drops back for a window and the status pane says why. Candidates in 24 h: glm-5.3-flash, Qwen3.8-27B, the gemini-flash
  variants. Files: `lib/failover/failover.js`, `lib/gateway/route-queue.js`, `lib/gateway/latency.js`. Bugs:
  `provider-error-rate-not-routed-around`, `slow-models-stay-in-the-route`. Size the windows from `usage.jsonl` first.
- **X7** DONE 2026-12-16 (batched; the flood is gone in events.jsonl since 03:00). (2026-12-15, S, H) one failover event per cause and window ("every key of electronhub ran out: 31 models skipped") instead of one per
  model; the 10 s "exit change failed" line once per outage. Files: `lib/failover/skips.js`, `lib/events.js`. Bug: `failover-event-flood`.
- **X8** PARTLY DONE 2026-12-16 (stalls 1857 -> 628 in 24 h; big gateway tables not re-parsed when unchanged; still the top sections: `drawStatus.lines` 1.9 s in 9 stalls, `statusLines`, `getFilteredModels`, `likelyModels`, 105 stalls with cpuMs far below lagMs = not us; re-read `lag.jsonl` on 2026-12-18). (2026-12-15, M, H) the loop stalls, rest after the 2026-12-15 steps (tail read of usage.jsonl, memoised lists and pane, 12 s quota
  tables, stall rows with pid/session/cpuMs): read `lag.jsonl` after a day (`cpuMs` far below `lagMs` = a syscall or a pause, not
  us; `sections` name the rest), then fetch `/api/models` with an ETag or a slim endpoint (gateway wish, `doc/GATEWAY-PROPOSALS.md`).
  Bug: `ui-stalls-in-pane-and-model-lists`.
- **X9** DONE 2026-12-16 (`namedSlices`, `path:A-B` only; check rounds to 1st change). (2026-12-15, S, H) an `improve-*.tmp` style task that names its target files and line ranges: attach those slices to the first round
  (like `@file`), so the model does not spend its first dozen rounds finding them. Files: `lib/agent/attach-files.js`,
  `lib/agent/loop-control.js` (`composeBoundedTask`). Check: rounds to the 1st change on the next two such tasks.
- **X10** MEASURED 2026-12-16, NOT CLOSED: builds since the fixes show 9 of 16 turns failed (62%), all long shish tar tasks, 6 of the failures are user interrupts; the earlier 11 clean turns were short tasks, not comparable. Cause found: reads through run_command were not counted (fixed). Repeat with `--since 2026-12-17`. (2026-12-15, S, U/H) re-measure after a few days: `qjsm tools/triage.js --all --since 2026-12-16` against `--build 10a055a`; the 24 h
  numbers of 2026-12-15 mix builds from before the stop-gate, overlap and read-withdrawal fixes (`By build` section lists them).
  Closes `read-only-spiral-never-edits` if the failure rate of the new builds is lower.

## Plan: slash commands and the rest of `main` out of repl.js (2026-12-16)

Tool improvements the migration needs are collected in `doc/COMMANDS-PLAN.md` "Tool improvements needed" (T1-T12; append as found).

Inventory, destination files per command and order of work as of 2026-12-16 evening: `doc/COMMANDS-PLAN.md` (planned, nothing built; waits on 4 decisions there).

Why and how much: `main` is 4,537 of the 9,012 lines of `repl.js`; the leaf migrations (`doc/MIGRATION-ROADMAP.md`) reach about 6,500 lines,
this plan about 2,500 and then 1,000-1,500. Task file of the same content: `improve-49-extract-commands-from-main.tmp` (stages are done one per
session: "do Stage N of improve-49-extract-commands-from-main.tmp"). Order: apply the 15 free steps first, then Stage 1.

**Task.** Take the slash commands (and later the rest of `main`) out of `repl.js` into `lib/commands/`, so that `repl.js` can get from 9,012 lines to about 2,500 and further. The mover moves whole declarations; a command is a branch of `runLineNow`, so a new transform first turns each branch into a named function, and the mover (plus one new lift mode) moves that.

**Target files.** Stage 1 tools/lib/branch-split.js (NEW) + tests/test-branch-split.js (NEW) + a flag in tools/extract-js.js; Stage 2 tools/move-function.js (+ tests/test-move-function.js); Stage 3 repl.js (13 branches) + lib/commands/*.js (NEW); Stage 4 repl.js (44 branches, by a plan script); Stage 5 repl.js (`/model` and the 7 other big branches); Stage 6 lib/commands/index.js (NEW), repl.js dispatcher, the turn body. ChangeLog and doc/ARCHITECTURE.md in every stage that changes the harness.

### Harness rules

- Do NOT call `read_file` without `start`/`end`, and do NOT read >120 lines per turn. `repl.js` is 9,000+ lines and `tools/extract-js.js` 5,400: read ONLY the ranges named; re-find anchors with `grep` and an explicit `path`. The line numbers below are for the tree of 2026-12-16 (HEAD a8c5515 plus the 15 free steps NOT applied yet): they drift after every step, the quoted text is the anchor.
- Tools with meriyah run with **bun**, tests with **qjsm** (no top-level await). `tools/lib/parse.js` imports meriyah from `../../../plot-cv`: a git worktree for a trial must be a SIBLING of the repo (`~/Sources/phalanx-wt`), not under /tmp.
- `repl.js` must shrink, never grow: after a stage `wc -l repl.js` is smaller than before (Stage 1 and 2 excepted: they do not touch it).
- Every migration step: smoke test (`bash smoke.sh`; works from a terminal since a8c5515) and the tests that touch the command; ChangeLog entry; install and restart (CLAUDE.md). Do not commit unless asked.
- Comments: lowercase start, 75 columns at most; new code in `lib/` (CLAUDE.md "repl.js size & structure").

### What the investigation found (verified 2026-12-16)

1. `main` is repl.js:4468-9004 (4,537 lines, half the file; 279 imports, 168 top-level names, 114 other functions). `runLineNow` is nested in it: repl.js:6474-8322 (1,849 lines), declared `const runLineNow = async line => {`, it starts with `const prompt = line.trim();` and ends with the turn itself (attach files, push the user message, `runToolLoop`, write-back, `saveSession()`; about 8240-8322).
2. Inside it there are 65 command branches, all at 4-space indent, of the form `if(prompt === "/undo") { ... return; }` or `if(/^\/x(\s|$)/.test(prompt)) { ... }` (condition on `prompt`, body ends with `return`): 1,662 lines in all.
   - 13 branches use none of the 38 `main` closures: 62 lines (`/undo` 6505, `/help`, `/redraw`, `/mouse`, `/verbose`, `/uptime`, `/about`, `/env`, `/mode`, ... ).
   - 44 branches use 1-3 closures: 870 lines (`/proxy` 6613-6686 uses 8 though, see below).
   - 8 branches use more than 3: 730 lines. `/model` is 7029-7481 (453 lines, 16 closures); then `/brief` 7866-7988 (123L), `/delegate` 7680-7766 (87L), `/proxy` 6613-6686 (74L), `/route` 7775-7833 (59L), `/skill` 7558-7612 (55L), `/triage` 6875-6926 (52L), `/split` 6564-6611 (48L).
3. The closures that matter are few: `opts`, `agent`, `repl`, `gateway`, `saveSession`, `refreshGit`, `runLine`, `updateCtxWindow`, `gatewayHeaders`, `realRoot`, `copyText`, `confirmRun`, `askUser`, `attachStore` (the full 38 are in `extract-js.js --json` as `runLineNow.closures`). Four of them are REASSIGNED in `main` and so cannot be passed by value: `let gateway = null;` (repl.js:4605), `let repl;` (6134), `let client;` (4550), and `split`/`tui`-like state (`let tui = null;` is top-level, repl.js:905, so it is not a closure). `opts` and `agent` are `const` (4469, 4511).
4. The mover already moves NESTED functions (`tools/move-function.js:4`, `allDecls` with `depth` and `parentFn` at lines 384-397) and has the lifts `--lift-arg` (a new parameter + call-site edits), `--lift-state` (exported module state), `--lift-helper` (copy a function-scoped helper). What it lacks is one object that carries MANY closures: lifting 12 closures as 12 parameters is unreadable, and the reassigned ones have no lift at all but state.
5. `doc/ARCHITECTURE.md` "how to add a command" and the keyboard/help tables (`HELP_TEXT`, `HELP_SECTIONS`, `lib/tui/keys-help.js`) name commands by text; they are NOT changed by moving a body.
6. Control flow: every command branch ends with `return;` (or `return repl.exit(0)`), nothing falls through to the turn. A handler may therefore return anything; the caller does `return` right after it. A branch that can fall through (a `return` missing on some path) must be refused by the tool, because moving it would change behaviour.

### Design decisions (recorded before the code)

- D1 two moves, both mechanical and behaviour-preserving: (a) BRANCH -> NAMED FUNCTION: `if(COND) { BODY }` becomes `if(COND) return void (await cmdX(prompt));` and `async function cmdX(prompt) { BODY }` is placed in `main`, just before `const runLineNow` (so it is a depth-1 sibling of `runLineNow` and the mover sees it like `autoExit`); the body's free variables are exactly the closures the mover already analyses. (b) the mover moves `cmdX` to `lib/commands/NAME.js`.
- D2 one new lift mode `--lift-ctx` for the mover: ALL closure variables of the function become properties of ONE parameter `ctx`; the function starts with `const { opts, agent } = ctx;` for the read-only ones and uses `ctx.gateway` directly for the reassigned ones; every call site passes `ctx`. `ctx` is ONE object built once in `main`, after its variables exist, with accessors for the reassigned ones: `const ctx = { opts, agent, saveSession, get gateway() { return gateway; }, set gateway(v) { gateway = v; }, get repl() { return repl; }, ... };`. The mover generates that declaration (and extends it when a later step needs one more closure); nobody edits it by hand.
- D3 destination: `lib/commands/<command>.js` with `export async function <name>(ctx, prompt)`. Small related commands share a file named for the area, not one file per command (CLAUDE.md: no sprawl): `lib/commands/session.js` (`/reset /clear /undo /diff /rename /sessions /cd`), `lib/commands/view.js` (`/help /redraw /mouse /verbose /split /view /theme /about /uptime /status`), `lib/commands/gateway.js` (`/proxy /route /standby /usage /env`), `lib/commands/model.js` (`/model` and its subcommands), and so on; the grouping is decided in Stage 3 from the table below, not per function.
- D4 `/model` (453 lines, 16 closures) is not moved whole: it is split by subcommand first (Stage 5), each part a function in its own right.
- D5 the condition stays in `repl.js` until Stage 6; only then a registry (`lib/commands/index.js`: `[{ match, run }]`, first match wins, the same order as today) replaces the chain of `if`s. Order matters (an earlier branch shadows a later one): keep it.
- D6 refuse, never guess: a branch that falls through, assigns to a `runLineNow` local other than `prompt`, uses `arguments`, `await`s outside an async function or `break`/`continue`s out of itself is reported and left alone.

### Stage 1 - the branch -> function transform (pure + test + flag)

Create tools/lib/branch-split.js (pure, bun and qjsm; the AST is passed in, it does not import the parser):
```js
/* splitBranch(source, ast, { line, name }) -> { ok, edits, errors }
 * line: any line inside the branch; name: the new function name (cmdUndo).
 * edits: [{ start, end, text }] against the ORIGINAL source: (1) the branch statement
 * replaced by `if(COND) return void (await NAME(prompt));` (2) the new function inserted
 * before the statement that declares the enclosing arrow function (`const runLineNow`).
 * errors (then ok false): falls through | assigns a local of the enclosing function other
 * than prompt/line | uses `arguments` | break/continue crossing the branch. */
```
Use `collectIdentifierUsage` / `collectLocals` / `walkAst` from `tools/lib/ast.js` (read it: 5.9K). The function text is `async function NAME(prompt) {` + the original body + `}`; keep the body byte for byte (indent unchanged is fine; a following prettier pass is not wanted). `return;` inside the body stays `return;`. Add a pure helper `fallsThrough(blockNode)` (true when some path reaches the end of the block without `return`/`throw`) and test it.
tests/test-branch-split.js (qjsm; fixture = a small source with an arrow function containing 3 branches: a clean one, one that falls through, one that assigns an outer local): clean one -> edits applied give source that still parses (use the same parser the tools use via bun? NO: qjsm tests cannot load meriyah; so the test shells out: `bun tools/extract-js.js --split-branch ...` on a fixture file in `tests/.tmp-split/`, then runs the result with `bun`/`qjsm` and compares the printed output with the original, as tests/test-planner-e2e.js does).
Flag in tools/extract-js.js (additive hunks only, `git diff --stat` before and after): `--split-branch=LINE:NAME[,LINE:NAME...]` applies the edits to `file` (dry run unless `--yes`; `FILE.bak`), printing for each branch its size, the closures it uses and whether it was refused and why. `--list-branches` prints the table of the 65 branches (line range, size, command, closures) that this file's investigation computed by hand; it is the input of the later plan.
VERIFY: `qjsm tests/test-branch-split.js` prints its ok line; `bun tools/extract-js.js repl.js --no-semantic --no-ollama --list-branches | head -70` shows ~65 rows with `/undo 6505-6509` and `/model 7029-7481`; `--split-branch=6505:cmdUndo` (dry run) prints the replacement and the new function and does not touch repl.js (`git status --short repl.js` empty).

### Stage 2 - `--lift-ctx` in the mover

tools/move-function.js (additive: a new option next to `--lift-arg`, lines 122-124 for the parser, 180-188 for the help text, the lift planning where `argVars`/`stateVars`/`helperVars` are computed, grep `forcedArgVars`):
- `--lift-ctx=FN` (repeatable): every closure variable of FN becomes a property of a new first parameter `ctx`; calls become `FN(ctx, ...)`. Inside FN: `const { a, b } = ctx;` for the variables FN only reads; a variable FN ASSIGNS (or that `main` assigns anywhere: `gateway`, `repl`, `client`) is used as `ctx.name` everywhere in FN.
- the `ctx` declaration in the source function: created on the first use, placed after the last of the declarations it names (anchor: the closest enclosing block statement list), extended (not duplicated) by later steps: idempotent rerun makes no change. Reassigned variables get accessors, others plain properties.
- refuse (and say why): a closure variable declared AFTER the call site that would have to build `ctx` (temporal dead zone); a variable captured by a loop that reassigns it per iteration.
tests/test-move-function.js: a fixture with a function using 2 read-only closures and one `let` that the outer function reassigns and the moved function reads after the reassignment (the accessor case: the moved function must see the NEW value), a second function lifted afterwards (the `ctx` is extended once), a refused TDZ case. The test runs the program before and after and compares the output.
VERIFY: `qjsm tests/test-move-function.js` and `tests/test-planner-e2e.js` still print ok; the new cases are in the first.

### Stage 3 - pilot: the 13 branches without closures

1. Re-run `--list-branches`; take the rows with `closures: 0` (62 lines: `/undo`, `/help`, `/redraw`, `/mouse`, `/verbose`, `/uptime`, `/about`, `/env`, `/mode`, ... the real list is the tool's). Group them per D3 and write the grouping down in the plan spec below.
2. Apply `--split-branch` for all 13 in ONE run (bottom to top so the lines hold), check `bun repl.js --help` still starts and `bash smoke.sh` passes.
3. Move them with a plan spec (`--plan-spec=migration-commands-1.json`, `--plan-out=migration-commands-1.sh`, `--smoke-test='bash smoke.sh'`, `--plan-comments`): one step per destination file. Use `sh migration-commands-1.sh comments` first and read the comments before `--yes` (the model sometimes types a parameter wrong).
4. ChangeLog, doc/ARCHITECTURE.md (source map: `lib/commands/*`; the layer rule: `lib/commands/*` import `lib/**` and take everything else from `ctx`, never `repl.js`), reinstall and restart.
VERIFY: smoke ok after every step; `wc -l repl.js` is about 60 lines smaller than before (62 lines of bodies, minus the new one-line dispatch each: expect -45); `qjsm tests/test-keys-help.js tests/test-command-unify.js` still ok; in a real session `/help`, `/undo`, `/mode`, `/env` answer as before (the user checks, say so).
STOP and report what the 13 taught (which closure kinds were hard, whether the `ctx` object reads well) BEFORE Stage 4.

### Stage 4 - the 44 branches with 1-3 closures (870 lines)

Same flow as Stage 3, in 4 batches by destination area (session, view, gateway, project/other) so a smoke failure names a small set. The `ctx` object grows to about 15 properties; put its construction in ONE function `makeCtx({ ... })` of `lib/commands/ctx.js` only if `main` cannot hold it in one short statement (rule of thumb: more than 25 lines). `/proxy` (74L, 8 closures) and `/split` (48L) wait for Stage 5. After every batch: tests, smoke, ChangeLog, reinstall.
VERIFY: `repl.js` is about 700 lines smaller after the 4 batches; every batch has a green smoke.

### Stage 5 - the 8 big branches, `/model` first

`/model` (7029-7481): read it in 100-line pieces and list its subcommands (`/model`, `/model auto`, `/model <name>`, `/model skip ...`, ...: grep `args[0] ===` / `sub ===` inside the range). Split it by subcommand into functions of its own with the same transform (`--split-branch` works on nested `if` statements at any depth: allow `--split-branch=LINE:NAME` for any statement whose condition does not use the locals of its parent) and move each. Then `/brief`, `/delegate`, `/proxy`, `/route`, `/skill`, `/triage`, `/split`. A branch that is a thin wrapper over a pure computation gets the computation extracted to `lib/` FIRST (so it has a unit test), the wrapper then moves.
VERIFY: each of the 8 gone from `runLineNow`; `repl.js` is about 1,400 lines smaller than after Stage 4; tests ok.

### Stage 6 - registry, the turn body, the rest of main

1. `lib/commands/index.js`: `COMMANDS = [{ name, match(prompt), run(ctx, prompt) }]` in the order of the old chain; `runLineNow` becomes `const cmd = findCommand(prompt); if(cmd) return void (await cmd.run(ctx, prompt));`. A test asserts the order of the names equals the order of the old `if`s (take it from the git diff of Stage 3-5: the list is in the ChangeLog).
2. The turn itself (repl.js about 8240-8322 at the start, `attachFiles` .. `saveSession()`): the same two moves (`--split-branch` for a statement range, `--lift-ctx`) into `lib/agent/turn.js`; coordinate with improve-46 (attached-file dedup touches exactly those lines).
3. The other nested functions of `main` that the list shows with closures (`autoExit` 89L, `startControl` 155L, `watchPace` 57L, `statusLinesNow` 78L, `workLines` 59L, ...): `--lift-ctx` on each, destinations `lib/gateway/`, `lib/tui/`, `lib/agent/` as the planner scores them.
4. `repl.js` header comment: the present-tense map of `lib/` (CLAUDE.md), updated. Target: about 1,000-1,500 lines, at most 50 KB.
VERIFY: `wc -l repl.js`, `wc -c repl.js`; all tests; smoke; one real session where `/model`, `/proxy`, `/brief`, a normal prompt and `/restart` work (the user checks).

### Open questions (ask the user at the start of the stage named)

- Stage 2: should `ctx` be frozen (no `ctx.x = ` from a command; use the accessors) or plain? Default: plain, accessors only where `main` itself reassigns.
- Stage 3: file grouping of the commands (D3 is a proposal).
- Stage 6: whether `lib/commands/index.js` may import every command module eagerly (startup cost; `smoke.sh` prints the module count: 142 today) or loads them on first use.
