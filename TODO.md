# phalanx TODO (rewritten 2026-12-22)

Open work only, in priority order. Every item has a tick box: `[ ]` open, `[✓]` done (then delete it). Done tasks
are removed (git history, `ChangeLog`, `README.md`, `doc/17_ARCHITECTURE.md` have them). IDs stay where `doc/18_PLAN.md`, `BUGS` or the `ChangeLog` use them. Size: S under an hour, M a session, L
several sessions. Owner: U the user, H this harness, G the freellmapi gateway, Q the qjs-modules session. Defects are in
`BUGS`; facts behind the health work in `doc/16_HEALTH-EXPERIMENTS.md`, gateway wishes in `doc/10_GATEWAY-PROPOSALS.md`
(policy A2: nobody patches freellmapi, the harness mitigates).

## Task IDs: what each letter has in common

Every item with a tick box has an ID, `<LETTER><number>[.<sub-task>]` (rule: `CLAUDE.md`, "Task IDs in
TODO.md"); the letter says what kind of work it is. `doc/18_PLAN.md` has the long form of A-N (its sections have
the same letters); R-Y come from later work and are described here. P1-P9 are the priority sections of this file,
not task IDs. The ids of `doc/session-analysis.md` are another series and are named as "session-analysis ...".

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
| H | terminal UI: panes, popovers, keys, layout | 5 | S-M | H, Q | a real terminal; H7 moves helpers to qjs-modules (the Q session) | partly |
| I | files, context and compaction: attaching, takeover, prompt budget, Context view | 2 | S-M | H | I4 design (abort and resume), I5 lives in chat-bridge, I6 needs live runs | partly |
| J | agents, peers, sessions, providers (`Agent` class, delegation, headless Claude) | 9 | L (J5, J6 S) | H | big refactor of `main()` locals; J4 must never read the OAuth token | yes, but large |
| K | chat-bridge parity: what the bridge sites lack compared with real providers | 5 | not sized | H | chat-bridge work only resumes in the qjs-lws checkout | no |
| L | coding quality of the models: assessments of how well they edit and use tools | 4 | S-M | H | a model has to run each task; every failure becomes a `BUGS` entry | no |
| M | documentation and the demo (README, `/help`, ARCHITECTURE kept true) | 1 | S-M | H | M3 is continuous; M1 re-runs the binding demo with a model | partly |
| N | open bugs, numbered as in `BUGS` | 14 | M | H | profiling a live session (`perf record -g -p PID`) | no |
| R | review of recent runs: re-check something that already landed (cancel paths, triage fixes, lag) | 9 | S | U, H | a real session; R6/R7 need `perf` during a stall | no |
| S | shell and small additions: shish gaps, the shell AST, the progress bar | 1 | S | H, U | S1 needs days of `shish-gaps.jsonl`; S2 a live shell turn | partly |
| T | theme and terminal rendering: palettes, SGR cache, panel styles, light backgrounds | 1 | S-M | U, H | a real terminal and the user's eye | no |
| W | the web console: activity stream, spinner, installable console, net panes | 1 | S | H, Q | a browser and a phone; W2/W3 touch qjs-modules (Q) | no |
| X | triage of overnight and task-file runs (failure rates, spirals, stalls) | 1 | S-M | H | the next overnight run | no |
| Y | newer features, mixed: audio and image upload, resize, background shells, model sweep, Bun port, extraction from qjs-lws | 20 | S-M (Y3 L) | U, H | live sessions and the phone; Y3 and Y6 wait on user decisions | partly |

The letter of a task you add: use the one that fits; a new kind of work gets a new letter and a row here.

## Bug batch 2026-12-30 (six entries of `BUGS`, planned, not started)

One commit per bug, in this order (small and self-contained first). Each bug ends the same way: its test passes,
its entry is removed from `BUGS`, a `ChangeLog` entry, `cmake` build + install + `sudo -n sv restart phalanxd`,
commit (files by name), push to `origin` and `local`. Anchors are function names and quoted text, not line
numbers. Another session may have edits in the tree: look at `git status` first, stage only your own hunks.

### N2. agent-name-option-defined-twice (S)

- [x] **N2.1** `tests/test-planner.js`: `parseAgent` refuses a `name=` of 33 characters and takes one of 32 (fails now).
- [x] **N2.2** `lib/planner/agent-options.js`, `OPTIONS`: merge the two `{ name: 'name', ... }` rows into one: test
  `/^[A-Za-z][\w-]{0,31}$/` plus the existing reserved-word test, help `'the id, default the lowest free agent-N'`.
  Leave the reserved-word regex as is (it is `agent-name-prefix-refused`, not in this batch).

### N3. planner-transcript-hidden-name (S)

- [x] **N3.1** `tests/test-planner.js`: a `transcriptName(root, now)` gives `NAME-now.md` for `.`, `./`, `/a/proj/`
  (NAME is the real directory's name) and `root-now.md` for `/` (fails: no such function).
- [x] **N3.2** `lib/planner/run.js`: export `transcriptName`, built from the real path (`root` when `osRealpath` gives an error: it returns `''`), trailing slashes
  dropped, `'root'` when nothing is left; `openPlanner` uses it for `transcript` (now `root.split('/').pop()`).

### N4. reviewer-refusal-read-as-none (M)

Rule: a reply that is no verdict still steers nothing, but it is said, and its rounds are sent again.

- [x] **N4.1** `tests/test-supervisor-observation.js`: `parseDecision` of the refusal line in `BUGS`, of prose and of `''`
  gives `action: 'none', unread: true`; `NONE` stays exactly `{ action: 'none', text: '' }`.
- [x] **N4.2** `lib/agent/supervisor.js`, `parseDecision`: the last `return` adds `unread: true`; update its comment table.
- [x] **N4.3** `tests/test-watch.js`: a reviewer that answers the refusal line: `judge()` returns `{}`, one warning is
  emitted for the run, and the next prompt to the reviewer still holds the unjudged rounds.
- [x] **N4.4** `lib/agent/watch.js`, `judge`: keep `since.splice(0)` in a variable; on `d.unread` put those rounds back
  (still at most 12, as in `round`), count `this.unread`, and on the first one `emit('failover', ..., 'warn')`
  from `lib/events.js` with the first 120 characters of the reply (that kind is always shown). An empty reply
  says "no answer". `this.calls` still counts, so `maxCalls` bounds the retries.
- [x] **N4.5** Check the other reader, `onRound` in `lib/agent/supervisor-client.js`: find who calls it
  (`grep -rn onRound lib`) and give it the same warning if it is still used; if it is dead, say so, do not delete.

### N5. rename-keeps-old-cache-key (M)

Rule: after `/rename` moved the directory, nothing of the running session reads or writes the old one.
Open file handles (`SessionLog`, `Transcript`) survive the move; stored path strings and captured `cacheKey`
constants do not.

- [ ] **N5.1** `tests/test-brief-rename.js`: after `cmdRename('/rename one')`, `runtime.cacheKey === 'one'`, and a save that
  follows (a `saveSession` calling `saveSessionState(runtime.cacheKey, ...)`) does not recreate the old directory.
- [ ] **N5.2** `lib/commands/session.js`, `cmdRename`: set `runtime.cacheKey` to the new key right after `rename()` gives 0,
  before the `brief.json` move and `saveSession`; `markRunning` the new key (see `lib/boot/session.js`).
- [ ] **N5.3** Boot captures: in `lib/boot/resume.js` (`rememberModel`, `usageSession`), `lib/boot/client.js` (`logUsage`)
  and `lib/boot/repl.js` read `runtime.cacheKey` at call time instead of the destructured `cacheKey`.
  Add any new read to `tests/test-boot-late-values.js` if its table asks for it.
- [ ] **N5.4** Stored paths: list them (`grep -rn "sessionFile(\|sessionDir(" lib repl.js`) and move each that outlives the
  call: `agent.store` (`lib/session/session-store.js`, private `#path`: add a setter), the `diffs` directory of
  `agent.resetFiles`, the REPL history file, `suggestFile`, `.path` of the log and the journal. One function in
  `lib/commands/session.js` or `lib/boot/resume.js` does all of them; a test case per holder.
- [ ] **N5.5** `lib/session/session-cache.js`, the other rename (`cannot move`): find who calls it and check it can never
  move the running session's own directory; if it can, route it through the same function.
- [ ] **N5.6** Live check: `/rename other`, then `/brief`: the form is kept and the old directory stays gone.

### N6. shared-cache-lost-updates (M)

Rule: a write merges into what is on disk; an instance only overrides the models it has changed itself.

- [ ] **N6.1** `tests/test-persist.js`: `loadCooldowns`, then another writer adds a learned model and a shadow block with
  `updateProvider`, then `recordCooldownEvent` on a third model and `saveCooldowns`: all entries are in the file
  (fails now). Also: the other writer's newer value of a model we only loaded stays.
- [ ] **N6.2** `lib/gateway/availability.js`: keep a set of the model keys changed here (filled in `recordCooldownEvent`);
  `saveCooldowns` reads `readProvider(...).cooldowns`, lays only those keys over `learned`, and per model keeps the
  shadow block with the later `until` (expired ones dropped). Nothing removes a block early today, so none comes back.
- [ ] **N6.3** `lib/session/provider-files.js`, `updateProvider`: temporary file `${path}.${getpid()}.tmp`, so two
  processes never write one file. No lock: the read-to-rename window that stays is accepted, say so in the header.
- [ ] **N6.4** Look, do not fix: other keys of the provider files and other shared cache files rewritten from memory;
  each one found becomes its own `BUGS` entry.

### N7. agent-unknown-model-opens-planner (M)

Rule: a word that no model list has is refused; with no list to ask (offline, plain server) it is accepted as
today.

- [ ] **N7.1** `tests/test-planner.js`: a pure `modelFault(model, { ollama, remote, local })` (a null list accepts): `bridge:SITE` must be in `BRIDGES`;
  `ollama:X`, `ollama/X`, `freellm:X`, `openai:X` check `X` when a list for that provider is at hand, else pass;
  a bare word must be in `known`; `known === null` passes everything. `nosuchmodelxyz` gives an error text.
- [ ] **N7.2** `lib/planner/agent-options.js`: add `modelFault`.
- [ ] **N7.3** `lib/planner/command.js`: collect `known` the way `lib/commands/model.js` does (`ollamaModels()`, else
  `client.listModels()`, plus `runtime.availability.byModel`); check every `expandModel` result before the first
  `open`, in `cmdAgent` (`start`), `cmdMonitor` and `/planner` / `/review` (`grep -n "open(" lib/planner/command.js`).
  A remembered agent opened again (`revive`) is not checked.
- [ ] **N7.4** `/monitor nosuchmodelxyz` and `/agent nosuchmodelxyz` answer `not a model ... (/model list)` and `/agent list`
  stays empty; also tried with a `bridge:` model and a local one that must still open.

### N14. planner-patch-masked-text (M, asked by the `shish` session 2026-12-30)

The planner sees masked text (`<[email]>`, `[redacted]`), `runPatch` compares it with the real file and finds
nothing. Masking stays: the fix is local, nothing hidden is sent.

Rules: an exact match is tried first. Else lines are compared as `outbound.clean(line)`, and there has to be one
such place. Unchanged lines keep the file's real text. In an added line `[email]` becomes the file's address only
if the file has exactly one; an added `[redacted]` is refused, as are both in a new file (`WRITE_FILE`).

- [ ] **N14.1** `tests/test-planner-session.js`: a patch whose context and added lines hold `<[email]>`, on a
  ChangeLog with two headers, is applied with the real address; two different addresses: refused; added
  `[redacted]`: refused; a file that holds the literal `[email]` is patched as is (the first test fails now).
- [ ] **N14.2** `lib/planner/outbound.js`: `matchMasked(text, old, to)`, next to `clean`, pure, returning
  `{ text }` or `{ error }` by the rules above. A multi-line private key is not matched line by line: it fails.
- [ ] **N14.3** `lib/planner/session.js`, `runPatch`: use it where it says `"old" has to occur exactly once`, and
  check new-file content for the two placeholders.
- [ ] **N14.4** the same place, messages: `"old" is not in the file` or `occurs N times, add context`; with a
  placeholder in `old`, add that the text was masked before it was sent. Every message goes through `clean`.
- [ ] **N14.5** task anchors have the same fault: `checkAnchor` as called in `session.js` (`anchors.map`) compares
  with the real line. Match the cleaned line there too; a test with an anchor on an e-mail line.
- [ ] **N14.6** `lib/planner/protocol.js`, `primingText`: the priming says `must not: ... commit`, not that a check
  holding it is rejected (`check: commit is not permitted`). Say: a check must not hold `git commit`, `git push`
  or an install unless permitted. A test in `tests/test-planner-session.js`.
- [ ] **N14.7** a goal that asks for a commit without `may=commit`: one warning to the user at the start
  (`lib/planner/run.js`, where `permissions` is built), so the run does not end on it.

## Open right now

### Image generation and editing (Y23-Y29, from the review of 2026-12-30)

In this order; C13 (live checks), C14 (beside a turn) and C15 (quota guard) belong to it and stay below.

- [ ] **Y23** (H, S) picture requests reach the gateway (`doc/09_MODALITIES.md`): built and tested against a mock,
  waits for the live check.
  - [ ] **Y23.3** live check, ask before sending: one edit and one masked edit. Open: which mask pixels aihorde
    repaints (`-m` means the see-through ones)
- [ ] **Y24** (H, M) web: see results and send references. A route that serves a generated picture, shown in the
  transcript with download; attached pictures go with `/image`; attach, paste and drop whatever the chat model
  reads; `/image` in `web/commands.js`.
- [ ] **Y25** (H, M) web: on a result Edit this, Use as reference, Retry; then a mask painter (finger).
- [ ] **Y26** (H, M) web: `/image` form (model, references, size), running jobs with time and cancel, a gallery
  over `/image list` with versions.
- [ ] **Y27** (H, S-M each) TUI
  - [ ] **Y27.1** pick the model from a list with edit/mask; complete ids after `--model` and `/model image`
  - [ ] **Y27.2** edit an attached or pasted picture (today it is only a reference)
  - [ ] **Y27.3** `-e last` survives a restart
  - [ ] **Y27.4** inline preview with kitty or sixel where the terminal can
- [ ] **Y28** (H, S-M each) both
  - [ ] **Y28.1** size/aspect and variant count (the gateway takes `size`, `n` up to 4)
  - [ ] **Y28.2** say which model and provider served the picture, count usage
  - [ ] **Y28.3** refuse `-e`/`-m` before sending when the model cannot
  - [ ] **Y28.4** a history of prompt, model, inputs and output, gateway pictures too
- [ ] **Y29** (H, M) after C15: an image tool the chat model calls, and the result given back to it to judge.

- [ ] **Y22** `/report` follow-ups (the command is in: `lib/session/report.js`, `lib/commands/report.js`,
  `doc/26_REPORT.md`): a live `by=local` and `by=main` run (ollama did not answer on 2026-12-30, only the stubbed
  test ran); a report of a session that is not running; `msg:SELECTION` as a range.
- [ ] **Y21** capability probes from inside phalanx: `tools/modality-probe.js` with the saved dashboard login, and
  a probe from a slash command (`/model caps`, `/gateway media` are in).
- [x] **H13** the "Switch to which model?" selector: multi-select and pinning (`doc/22_MANUAL.md`, "The
  `/model next` picker"). `lib/tui/choose-dialog.js` (marks), `lib/tui/chat-repl.js` (`choose`),
  `lib/commands/model-skip.js` (`modelNext`). Postponed: the same in the `/model skip` chooser and in web clients.
- [ ] **I8** (in progress) select and edit the session context: `doc/24_CONTEXT-SELECTION.md`. Steps, in order, each
  tested, committed and installed:
  - [x] **I8.1** message ids and times; `/view msg:N`, `/copy msg:N`
  - [x] **I8.2** the specifier parser `lib/session/context-selector.js`, its word layer shared with `lib/gateway/selector.js`
  - [x] **I8.3** the commands: `/context`, `/clear`, `/compact` (selection only, one summary), `/export`, `/handoff`, `/say`;
    removal as tool-call pairs, shown first, `/undo` puts it back
  - [ ] **I8.4** the context pane: mouse and Alt-Up/Down (Shift: range), toggle key, search, time filter, writes the specifier
- [ ] **H9** transcript scrollbar and clickable messages
  - [x] **H9.1** 2026-12-30: transcript scrollbar; click a panel or message to view it
  - [ ] **H9.2** compact tool-call lines are clickable too (today only their result line)
- [ ] **Y15** selectors as one concept (`lib/selector.js`, `lib/selector/`): design in `doc/25_SELECTORS.md`, **waiting for
  approval**, nothing to be built before it.
- [ ] **H10** model selector follow-up: tab completion does not offer `+cap -cap` words or provider lists.
- [ ] **N8** tests failing on a clean HEAD (2026-12-30): `test-check-scopes` (lib/agent/turn.js:95 `reasoning`),
  `test-planner-remember` and `test-theme-sample` (NET_RAW_IN, NET_RAW_OUT missing).

- [ ] **K5** shared chat-bridge runit service: installed disabled (2026-12-28). Open:
  enable it when the user says so, then check the display and Chrome access.

- [ ] **N9** (in progress, fix asked of the `qjs-lws-2` session) `USER ... TX n bytes` traces on the TUI from the control socket's
  `Bun.listen`. After it is installed: run a `Bun.listen` script, check no RX/TX line, `/restart` the sessions.
- [ ] **A6** (postponed, waits for the user) resend `/brief from scratchpad/brief-agent-brief-handoff-input.md` to the `phalanx`
  session (it was cancelled); `/brief from` reads only the doc files it names, not the sources.
- [ ] **L8** (in progress) lfm3 scenarios (also run all eight with `--repeat 5`, with and without `--think`), `doc/19_LOCAL_SCENARIOS.md`: `tools/scenario-bench.js` (recon, shell, edit).
  Then run it on lfm3 when no other client holds the model and the load is low
- [ ] **Y16** (proposed, waits for the user) `replace_declaration(path, name, text)` harness tool, JS first, in `lib/`
- [ ] **N10** (waiting for evidence) BUGS batch 2026-12-28, one commit each, in this order:
  - [x] **N10.1** `shells-pane-tail-stops` (83cfda5)
  - [ ] **N10.2** `ui-stalls-in-pane-and-model-lists`: `tools/perf-stalls.js` runs (24 h or 20 slices, pid in `~/.cache/phalanx/perf-stalls/pid`); read its `*.txt`, then fix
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
  - [x] **H11.1** `lib/commands/form-line.js` (`readForm`/`writeForm` over one field table), `tests/test-form-line.js`
  - [x] **H11.2** modal and docked TUI views (`lib/tui/form-view.js`), web view (`web/command-form.js`)
  - tried 2026-12-27 in a TUI with the installed `qjsm`: the `/config ?` dialog saves; the `/brief`, `/handoff`,
    `/agent` forms open; `/agent` run with Enter; docked `/handoff` (Ctrl-X f) edits the line. The web forms are not
    tried
  - [ ] **H11.3** the user's own look, in the terminal and the web console
- [ ] **K8** chat-bridge file blocks (`qjs-lws/examples/chat-bridge`, asked 2026-12-27, DeepSeek first)
  - `WRITE_FILE:` and `PATCH_FILE:` code blocks become `write_file` / `edit_file` calls; its README, "File blocks"
  - [x] **K8.1** parser, preamble, tests, fake-site suite, live DeepSeek check (321 lines identical, two hunks applied),
    streaming with tools (no block text leaks)
  - [x] **K8.2** phalanx planner (sends no `tools`, reads the blocks itself: `lib/planner/file-blocks.js`), checked
    live with DeepSeek
  - [x] **K8.3** committed in qjs-lws (`bee1cd4`)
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
  - [x] **Y18.1** done 2026-12-26: `lib/planner/` pure parts (`/agent` options and parser, anchor check, reply fitting)
  - [x] **Y18.2** done: `lib/planner/recon.js` (file, grep, outline, imports, heads, list, path gate); `condense` runs on the
     worker (`session.js`)
     - reuse: `lib/project/project-brief.js` `listFiles`, `lib/agent/bounded-prompt.js`, `tandem-loop.js`,
       `lib/agent/watch.js` `makeWatch`
  - [x] **Y18.3** done 2026-12-26: headless loop (open, recon, task, check, report, redo), tested with scripted stubs
  - [x] **Y18.4** done 2026-12-26: `/planner`, `/agent`, help, completion, README; tested in the TUI and over the control socket
  - [x] **Y18.5** done 2026-12-26: explore, probe, patch, reviewer corrections, several tasks, worker permissions; live runs with
     DeepSeek and Gemini web chats and an agnes-2.5-flash worker (`HANDOFF-web-planner.md`)
     - not built: status and context panes, `/context agent-1`, watch and goal typed in the browser, resume of a web
       chat after a restart
  - [ ] **Y18.6** real chat-bridge: contract agreed 2026-12-26 (`~/Sources/qjs-lws/examples/chat-bridge/doc/PLANNER.md`),
     `qjs-lws-2` is building it: watch, delete, `/v1/limits`, errors, fake page. phalanx side: send
     `model=SITE`, never fail over on 429, store the watch cursor after handling (watch with `keepAlive:false`)
     - browser choice (only its own Chrome profile, next free port) handed to `qjs-lws-2`; check whether
       `lib/gateway/bridge-process.js` passes a CDP port
  - [ ] **Y18.7** WebUI and TUI option dialogs: `/model`, `/agent`, `/config`, `/brief`, `/handoff` (proposed: `/limits`,
     `/delegate`, `/tandem`); make the `OPTIONS` table shape of `agent-options.js` general per command
  - decided 2026-12-26: `patch`, `probe`, `ask_planner` are in; agents drive or watch only main; mixed log, status
    pane above sub-agents, context pane with turns loaded, `/context` for an agent; close never deletes a chat
  - the user has not tried it yet
  - decided: the report after a task is sent by itself in auto mode, answered `ACCEPT` or `REDO`
  - open: rest of step 6 (lessons, resume, after a crash), a per-project never-send file list

- [ ] **Y19** web planner UX walkthrough (in progress, `doc/web-planner-ux.md`): step by step, testable end to end.
  Done: 1 open and prime, 2 goal, 3 exploration round. 4 task and permissions, 5 run and observer. Open: 6 report, close, resume. Also written: the general `/agent` command, options and dialog.
  Also open: maximum message size per site; chat-bridge needs a chat watch and a site delete. Nothing built.

- [ ] **Y20** web planner helper (designed, nothing built): a planner model, kept as sub-agent `agent-N` (web chat
  through chat-bridge, ollama or freellm, or a peer session), recons and plans; the primary model executes.
  `doc/web-planner-design.md`, requirements in `doc/web-planner-requirements.txt`. Includes keeping sub-agents alive
  (`spawn_agent` drops the conversation today). Build order is in the doc; first: `/export tools` and
  `/handoff for=planner`. Bridge work, handed to session `qjs-lws-2` on 2026-12-25 (spec: the design's "web chat is bound" and "Failures" sections), in the qjs-lws checkout (`examples/chat-bridge/`): reopen and verify a
  recorded chat, never replay a bound one, wire `chats.js` into `serve`, pin, gemini rename, and find out why
  `chats.json` records have no id or title (the user sees a new chat every time).
  Also handed over: `GET /v1/chats?model=`, then `/v1/conversations` over the cached records.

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

## Session analysis (2026-12-24; `doc/session-analysis.md`)

Findings, metrics and the full tables are in the document; the ids below are its ids.

- [ ] **R10** session-analysis M6, M7, M8, C4, C5 (H, S-M, P1): `for_each` redirect, edit recovery, finished task files, task budget,
  auto continue (`/ledger`, D3, is done).
- [ ] **R11** session-analysis M9, M10, C6, C7, C8, D4-D6, L2, L3 (P2): see the document.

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
- [ ] **Y14** web image upload (U, S): `/queue list` mid-turn works in the TUI (checked 2026-12-24), the web Monitor panel needs a browser; `/model OTHER` mid-turn
  answers from the image. Postponed: audio upload, a page-wide drop zone.

## P3. Live checks that need a real session or a model

- [ ] **R1** rest (U/H, S): one Ctrl-C (hard cancel) while a command runs; `for_each` stopping at the first miss, `build` in a usage row (need a model that calls them).
- [ ] **R2** (H, S) triage items of 2026-12-09 measured live: near-miss names, read-only streak hint, bare `continue`, capacity wait.
- [ ] **R3** (U/H, S) `/split net` while a reply streams (flicker; panel frame vs wrapped text in `/view` panels).
- [ ] **R5** (U, S) project exploration judged on more projects: read `CMakeLists.txt`/`README.md` first, never cut root files.
- [ ] **R6** (with R7) (H, S) `/events lag` stalls of 2.27 s every 6.5 s and `writeQuota` rows of 300-980 ms (`perf record -g -p PID`);
  `/split status` spawns `ss` every 3 s (byte counters on LWSSocket, qjs-lws side).
- [ ] **Y10** background shells (U/H, S): the Down panel and the `/exit` prompt work (checked 2026-12-24).
  Open: output tee lost after "Move to background and exit" in harness mode; foreground jobs keep no log; no web jobs
  view; `/restart` kills the shells (carry them over the re-exec).
- [ ] **Y13** model sweep batch 1 (U/H, M, INCOMPLETE; `doc/06_MODEL-SWEEP-2026-12-18.md`): only qwen3.8-27b measured. Start with
  `--no-failover` (or after P1.2): gemini-flash, agnes-2.5-flash, nemotron-3-ultra-550b-a55b, qwen3.8-flash,
  gemini-3.1-flash-lite, then both Gemini models; T1 and T2 per model, answer prompts with `phalanx-ctl reply ID "Yes, this
  edit"`, read each row's `models`, not `requested`; update the report. No limit/rating/breaker changes.
  Check whether other boot modules destructure `runtime` at load time (the `prefillHook` class of bug).
- [ ] **C14** (U/H, S) `/image` waits behind a running turn: run it beside one like the other instant commands
  (`lib/tui/instant-commands.js`; the job events are there). Not asked for yet.
- [ ] **C15** (U/H, S) no quota guard on `/image` through `phalanx-ctl`: a limit per session, or an approval. Not
  asked for yet.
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
  - [ ] **H12.2** `gradientRule` once per width
  - [ ] **H12.3** `scrollBy`: do not filter the whole history per event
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
- [ ] **Y4** remote prompts in their own pane (ask before building); **UX rework** (`doc/02_UX-REWORK.md`): per-key breakdown and
  next likely model in the Status pane, token ledger, waste detection, quota calendar; the user answers section 5 first.
- [ ] **A3** rest keep or move `harness.mp4` (2.5 MB); decide on `qwen2.5-coder.json`.

## P9. Structure and tooling

- [ ] **J12** `repl.js` migration is done (`repl.js` 113 lines). Open: split `lib/session/state.js`, `lib/agent/state.js`,
  `lib/gateway/state.js` by owner; the import cycles with `lib/tui/session-ui.js`.
- [ ] **J13** split the 3 biggest files (plan of 2026-12-28, nothing moved yet). Targets: tool-requests.js ~250 lines
  (now 1159), tui.js ~450 (1360), chat-repl.js ~650 (1908). One commit per step, its tests green before the next.
  - [ ] **J13.1** tools: fix `extract-js-crashes-on-constructor` (`BUGS`). `move-function.js` does not re-export: after each
    move repoint the importers, tests included (`grep -rn "tool-requests.js" lib tests`); no facade `export from`.
  - `lib/agent/tool-requests.js` (move-function, `--dry` first, then `--move`, reviewed picks into
    `tools/dest-map.json`; the destinations extract-js proposes for it are mostly wrong, give them by hand):
    - [ ] **J13.2** `tool-schemas.js`: READ_FILE_BOUNDED, TOOLS, DONE_TOOL, withDoneTool, unboundedTools (~300)
    - [ ] **J13.3** `file-edit.js`: writablePath, journal, writeCount, writeFile, nearLines, snippet, anchorLines, insertAbove,
      nearDuplicates, editFile, editFileMany (~260); writeCount stays with writeFile (live binding, tool-loop.js)
    - [ ] **J13.4** `tool-read.js`: listFiles, isListable, resolveBase, normalizePath, readRanges + liveRead, covered,
      nearEntries, inSubdirs, looksLikeTranscript, readFile (~220)
    - [ ] **J13.5** clipMiddle, clipLines, capLines, TIMEOUT_HINT to `command-output.js`; then cut the run_command and grep
      branches out of runTool (191 lines) with `extract-js --list-branches` / `--split-branch`, or by hand
  - `lib/tui/tui.js` (class methods: the tools do not move them). Each block becomes a class that owns its
    #fields and gets the Tui as host (`live()`, `write()`); Tui keeps one-line delegates and getters, so callers
    and tests stay. No prototype mixins: they cannot reach `#` fields.
    - [ ] **J13.6** `ansi.js`: CSI constants, goto, expandTabs, clip (move-function)
    - [ ] **J13.7** `tui-pane.js`: paneWidthFor .. #paintOverlay (lines 232-481, ~250)
    - [ ] **J13.8** `transcript.js`: history arrays, write (155 lines), panels, shown lines, scrollBy, #drawHistory
      (~420; if over 500, panels go to `panels.js`)
    - [ ] **J13.9** `tui-status.js`: rule, progress, activity, status line, input area (896-1256, ~200)
  - `lib/tui/chat-repl.js` (same pattern; overrides of REPL methods stay as delegates). Easiest first:
    - [ ] **J13.10** queue (369-450, pendingText) into `prompt-queue.js`
    - [ ] **J13.11** shells (1387-1425) into `shells-pane.js`, forms dock (1279-1375) into `form-view.js`
    - [ ] **J13.12** menu and event debug (463-555) into `menu.js`, `event-debug.js`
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
