# phalanx architecture

What an implementor must know to change phalanx without breaking it. Every
claim names the source file and the function or class it lives in. Line numbers
(`≈NNNN`) are hints that were true on 2026-11-25; the names are the reference,
use `grep -n` when a line has moved.

Companion documents: `doc/22_MANUAL.md` (user manual, every command and option),
`TODO.md` (open work only), `doc/18_PLAN.md` (the same work split into coarse tasks with steps and order), `BUGS` (open defects), `doc/16_HEALTH-EXPERIMENTS.md` (model health data, the fixes made from it and
what is left), `doc/10_GATEWAY-PROPOSALS.md` (changes wanted in freellmapi),
`reference/`
(QuickJS binding reference given to models that write bindings).

Contents

1. What it is
2. Runtime and process model
3. Layers at a glance
4. Source map (every file)
5. `repl.js` anatomy
6. Startup sequence
7. The life of a prompt (turn lifecycle)
8. Model clients
9. Tools the model can call
10. Failover: what happens when a request fails
11. The gateway subsystem
12. Availability, rating, exploration (choosing models)
13. Standby, takeover, handoff, compaction
14. Proxy and IP handling
15. The terminal UI
16. Commands: how they are wired, how to add one
17. Control socket, peers, delegation
18. Persistence: every file the program writes
19. Self-edit and restart
20. Tests and verification
21. Conventions and invariants
22. Gotchas that have bitten before
23. Glossary

---

## 1. What it is

A Claude-Code-style coding agent in the terminal, written in JavaScript for
`qjsm` (the QuickJS runtime of `qjs-modules`), talking over HTTP/WebSocket
through this repository's own `lws.so` (libwebsockets bindings). One process,
one conversation, one event loop. It drives:

- a local **Ollama** (`lib/clients/ollama-client.js`),
- **Gemini** (`lib/clients/gemini-client.js`),
- any **OpenAI-compatible** endpoint (`lib/clients/openai-client.js`), in practice a
  **freellmapi gateway** (an OpenAI-compatible router over dozens of free
  providers, `~/Sources/freellmapi`) or a **chat-bridge** (`examples/chat-bridge`,
  free chat web sites behind an OpenAI API, started by `lib/gateway/bridge-process.js`).

Most of the code is not the chat loop but the machinery around a *free-tier
gateway*: knowing which of ~600 models can answer now, how good they are,
what limits them, and switching between them without the user noticing.

Entry points: `repl.js` (`main()`), `ctl.js` (`phalanx-ctl`, a separate
program that talks to a running session over its control socket).

## 2. Runtime and process model

- **One QuickJS runtime, one thread.** Everything is `async`/`await` on the
  qjsm event loop (`os.setTimeout`, `os.setReadHandler`, lws service ticks).
  There are no workers: `lws.so` keeps class prototypes in statics, a second
  runtime loading it breaks the first (`BUGS` entry `lws-statics-not-multi-runtime`;
  `lib/gateway/exploration.js` header repeats the rule). "Background" work (the
  exploration, the standby probe, gateway refreshes) is just promises that
  interleave with the foreground on the same loop.
- **Event loop and lws.** `lws.so` is built with `USE_EPOLL`: one
  `epoll_readable` read handler per `LWSContext`, `lws_service_fd` called from
  the epoll drain, plus a 250 ms service tick (`lws-context.c`). An epoll
  stall was suspected once and measured not to be the cause of sluggishness
  (see §22); the real costs were JS-side (rating code, `terminal.js` width
  functions).
- **Never block the loop.** Anything that takes more than ~50 ms in a key
  handler or timer makes the TUI feel dead. Shell commands go through
  `lib/run-command.js` (`runCommand`, async, uses `shish -c` when it is on PATH, else `sh -c`; `PHALANX_SHELL=sh` forces another shell).
  Synchronous work is only for small files (`std.loadFile`, `writeConfigFile`).

- **Finding a stall (2026-11-25, `lib/lag.js`).** Two instruments, always on, no option.
  `startLagWatch()` is a 100 ms timer that measures how late it fires; a lag of 150 ms or
  more is one `lag` event (`/events lag`, verbose view) and one line of
  `~/.cache/phalanx/lag.jsonl` (`at`, `lagMs`, `phase`, the slow sections that ended
  inside the stall). `timed(name, fn)` wraps a synchronous section that may be heavy
  (`getFilteredModels`, `likelyModels`, `statusLines`, `paneLines`, the compute part of
  `loadAvailability`, `reportChanges`, `saveQuota`); a section of 100 ms or more is a `lag`
  event naming it and its duration. The watch says *that* and *when* the loop was
  blocked, the sections say *where*; a stall with no slow section was spent in code that is
  not wrapped yet (add a `timed`) or in a blocking syscall (strace). Cost: ten wake-ups a second.
- **Native modules used**: `lws.so` (via `lib/lws/*` wrappers `fetch`-like
  `httpClient` protocol adapter, `lib/lws/protocols.js`), `terminal` (qjs-modules
  `lib/terminal*`: the facade `terminal` and the parts `terminal/style`, `screen`, `widgets`,
  `scrollview`, `capabilities`, `keys`, `lineeditor`, `core`: `ScrollView`, `Region`,
  `truncate`, `wrap`, `stringWidth`, `ttyWrite`, `windowSize`, `panel`, `meter`, ...), `repl` (qjs-modules readline
  `REPL` base class), `sockets` (`TCPSocket`, `Socket`, `SockAddr`, used for the
  control socket, Tor control port, CDP), `textcode`, `os`, `std`, `fs`.
- **Module path.** `qjsm` finds native modules through `QUICKJS_MODULE_PATH`
  (separator `;` on this build). A path override must list every directory
  needed (`lws.so` lives in `build/<triplet>`), otherwise unrelated tests fail
  with "could not load module filename 'lws.so'".

## 3. Layers at a glance

```
 ctl.js ──────────────► lib/agent/control-socket.js            external controllers (Claude Code, scripts)
                                 │
 ┌───────────────────────────────▼──────────────────────────────────────────┐
 │ repl.js  main()  — wiring, commands, turn loop, hooks, background workers │
 └─┬───────────┬──────────────┬──────────────┬─────────────┬────────────────┘
   │           │              │              │             │
   ▼           ▼              ▼              ▼             ▼
 UI          Turn engine    Model choice   Gateway       Persistence
 tui.js      runToolLoop    availability   freellm.js    persist.js
 chat-repl   chatRound      rating         ip-fix        session-*.js
 look.js     tool-requests  exploration    proxy-probe   config.js
 pager.js    handoff        standby        net-activity  events.js
 net-pane    turn-repair    takeover
 usage-stats failover       diagnose
             provider-fallback
                  │
                  ▼
        clients: openai-client / ollama-client / gemini-client  ──►  lws.so (HTTP)
```

Dependency rule: `lib/**/*.js` never import `repl.js`. State that `lib` modules
need from `repl.js` is injected (`setRater`, `setNamer`, `setSink`, callbacks
passed to `Exploration.run`, the `*Hook` objects below). `repl.js` is the only
place that knows about all subsystems.

qjs-lws rule (decided 2026-12-10): `lib/` and `tools/` import qjs-lws by its
installed module name (`lws/context.js`, `logger.js`, `fetch.js`), never by
a source-tree path (`../../../quickjs/qjs-lws/lib/...`). qjsm finds them in
`/usr/local/lib/quickjs`, so a script runs the same in-tree and installed.

## 4. Source map (every file)

### Layout of `lib/` (decided 2026-11-26)

`lib/` has a flat base and seven directories. A file imported by files of several groups is base; a file that
belongs to one area goes into that area's directory (the import graph showed 42 of the 76 files used by `repl.js`
alone, and 12 shared by 5 to 9 files).

| Directory | Holds |
|---|---|
| `lib/` (base, flat) | what every area uses and that knows no area: `config`, `paths`, `match`, `look`, `ansi`, `palette`, `lag`, `events`, `run-command` |
| `lib/data/` | pure data models, importing nothing of phalanx: `message`, `conversation` (held by `Agent`), `model` (extended by `lib/gateway/model.js`; `doc/32_MESSAGE.md`) |
| `lib/clients/` | the model clients and what sits directly on a wire: `ollama-client`, `openai-client`, `gemini-client`, `provider-fallback`, `text-tool-calls`, `trace-chat`, `pricing` |
| `lib/gateway/` | the gateway, availability, rating, exploration, key and probe handling, the proxy and address checks |
| `lib/failover/` | what happens when a request fails or a model is replaced: `failover`, `fallback-trail`, `hop-line`, `standby`, `takeover`, `handoff`, `turn-repair` |
| `lib/tui/` | everything drawn: `tui`, `chat-repl`, `pager`, `markdown`, `rawcolor`, panes, transcript text |
| `lib/project/` | the project's files: file blocks, exchange and references, sent files, the brief, imports, binding context, resources |
| `lib/session/` | what a session keeps and counts: the cache, log, name, store, `persist`, usage and its statistics and baseline |
| `lib/agent/` | the turn's tools and helpers: `tool-requests`, `tool-read`, `file-edit`, `command-output`, `modes`, `skills`, `delegates`, `harness-error`, `diagnose`, and the control socket with `peer`; `harness-command`: the main model's tool for `/agent`, `/say`, `/review`, `/planner`, `/monitor` (decided 2027-01-01, user): the user agrees to each line, which is queued as if typed |

Rules: a new file starts in the directory of the one area that uses it; when a second area imports it, it moves
to the base. Imports between the directories are allowed; a cycle between two directories is a reason to move the
shared part to the base. Tests stay flat in `tests/`. Moves are done with
`move-modules -g -X -m MAP -r .` (tool-registry), never by hand; install rule, `smoke.sh` and `check-names.cjs` find
`lib/` files recursively.

**Install layout (decided 2026-12-09).** `bin/phalanx`, `bin/phalanx-ctl`; the library in `<prefix>/lib/phalanx/`
(`PHALANX_LIBDIR`); `BUILD_ID`, `web/`, `triage.js` in `<prefix>/share/phalanx/`. cmake writes the scripts with
`'./lib/x.js'` as `'../lib/phalanx/x.js'` (relative to `bin/`), so the library is found whatever the prefix. The
restart snapshot of an installed copy keeps that shape: `snap/bin/phalanx`, `snap/lib/phalanx/`. It assumes the default
`lib/phalanx` next to `bin/`. An older install left `bin/lib/` behind: remove it by hand.

### Entry points

| File | What |
|---|---|
| `repl.js` | The program. ~5500 lines: arg parsing, prompts, the turn engine, all slash commands, all background wiring. §5. |
| `ctl.js` | `phalanx-ctl`: `list`, `send`, `watch`, `monitor`, `steer`, `cancel`, `restart`, `ping` against a session's control socket. |
| `usage-baseline.js` | `qjsm usage-baseline.js [--days N] [--origin URL] [--json]`: the health numbers of `usage.jsonl` (over `lib/session/usage-baseline.js`). |
| `check-names.cjs` | `node --expose-internals check-names.cjs repl.js $(find lib -name '*.js')`: names used but not declared, and doubly declared names (§22). |
| `check-scopes.cjs` | `node --expose-internals check-scopes.cjs repl.js ctl.js $(find lib tools -name '*.js')`: a name used outside the scope that declares it (the flat check-names misses it: a move out of `repl.js` that leaves a name behind crashes at run time, e.g. `rest` in `statusPane`). `tests/test-check-scopes.js` runs it, so the test loop fails on it. |
| `smoke.sh` | Restart gate and quick check: imports every `lib/**/*.js`, runs a few tests, starts the REPL in a pty and sends 8 commands. §19–20. |

### Model clients (`lib/clients/*-client.js`)

| File | Class | Notes |
|---|---|---|
| `lib/clients/openai-client.js` | `OpenAIClient`, `OpenAIError`, `parseUsage` | The main client. `chat()`/`chatStream()`, per-request metadata `meta` (route, tokens, headers), `onPhase`/`onMeta` hooks, `listModels()`, `abort()`, `extraHeaders`. Reads freellmapi headers `X-Routed-Via`, `X-Fallback-Trail`, `X-Fallback-Detail`, `X-Fallback-Attempts`, `X-Freellm-*` in `#headerMeta`. |
| `lib/clients/ollama-client.js` | `OllamaClient` | `/api/chat` directly on lws; thinking modes (`--think`). |
| `lib/clients/gemini-client.js` | `GeminiClient` | `generateContent`/`streamGenerateContent`. |
| `lib/clients/trace-chat.js` | `traceChat` | Wraps a client's `chat` to watch a call it does not own (used by `NetActivity.wrap` for clients without `onPhase`). |
| `lib/count-arg.js` | `parseCount`, `parseAmount`, `isCount`: every number typed as a command argument goes through them (`64k` = 65536, `M` = 1024 * 1024; decided 2026-12-24). |
| `lib/agent/tool-mode.js` | `toolMode`, `gradeOf`, `emulatedMessages`, `chatMessages` | Native, emulated (`<tool_call>` text) or no tools per model; `/tools`; see `doc/05_TOOL-MODES.md`. |
| `lib/clients/text-tool-calls.js` | `extractTextToolCalls`, `aliasToolCall`, `unwrapArgs`, `stripCallTags` | Tool calls a model wrote as text (XML, DSML, JSON) turned into structured ones; native ones cleaned. |

**A reply with no text is a reply** (decided 2026-12-27). A client returns it
with `meta.finish`, `meta.usage` and `reasoning`; it does not throw or drop
them. `lib/clients/empty-reply.js` says why in one line, and each caller acts:

| Caller | On an empty reply |
|---|---|
| turn loop (`tool-loop.js`) | not added to the conversation; nudged twice, then the turn stops with the reason |
| one-shot calls (`/brief`, `/handoff`, explore) | asked once more (Ollama: with the answer begun, if it thought, hit the cap or spent tokens), then `EmptyReplyError` |
| `/brief` condense step | after that, the text is cut to size instead (not cached) |
| planner, takeover, supervisor | the reason is in the error or the decline line |

Thinking is shown, never used as the answer. An Ollama reply cut off by a full
window still throws; the error carries thinking and token counts.

### Turn engine

| File | Exports / role |
|---|---|
| `lib/agent/tool-requests.js` | `executeTool` (tool execution). |
| `lib/agent/tool-schemas.js` | `TOOLS` (schemas), `DONE_TOOL`, `withDoneTool`, `unboundedTools`, `READ_FILE_BOUNDED`. |
| `lib/agent/command-output.js` | cutting tool output: `clipMiddle`, `clipLines`, `capLines`, `TIMEOUT_HINT`. |
| `lib/agent/tool-read.js` | reading and listing: `readFile`, `listFiles`, path resolution, read dedupe (`forgetReads`), `nearEntries`. |
| `lib/agent/replace-declaration.js` | `replace_declaration`: one JavaScript declaration by name, parsed with meriyah (doc/34). |
| `lib/agent/file-edit.js` | writing files: path guard, edits, `writeCount`, `journalPaths`/`undoJournal`/`resetJournal` (`/undo`). |
| `lib/agent/task-budget.js` | requests and tokens of a task over its turns; when to ask before going on. |
| `lib/agent/edit-recovery.js` | what a failed edit call is answered with: the one near block of the file, the file read last. |
| `lib/agent/limits.js` | `LIMITS` (every loop limit and detector: default, group, text), `limitOf`/`limitsFor` (layers cli > session > profile > settings > default; 0 = off for detectors), `setSessionLimit`, `hits`. `/limits` is `lib/commands/limits.js`. |
| `lib/agent/modes.js` | `MODES` (`plan auto manual edits`), `needsApproval`, `toolAllowed`, `nextMode`, `PLAN_NOTE`, `describeWrite`. |
| `lib/failover/cause-of-status.js` | `causeOfStatus`, `isTransientCause`: what the HTTP status and error code say about a failure. |
| `lib/failover/continuation.js` | `withContinuation`, `shouldAskAgain`, `isCutConnection`, `CONTINUE_PROMPT`: a reply cut off mid-stream continues. |
| `lib/failover/gateway-errors.js` | `isUpstreamFailure`, `isExhaustedError`: the text tests that decide a retry, shared by the pinned and the auto paths (moved from `repl.js`). |
| `lib/tui/choose-dialog.js` | `dialogKey`, `visibleOptions`, `scrollWindow`, `pickAnswer`: the key handling of `ChatREPL#choose()` without the terminal. |
| `lib/failover/turn-repair.js` | `repairTurn(messages, turnMsg, {sideEffects, reason})`: what to keep of a failed turn. |
| `lib/failover/handoff.js` | `buildHandoff`, `summarize`, `digest`, `splitTurns`, `clipToolResults`, `buildKnowledge`, `HANDOFF_MODEL`: compacted conversation for a model switch or `/compact`. |
| `lib/failover/failover.js` | `Failover`, `failoverNote`, `skipNote`: client-side failover for a **pinned chat-bridge site** only. |
| `lib/clients/provider-fallback.js` | `ProviderFallback`, `classify`, `isGone`, `shortReason`, `resetMs`: the cool-down of a limit follows Retry-After or "Soonest cooldown reset ~3m" (30 s to 60 min, 5 min without a time); when the *endpoint* refuses (401/403, outage), cool the route down and go to the next provider, finally local Ollama. |
| `lib/failover/fallback-trail.js` | `parseTrail`, `spentModels`, `trailText`, `TRAIL_SKIP_MS`: reads the gateway's `X-Fallback-Trail` (the hops that ran out before an answer). |
| `lib/gateway/skips.js` | `releaseRecovered`: a self-set skip ends early when a fresh availability says the model is usable again. |
| `lib/gateway/routing-health.js` | `routingHealth`: the one-line "gateway running dry" status. |
| `lib/gateway/latency.js` | `recordLatency`, `isDegraded`, `latencyReport`. |
| `lib/attach/attachments.js`, `lib/attach/clipboard.js` | attachments on a user message: labels, store, per-wire parts; clipboard/file reading (Ctrl-V, pasted path). |
| `lib/gateway/capabilities.js` | the capability tags and where they come from (`learnCaps`, `capsList`, `capsOk`). |
| `lib/gateway/media-view.js` | `/gateway media`: the media models as text. |
| `lib/selector/model.js` | `ModelSelector`: pure base class for model selection grammar (`doc/25_SELECTORS.md`); scopes=providers, items=names/masks, filters=+cap/-cap. |
| `lib/gateway/selector.js` | `GatewaySelector extends ModelSelector`: fills ctx/env from runtime; `parseSelector`, `matchesSelector`, `formatSelector` (`doc/15_DESIGNATORS.md`); `lib/commands/selector-build.js` is its dialog. |
| `lib/gateway/modalities.js` | which models take images/audio: dashboard `supportsVision`, speech lists, probe; cache `modalities.json` (`doc/09_MODALITIES.md`). |

### Model choice (gateway intelligence)

| File | Exports / role |
|---|---|
| `lib/gateway/availability.js` | `loadAvailability`, `reportChanges`, `noteIpChange`, `limitsText`, `limitedText`, `kindsText`, `backText`, `backShort`, `untilText`, `spanText`, `recordLocalFailure`, learned cooldowns (`saveCooldowns`/`loadCooldowns`), `groupId`. §12. |
| `lib/agent/tandem-loop.js`, `tandem-run.js` | `runTandem`: planner prompt, worker in a fresh conversation, verdict, next, with its bounds; `/tandem run GOAL` wires it to the session. |
| `lib/agent/lessons.js` | `lessonStore(model)`: the reviewer's lessons per worker model, `~/.cache/phalanx/lessons.json`. |
| `lib/tui/role-block.js` | `roleLines`: the tandem roles and their state in the Status pane (`runtime.roleState`). |
| `lib/agent/hallucination.js` | `unbacked`: what a worker report claims and its round log does not show. |
| `lib/agent/watch.js` | `makeWatch`: the reviewer's control over one worker run, passed to `runToolLoop` as `opts.watch` (doc/19_TANDEM-TRIAD.md, "The tight loop"). |
| `lib/agent/tandem.js`, `lib/agent/bounded-prompt.js` | `parseRoles`, `tandemShape` (one worker always; solo/supervisor/architect/triad); the architect's bounded-prompt JSON: `parseBoundedPrompt`, `validateBoundedPrompt`, `renderBoundedPrompt`. `/tandem`. Design: `doc/19_TANDEM-TRIAD.md`. |
| `lib/extract/` | the tolerant parser for pasted and model text (`doc/35_EXTRACT.md`): `parts` (ordered calls, files, patches, scripts), `call-shapes`, `loose-json`; pure |
| `lib/apply/` | `/apply` (`doc/33_APPLY.md`): `apply-block` (pure: the `handoff` block, status.md, record edits), `apply-run` (the git and test steps), `paste-calls` (a paste as tool calls; scripts through shish's `dryrun.js`); wired by `lib/commands/apply.js`. Not `lib/handoff/`: `.gitignore` ignores `handoff/`. |
| `lib/agent/shell-approval.js` | the question before an agent's shell script: dry run through shish's `dryrun.js`, verdict, ALWAYS answers per sender (`doc/38_AGENT-SYNC.md`). Anything the dry run cannot vouch for is not read-only. |
| `lib/planner/` | web planner (`doc/web-planner-ux.md`): `command` (`/planner`, `/agent`), `remember` (model and options per agent id, in the session), `monitor` (what a monitoring planner is sent and what becomes of its answer), `run` (wires client, worker, approvals), `session` (the loop), `goal-files` (the `@FILE`s a goal names), `protocol` (opening message, replies), `file-blocks` (WRITE_FILE:/PATCH_FILE: code blocks in a reply; same shapes as chat-bridge's `fileBlocks` in its `tool-calls.js`), `missed-replies` (the replies read back from chat-bridge's watch journal), `activity` (what an agent is doing and last said, the popup's pane), `bridge-limits` (the site's message size), `site-chat` (delete a chat on the site), `primed` (a chat that has the planner's rules is not sent them again, unless they name another or no project directory: then the rules, files and directories go again; another scratchpad alone sends the directory rules), `recon` and `outbound` (the only way text reaches the planner; a line range too long for the message is cut after a whole line, not turned into an outline; a file git ignores is not listed or searched, only `READ: file` with its exact path reads it, never a secret, `.git/` or never-send one), `sync` (how far an agent has seen the session, `doc/38_AGENT-SYNC.md`), `shell-recon` (which `sh` block of a reply may run), `repo-changes` (diff and commit in the repo each file is in, submodules included; `test-repo-changes.js`), `agent-options`, `anchors`, `fit-reply`, `pane` (the planner block of the status pane; the `cb-` chat name is chat-bridge's `x-chat-bridge-chat-name` reply header), `block` and `block-ink` (planner input and output in the transcript, in a black box, border and title background in the agent's colour, highlighted: markdown, JSON after `REPLY FORMAT`, diff after `PATCH_FILE`; a panel, so a width change draws it again; `colorAgents` leaves names alone on a background), `chat-target` (`chat=URL|TITLE`, taking over a chat; `tests/e2e/planner-takeover.sh` runs it against the real bridge). Option dialogs: `lib/tui/option-dialog.js` (over `choose()`/`ask()`, so the web page shows them too) and `lib/commands/dialogs.js`; tests `test-planner.js`, `test-planner-session.js`, `test-web-planner-e2e.js`, scripted stubs in `tests/e2e/` |
| `/review` | decided 2026-12-28: the reviewer gets condensed turns, checks and the diff of the files the session wrote (or those named), and approves with a `commit` call; the harness commits, not the model. The diff goes whole or not at all, and a file that changes during the review stops the commit: nothing unseen is committed. A bare `/review` opens a form for what goes in (`history=`, `include=`, `files=`, `note=`, `mode=`, `max-chars=`); the diff is always in. Decided 2026-12-29: `include=reasoning` is opt-in, the newest reply goes whole; reasoning is kept as `reasoning` on the assistant message (the clients send only the fields they know). Decided 2027-01-01: not approved, the reviewer names one task per gap; `plan=ask|yes|no` leads to a planner round that explores and closes them, `tasks=NAME` writes them to `handoff/NAME/`; `mode=auto` asks nothing, so it starts no round unasked. `lib/planner/review-report.js`, `review-options.js`, `review-tasks.js`, `test-review.js`.; decided 2027-01-01 (user): the verdict is structured text in one fenced block, `VERDICT:`, one `## GAP n:` per gap with `severity: must|minor`, `files:`, `check:`, and `COMMIT:` when approved (`lib/planner/review-reply.js`). A code block, because chat pages render markdown away. `must` blocks and becomes a task, `minor` is only listed; lookups stay JSON `calls`, and the old `commit`/`gaps` calls are still read; decided 2027-01-01 (user): the reviewer is done with its reply; a call `ask` (`question`, `options` of `label`, `do` = `plan`, `handoff` or `none`, `goal`) after the verdict suggests what follows, phalanx puts it to the user; the choice goes back to the reviewer, which looks further and hands over with a call `planner` (`goal`, `context`: a planner round, the same chat going on) or `handoff` (`name`, `tasks`: prompt files, queued for the main model); `/review recon=no` (decided 2027-01-01, user; default `yes`) allows the reviewer no calls: no lookups, no follow-up and nothing back to the chat, the harness builds round and tasks from the gaps; with `recon=yes` it may also make a call `agent` (`options`: `/agent`'s `name=value` words, role `reviewer` unless given) for itself only (no `chat=`, `name=`), which the user agrees to before it is queued; the review then ends |
| open agents | decided 2026-12-30: an agent is part of the session until `/agent close`. state.json `openPlanners` lists the open ids; a start of the session in a terminal (`/restart` included) opens them again with their model, options and monitor setting, and a "Yes, and stop asking" (`sendAll` in `planners`, kept until a fresh `/agent MODEL`; the worker check counts it as `mode=auto`), before the command held for the restart runs. A failed one is reported and tried again at the next start. The planner's own conversation is not kept: a web chat resumes, an API planner starts fresh. `lib/planner/remember.js`, `reopenAgents` in `command.js`, `test-planner-reopen.js`. |
| planner ids | decided 2026-12-29: `agent-N` with the lowest number no open planner has, or `name=ID`; a replaced bridge holder keeps its id unless `name=` is given. `lib/planner/command.js`. |
| `/say ID N` | decided 2026-12-28: a harness message can be lost on the way into a web chat, so `/view` panel N can be sent to the planner again. The loop goes on with the tasks and checks it had; a message that got no reply leaves the history first, so two user messages never follow each other. |
| prose replies | decided 2026-12-29: a reply without any block to words the user typed (`/say`, a later goal in the same chat) is the answer to them, not a broken reply: the planner is asked to go on. A block that does not parse is still rejected. |
| agent ids | decided 2026-12-29: the session remembers each `agent-N`'s model and options, so `/say agent-1` opens it again after `/agent close` or `/restart`; `chat=new` is not repeated. |
| planner panels | decided 2026-12-28: every block has its `/view` number in the title, so it can be named in `/say ID N`. How a run or review ended is such a block too, whole; a summary that came as one line is broken into its numbered items and paragraphs (`reflow`). |
| `/agent` on a held bridge | decided 2026-12-29 (user): `/agent bridge:SITE ...` while an open agent holds that site replaces it under the same id, so options are changed by typing the command again. The new one is opened first; a failure keeps the old one. |
| mid-run watch | decided 2026-12-29 (user): the reviewer of a running task is sent every round since its last question, with reasoning and replies, not the latest round's calls only. |
| planner `monitor=` | decided 2026-12-28, changed 2026-12-29 (user): with `monitor=on` a planner is sent the main model's turns: the prompt, and as `monitor-replies=` and `monitor-tools=` say (both on), the replies and the tool calls with their results. `on=rounds:N` also sends every N tool rounds of a running turn. The report goes out in the background (piped input waits for it); one is in flight per monitor, what ends meanwhile goes together in the next. A planner run waits for it. `mode=manual` still asks before each report. An "ok" is one dim line. `act=show` (default) only shows advice; `act=ask` proposes it as the next prompt; `act=auto` sends it, into the running turn if there is one, at most 3 times without a typed prompt, then as `ask`. Advice is prefixed `[monitor ID]`, so it is never read as a slash command. `/agent monitor` alone lists who monitors; `/agent monitor ID [on|off] [act=] [on=turn|rounds:N]` changes it (`act=`/`on=` switch it on; an ID alone: the other way). |
| planner prose | decided 2027-01-01: a web chat may answer recon with prose, but every reply also holds the next step (more recon, a task, or `DONE:`); the rules and the "could not read" message say so. A report alone gives the harness nothing to act on. |
| planner `style=` | decided 2026-12-27: a person follows the web chat. `readable` (default) asks the planner for 1-3 plain sentences before its block and puts a `» headline` on each harness message; `terse` sends neither. The parser reads the block only, so both parse the same. |
| `lib/gateway/designator.js` | `parseDesignator` (`[PROVIDER[#KEY]/]MODEL`, masks `*` `?`), `allowsMask` (per context: pin, tandem, key, skip, lookup), `modelsOf` / `providersOf` over keys, provider rows and catalog. Design: `doc/15_DESIGNATORS.md`. |
| `lib/gateway/api-query.js` | `apiText`, `providerApi`, `findTarget`: `/gateway api` and `/model api`, a provider's URL, headers and queries. |
| `lib/commands/model-image.js` | `modelImage`, `sessionImageModel`: `/model image`, the model of `/image` in the session. |
| `lib/commands/model-api.js` | `modelApi`, `modelDirect`: `/model api` and `/model direct` (restart on the provider itself). |
| `lib/gateway/rating.js` | `Ratings` (state), `score`, `setRater`/`rateOf`, `setProviderRater`/`rateProvider`, `sortByRating`, `ratingCell`. §12. |
| `lib/gateway/exploration.js` | `Exploration` (cache + worker), `probeUsable` (tier 0/1), `isTransientProbe`, `probeCells`, `probeBrief`, `deepText`. §12. |
| `lib/gateway/probe-context.js` | `buildProbe`, `grade`, `deepBudget`, `plainQuestion`, `NEEDLES`: the synthetic compacted context of the deep probe. |
| `lib/agent/diagnose.js` | `diagnose`, `causeOfError`, `parseTrail`: why a probe failed. |
| `lib/failover/standby.js` | `pickNext`, `probeModel`, `isTransient`: the next model, one small pinned probe. |
| `lib/failover/takeover.js` | `betterReason`, `stepText`: when a probed model deserves to take over a running task. |
| `lib/gateway/model-status.js` | `modelStatusTable`: rows of `/model health`. |
| `lib/gateway/key-setup.js` | NO_KEY rows of `/model health` (Enter or `+`): one masked prompt per provider (`ChatREPL#askSecret`), `POST /api/keys`, availability reloaded. The key never reaches transcript, history or events. |
| `lib/gateway/key-models.js` | `loadKeyData`, `parseKeyScope`, `modelsOfKeys`: `/model key:ID,...` restriction. |
| `lib/agent/delegates.js` | `Delegates`, `KINDS`, `discoverGateway`, `DELEGATE_NOTES`: which weaker sub-agent model did well for which job kind (`delegates.json`). |
| `lib/agent/open-agents.js` | `withOpenAgents`: `spawn_agent`'s description names the agents open with `/agent`; `spawn-agent.js` passes a task for one to its `ask()`. |

### Gateway and network

| File | Exports / role |
|---|---|
| `lib/gateway/freellm.js` | `Gateway` (§11), `keyCells`, `FREELLM_URL`. |
| `lib/gateway/backoff.js` | `createBackoff`: exponential back-off for gateway calls that are not decisions (failed autoExit waits instead of retrying on the next tick). |
| `lib/gateway/gateway-report.js` | `gatewayReport`, `reportText`: `/gateway status`; includes back-off state when the gateway is not answering. |
| `lib/gateway/proxy-probe.js` | `proxySettings`, `setProxyEnabled`, `proxied`, `measure` (also stamps `proxyRtt`, a bare TCP connect to the proxy's host, and `exit`, its exit address), `exitIp`, `newExit` (Tor `NEWNYM`), `PROBE_URL`, `EXIT_IP_URL`. |
| `lib/gateway/model-route.js` | `setModelRoute`, `rowsOfModel`: a model's own route (`/proxy on\|off\|inherit`), `PATCH /api/models/:id {egress}` on every provider row. |
| `lib/gateway/ip-check.js` | `externalIp`, `parseIp`, `isPublicIp`, `IP_HOSTS`. |
| `lib/gateway/ip-fix.js` | `ipCandidates`, `routedKeys`, `routedAll`, `setKeyProxy`, `clearCooldowns`, `ipProxyTargets`, `ipLimitedPlatforms`, `ANON_PROXY`. §14. |
| `lib/session/usage-baseline.js` | `baseline`, `baselineText`, `errorClass`: the numbers of usage.jsonl (turns, failure runs, per platform); run by `usage-baseline.js`. |
| `lib/agent/harness-error.js` | `isHarnessError`: an error of our own code, not rated against a model, classed apart by the baseline. |
| `lib/gateway/cdp-token.js` | `dashboardTokenFromBrowser`: reads the dashboard session token over Chrome DevTools Protocol. |
| `lib/gateway/bridge-process.js` | `startBridge` (finds or starts the one shared bridge), `bridgeInfo` (PID, port, uptime for `/status`; starts none), `pickModel`: `--provider bridge`. |
| `lib/tui/net-activity.js` | `NetActivity`: in-flight HTTP requests with phases (feeds the net pane). |
| `lib/project/resources.js` | `ownSockets`, `processInfo`, `PORT_NAMES`: this process's sockets: `LWSContext.sockets()` with the portable node:net counters `bytesRead`, `bytesWritten`, `writableLength` (decided 2026-12-09, asked by qjs-lws: they work on Bun too; `tcpInfo` is Linux-only and optional, it adds state and rtt) (state, bytes sent/received, rtt, buffered); `toEntry`. |

### Terminal UI

| File | Exports / role |
|---|---|
| `lib/tui/ansi.js` | ANSI escape helpers: `expandTabs`, `clip`, `goto`, CSI constants. |
| `lib/tui/tui.js` | `Tui`: layout, history with kinds, panels, split pane, status/input rows. §15. |
| `lib/tui/chat-repl.js` | `ChatREPL extends REPL`: line editor, queue, dialogs (`choose`, `confirm`, `ask`), pager host, shortcut keys. §15. |
| `lib/tui/help-pane.js` | `helpRows`: the boxed help pane above the typed line while the setting `dialogs` is off. |
| `lib/tui/prompt-queue.js` | `PromptQueue` (the waiting prompts of `ChatREPL`, host as callbacks); pure helpers of `/queue` (`parseQueueArg`, `pickAt`, `formatQueue`, notices). §15. |
| `lib/tui/instant-commands.js` | `INSTANT`, `isInstant`: the commands that run beside a running request. |
| `lib/tui/recorder.js` | `startRecording`, `stopRecording`, `recordingBadge`: taps `ttyWrite`, one cast line per write. §15. |
| `lib/commands/capture.js` | `cmdScreenshot`, `cmdRecord`. |
| `lib/commands/image.js`, `lib/image/request.js`, `lib/image/library.js`, `lib/image/save.js`, `lib/image/jobs.js` | `/image`: Images API requests (pure), sending once, saving without overwriting, preview; chat-bridge's stored images (`library.js`, pure: subcommands, listings); the pictures a reply links; the running requests as jobs (§17). |
| `lib/tui/screenshot.js` | `screenText`: the screen rows as plain text (`/screenshot`, `Tui.screenText`). |
| `lib/tui/pager.js` | `Pager`: full-screen scrolling view, optionally a selectable list with column filters. |
| `lib/palette.js` | Every colour of the TUI as a `#rrggbb` string (`STOPS`, `ACCENT`, `REPLY`, `TOOL_COLORS`, the raw-content colours, ...); `look.js` and `rawcolor.js` take their colours from here. |
| `lib/look.js` | `note`, `card`, `banner`, `quotaCell`, `pctCell`, `toolLine`, `toolResult`, `highlight`, ...; `panel`, `meter`, `gradientRule`, `sideBySide`, `shortPath` are thin wrappers over `terminal/widgets` that pass the palette. |
| `lib/tui/context-view.js` | `/context` and `/log` helpers: `messageText`, `messageSelection`, `summarizeMessages`, `summarizeToolCalls`, `parseContextArgs`. |
| `lib/gateway/key-events.js` | `reportKeys`: a key that went unhealthy or healthy again, from any look at the key list (availability load, `/gateway keys`), said once. |
| `lib/failover/failover-mask.js` | `failoverAllowed`, `mayFailover`, `matchesMask`, `baseName`: which models an automatic switch may pick (§10). Test: `tests/test-model-pin.js`. |
| `lib/commands/model-pin.js` | `modelPin` (`/model pin`, `unpin`), `enforcePin` at the start of a session. |
| `lib/failover/hop-line.js` | `hopLine`: the one transcript line of an automatic model switch (§10). |
| `lib/agent/background-shells.js` | `BackgroundShells`: the registry of shell jobs (`bg` and `fg`), log file plus bounded memory tail, exit events, `wait`, `stop`. Not `background-agents.js`. |
| `lib/agent/shell-events.js` | `formatShellEvents` (the user message), `deliverShellEvents`, `formatWait`, `shellsStatus`. |
| `lib/agent/shell-turn.js` | `runShellExitTurn` (the turn an exit starts), `wakeOnShellExit` (the idle wake-up), `WAKE_LINE`. |
| `lib/commands/bg.js` | `/bg list|logs|stop|wait|prune` and the internal `/bg --notify`. |
| `lib/tui/shells-pane.js` | `ShellsDock` (the panel in the input rows of `ChatREPL`, host as callbacks); `ShellsPanel`: the bottom panel (list, details with a source-mode ScrollView). |
| `lib/tui/exit-shells.js` | `exitQuestion`, `EXIT_OPTIONS`: the 3-way question when the session ends with jobs running. |
| `lib/tui/ip-pane.js` | `ipGroups`, `ipChangeParts`, `ipChangePanel`: the old/new exit address pane with the models that could work again (§14). |
| `lib/ansi.js` | `piped` (stdout is not a tty), `red`, `yellow`, ... |
| `lib/session/usage-stats.js` | `UsageStats` (session ledger), `fitTable`, `formatTable`, `fmtNum`, `fmtMs`, `routeLine`, `routeName`, `formatMeta`. |
| `lib/clients/pricing.js` | `PRICES`, `priceOf`, `estimateCost`, `fmtUsd` (cost estimate for endpoints that report none). |
| `lib/tui/quota-pane.js` | `quotaPaneLines`: the `/split quota` pane (Alt-5) from `gateway.quotaData()`. |
| `lib/tui/proxy-pane.js` | `proxyPaneLines`: the `/split proxy` pane (Alt-8, opened by `/proxy`) from `proxyInfo`, tables in box lines. |
| `lib/tui/pane-pager.js` | `clickToPager`: a press on the quota, context, report or proxy pane (Alt-5 to Alt-8) opens it in the pager at the line it is scrolled to, redrawn for the screen's width; in the context view a message row or the specifier line keeps its own click. |
| `lib/tui/changes-pane.js` | `changesPaneLines`: the changes pane (`/split diff`), views in `CHANGE_VIEWS` with Alt hotkeys, shown in a bar that `tui.js` pins at the bottom (`lines.foot`). Alt-letters, as plain ones belong to the input line. A click on a change (`clickChange`) goes to its tool call through the panel ids kept in `changes[].panels` (`Tui.scrollToPanel`); changes made before a resume have none. |
| `lib/tui/context-pane.js` | `contextPaneLines`: the `/split context` pane (window rows, messages) from `inspectPayload().context`. |
| `lib/tui/context-select.js` | what is picked in that pane (cursor, range, marks, `/context find`) and its `msg:` specifier; pure. |
| `lib/tui/context-keys.js` | the pane's keys and clicks on the running TUI: move, mark, insert the specifier. |
| `lib/tui/net-pane.js` | `netPaneLines`, `hopsOf`, `kindOf`, `TYPES`, `annotateRates`: the `/split net` pane. |
| `lib/events.js` | `emit`, `setSink`, `setNamer`, `eventLine`, `eventsText`, `recent`: the background event channel. |
| `lib/tui/side-scroll.js` | `sideScrolled`, `scrollSide`, `grabSideBar`, `dragSideBar`. Rule: nothing in the side pane is abbreviated with `…` (names, paths, models, tasks); a view with a line wider than the pane gets a draggable horizontal scrollbar at its bottom (the last `foot` row), Alt-Left/Right shift it 16 cells. Net cards are as wide as their longest line; the pinned connection scrolls card and traffic itself. The context pane (Alt-6) asks `inspectPayload` for previews of 1000 characters (the web page keeps 80); the live `/report` pane scrolls like the report view (Alt-7). Exception: the live tail tickers of a running request (`peek`) show the newest end. |
| `lib/tui/highlight-c.js` | `cPainter`, `isC`: C and C++ lines in `c` fences (reasoning, replies) and in tool arguments for C files, in the 8-colour scheme of qjs-modules `utilities/highlight.js` (fixed, not themed). |
| `lib/tui/highlight-sh.js` | `shPainter`, `isShell`: the same for shell: `sh` fences, `command` and `script` arguments, `.sh` files, the `$ command` line of a tool call (`paintShell` in `look.js`); open quotes and here-documents run over lines. |
| `lib/tui/markdown.js` | `MarkdownStream`, `formatOutput`, `isMarkdown`: markdown for the terminal, line by line; table rows are held until the table ends. `Tui.start` and `emitReport` pass printed text through `formatOutput`, which leaves colored lines alone. |
| `lib/selector.js` | `Selector`, the pure base of "which ones" (`25_SELECTORS.md`): words, scopes, items, filters, composing; `maskRe`, `textMatcher`. Imports nothing. |
| `lib/content-kind.js` | guesses what a message holds (markdown, code, files, tool calls), for a folded panel's line. |
| `lib/tui/tool-card.js` | `toolCard`, `toolBox`: the compact view's tool lines that a click opens and closes. Test: `tests/test-tool-card.js`. |
| `lib/tui/line-window.js` | `lineWindow`: a panel longer than its height shows a window of its lines, which the wheel moves (`Tui.onPanelRender`, `render.scroll`). Every cut panel of the transcript uses it, so a new one must too. Test: `tests/test-panel-wheel.js`. |
| `lib/tui/collapse.js` | which panels are folded (Alt-R, Alt-A) and their one line. |
| `lib/tui/rawcolor.js` | colouring of the raw content the verbose view shows. |
| `lib/wire/wire-log.js` | what went over HTTP, for the raw view (Ctrl-W). |
| `lib/tui/views.js` | `views`, `toView`, `nextView`: the status and agents logs the main pane switches to (Alt-V). Test: `tests/test-views.js`. |
| `lib/tui/quips.js`, `lib/session/session-name.js` | spinner words, funny session names. |
| `lib/tui/sextant.js`, `lib/tui/spinner-anim.js`, `lib/tui/life.js` | the sextant bit matrix generator; the spinner's patterns and colour sweeps; `life.js` the Game of Life world. |
| `lib/tui/lamp.js` | the status bar's activity lamp: `lampState`, `updateLamp`, `paintLamp`. |
| `lib/tui/paste.js` | `splitPaste`: a bracketed paste that starts with /commands (or !commands) runs them line by line (one line each, so /system is always a single line); the first other line starts the prompt, which takes all following lines and is sent last; a block of only commands leaves the last in the input line; text that starts with a non-command is one multi-line prompt (decided 2026-12-09: the base editor inserted the whole block as one line). `ChatREPL#pasteChar` applies it. |

### Files, sessions, config

| File | Role |
|---|---|
| `lib/session/facts.js` | `FactLog`, `appendFact`, `compactFacts`: the append-only log all sessions share (doc/23_SHARED-STATE.md). |
| `lib/session/session-cache.js` | `cacheDir`, `sessionKey`, `sessionDir`, `sessionFile`, `loadSessionState`/`saveSessionState`, `debugLogPath`. |
| `lib/selector/message.js` | `MessageSelector`, `parseSelection`, `selectMessages`, `formatSelection`, `selectionOfIds`, `selectionCandidates`, `KINDS`: which messages a text names (`24_CONTEXT-SELECTION.md`, `25_SELECTORS.md`); extends `lib/selector.js`. |
| `lib/selector/view.js` | `ViewSelector`, `selectionCandidates`: which panels a text names — N, #N, a planner id, `msg:SEL` a `MessageSelector`; no scopes or filters, empty is the last panel (`25_SELECTORS.md`). Used by `/view`, `/copy` and a planner goal. |
| `lib/tui/open-message.js` | `openMessage`: a clicked message of the log in the pager. |
| `lib/session/context-edit.js` | `withPairs`, `removeMessages`, `restoreMessages`: `/clear msg:`, `/compact msg:`, `/undo`. |
| `lib/session/message-id.js` | `stampMessages`: a stable id and a time on every message (tool round, save, load). |
| `lib/session/session-store.js` | `SessionStore`: `session.json` (messages, baseline; no queue). Written before each request of the main tool loop and when a turn ends, so a running, stopped or killed turn is on disk up to its last answered round (decided 2026-12-30). |
| `lib/session/changes-store.js` | `recordChange`, `restoreChanges`, `clearChanges`: the changes pane (Alt-1) in `changes.jsonl`, one line per change, newest 500, without the panel ids (they count per process). |
| `lib/session/session-log.js` | `SessionLog`: plain-text transcript. |
| `lib/agent/direct-edit.js` | `directEdit`: the tool subset and round cap of a `DIRECT EDIT TASK` prompt. Test: `tests/test-direct-edit.js`, `tests/test-tool-batching.js` (ranges, context, snippet). |
| `lib/agent/context-trim.js` | `elideOldTurns`, `elideToBudget`, `isStub`: tool results cut to stubs that name the call, the line count and the first line, so the model does not repeat the search. Test: `tests/test-context-trim.js`, `tests/test-read-dedupe.js`. |
| `repl.js`, `lib/boot/*.js`, `lib/<area>/state.js`, `lib/session/runtime.js` | `repl.js` (about 130 lines, 6 KB) is the entry: `parseArgs`, then the boot phases of `lib/boot/` in order (`bootSession`, `bootSessionState`, `bootModels`, `bootResume`, `bootStart`, `bootApprovals`, `bootRepl`), then `runtime.repl.run()`. Session state lives in `lib/agent/state.js`, `lib/gateway/state.js` and `lib/session/state.js`: a value nothing reassigns is exported there and imported by its readers; a reassigned one is a property of `runtime` (`lib/session/runtime.js`), assigned by its owner (a boot phase or a state module). `tests/test-commands-runtime.js` checks every `runtime.X` that `lib/` reads is assigned somewhere. |
| `lib/commands/*.js`, `lib/commands/index.js` | The slash commands, one `export async function cmdX(prompt[, client])` each, grouped in `session`, `view`, `gateway`, `routing`, `project`, `proxy`, `model` (+ `model-explore`, `model-skip`, `model-key`, `model-list`, `model-caps`), `limits`. `index.js` is the registry: `runSlashCommand(prompt, client)` tries the entries in order, first match wins (`tests/test-commands-registry.js` pins it); `lib/commands/run-line.js` calls it, then hands the line to `lib/agent/turn.js` (`runShellTurn`, `runPromptTurn`). **Layer rule:** commands import `lib/**` and never `repl.js`. `tools/command-comments.js` writes the command comments from the help text. Moving code out of `repl.js` is done by the planner/executor pair below. |
| `lib/agent/check-state.js` | `createCheckState`, `checkOf`, `shellWrites`, `checkLabel`, `CHECK_NUDGE`: what a check is and whether the task's code passed one |
| `lib/session/task.js` | `beginTask`, `continuesTask`, `endTask`: the current task, kept in `state.json` |
| `lib/session/ledger.js` | `ledgerTasks`, `ledgerText`: turn rows as tasks with an outcome (`/ledger`, `tools/ledger.js`) |
| `lib/commands/task.js`, `ledger.js` | `/task`, `/ledger` |
| `lib/commands/goal.js` | `/goal`: turns until a reply ends with `GOAL MET` |
| `lib/commands/send-to.js` | `to=TARGET` on `/brief`, `/export`, `/handoff`, `/report`, `/triage` (`SENDS`): `sendResult` runs the command without its dialog and gives the text to each of `targetsOf` (an agent id; `main`/`@` the session's model, a prompt turn; `*` main, then every agent). A command that only shows something is listed in `SHOWS` there: `runLineNow` sends what `captured()` took of its output. A new read-only command goes in that list. Every text sent is wrapped by `framed()`: the command line, and a fence naming the format `fenceType()` finds (plain text has none). Each send is a `send` event, which `lib/session/state.js` also prints in the TUI transcript. `takeTo` (`lib/form.js`) reads the word. |
| `lib/agent/tool-exception.js` | `toolThrew`: a tool call that threw. The TUI shows the exception; the model only learns that one happened and to try another call. Interrupts go on up. |
| `lib/agent/git-guard.js` | `destructiveGit`, `gitRefusal`: `run_command` refuses `reset --hard`, `clean -f`, `checkout .`, `restore .`, `stash` (all but list/show), `stash drop`, `push --force`, `branch -D` unless the user confirms each command. Test: `tests/test-git-guard.js`. |
| `lib/agent/attach-files.js` | `namedFiles` (whole files), `namedSlices` (`path:A-B` ranges, numbered) put into the first request. Tests: `tests/test-attach-files.js`, `tests/test-at-file-refs.js`. |
| `lib/failover/breaker.js` | `createBreaker`, `routeBreaker`: a model with over 20% 429/5xx or a median over 30 s in its last 20 requests is skipped for 10 min (`skipModel` in `repl.js`). Test: `tests/test-breaker.js`. |
| `lib/session/replay.js` | `replayEntries`, `replayChunks`: the saved messages as transcript entries; a resumed session (and a restart) draws the newest screenful into the scrollback, the rest on scrolling up. Test: `tests/test-replay.js`. |
| `lib/session/report.js` | `buildReport`, `renderReport`: the turns as data and markdown for `/report` (`lib/commands/report.js`, `doc/26_REPORT.md`). Test: `tests/test-report.js`. |
| `lib/tui/report-pane.js` | `ReportPane`, `reportPaneLines`: the side pane that follows a typed `/report` (wired in `lib/boot/repl.js` through `ChatREPL.onLineDrawn`). Test: `tests/test-report.js`. |
| `lib/session/session-report.js` | the report of the running session, shared by `/report`, `report:`, `/handoff`, `/brief report` |
| `lib/agent/report-request.js` | `reportRequest`, `withReportRequest`, `reportStart`: the report a model is asked for (`/report ask`), appended in `turn.js`, `spawn-agent.js`, `tandem-run.js`, `planner/run.js`. A new path that prompts a worker calls it too. |
| `lib/config.js` | `SETTINGS`, `globalSettings`, `setSetting`, `loadEnvFile`, `userSystemPrompt`, `writeConfigFile` (atomic write). |
| `lib/session/persist.js` | `appendUsage`, `readUsage`, `saveQuota` (history only), `trimLogs`. |
| `lib/project/context-files.js`, `lib/project/file-refs.js`, `lib/project/file-blocks.js`, `lib/project/file-exchange.js`, `lib/project/sent-files.js` | File names/globs in a prompt are attached; unchanged copies still in the conversation are skipped; `File: path` blocks in a reply are written; diffs of what was exchanged. |
| `lib/project/project-brief.js`, `lib/project/explore.js`, `lib/project/doc-refs.js` (`scanDocRefs`: the files the docs refer to), `brief-spec.js`, `brief-run.js`, `brief-recon.js`, `brief-container.js` (`/brief`), `lib/tui/fluent-progress.js` (`Estimator`, `barLine`: the bar on the running step's log line, see `stepLog` in `repl.js`), `lib/project/brief-from.js` (`/brief from FILE`: paths extracted by the harness, doc files only, depth 1), `lib/project/reference-files.js`, `lib/project/binding-context.js`, `lib/project/imports.js` | Project scan, reference docs for QuickJS projects. |
| `lib/agent/skills.js` | `/skill`: instruction files loaded into the conversation; `skillNotes` (system-prompt list) and `loadSkillResult` (the `load_skill` tool). |
| `lib/agent/agent.js` | `Agent`: the per-conversation state moved out of `main()` so far (J1 step 3, `doc/00_J1-STATE.md`); `main()` holds one `agent`. |
| `lib/session/about-rows.js` | `aboutRows`: the rows of the banner and `/about`. |
| `lib/agent/delegate-locks.js` | `DelegateLocks`: a sub-agent owns a file from its first write until it ends, another one's write is refused. Reading takes no lock; `run_command` writes are not seen. |
| `lib/rel-path.js` | `relPaths(text)`: absolute paths under the session directory shown relative (display only; root set in `retargetHarness`). Used by tool lines, tool panels and the status pane; never on read_file content or raw views. |
| `lib/agent/background-agents.js` | `BackgroundAgents`: `spawn_agent` with `background: true`; `runToolLoop` hands the results over as a user message (`deliverBackground`), `/agents [list [running|done|failed]|show ID]` reads them; it is in `INSTANT` (repl.js), so it never waits for the model or the queue. |
| `lib/agent/delegate-check.js` | `checkNote`: cited files of a docs/summary sub-agent that do not exist are appended as a warning. |
| `lib/match.js`, `lib/paths.js` | Glob matching, `~` expansion. |
| `lib/run-command.js` | `runCommand`. |
| `lib/agent/control-socket.js`, `lib/agent/peer.js`, `lib/agent/unix-socket.js` | §17. |
| `lib/agent/prompt-broker.js` | `PromptBroker`: the open approvals/questions by `promptId` (§17 "Async prompts"); `ChatRepl.prompts`. Test: `tests/test-prompt-broker.js`. |

## 5. `repl.js` anatomy

One file, in this order (use the names to navigate):

1. **Imports and constants** (≈1–200): `USAGE` (the `--help` text, every option
   documented here is the source of truth), `parseArgs(argv)` (≈208).
2. **System prompts** (≈300–440): `NOTOOLS_PROMPT`, `BRIDGE_PROMPT`,
   `BUILTIN_SYSTEM_PROMPT`, `SYSTEM_PROMPT` (replaced by `~/.config/phalanx/system.md`),
   `QJS_NOTES`, `NUDGE`, `asksForChange`, `omitToolsFor`.
3. **Prompt helpers**: `attachFiles`, `applyFileBlocks`, `resolveDir`.
4. **Spinner and phase** (≈500–650): `startSpinner`, `tuiSpinner`, `setPhase`,
   `phaseText`. `phase` feeds the status pane and the control socket.
5. **Module-level hooks and state** (≈650–700): `failoverHook`, `autoSkipHook`,
   `control`, `tui`, `ui.verbose`, `approveWrite`, `approveSelf`, `compactHook`,
   `handoffHook`, `ctxWindowNow`. They are assigned inside `main()` and read by
   `chatRound`/`runToolLoop` (which are module-level functions, not closures).
6. **Network and panels**: `watchNet`, `paneLines`, `statusPane` (the split
   pane: phase, context, session, sub-agents, process), `showPanel`/`keepPanel`/`livePanel` (panels in the transcript,
   `livePanel` can be updated later), `setVerbose`, `inKind`.
7. **The turn engine** (≈980–1320): `providerFallback`, `waitUntil`,
   `backoff`, `chatRound`, `chatRoundOnce`, `elideOldToolResults`.
8. **Harness self-management** (≈1330–1590): `initHarness`, `snapshotHarness`,
   `purgeSnapshots`, `editsHarness`, `SELF_NOTES`, `prepareRestart`, `restartHook`.
9. **Delegation**: `spawnAgent` (≈1591), `delegateCandidates`, `delegateKey`.
10. **`runToolLoop`** (≈1719): the tool-calling loop. `gatherProjectContext`.
11. **Help and completion**: `HELP_TEXT`, `HELP_SECTIONS`, `REPORT_COMMANDS`,
    `TIPS`, `completeArgs` (Tab completion of slash-command arguments).
12. **Model-list state and helpers** (≈2090–2540): `modelStrength`, `tierOf`,
    `strengthColor`, `availability`, `gatewayRef`, `keyScope`, `modelScope`,
    `inKeyScope`, `exploration`, `ratings`, `modelInfo`, `ratingInputs`,
    `ratingOf` (+ `rateCache`), `getFilteredModels`, `resolveModel`,
    `skipModel`/`unskipModels`, `compactTable`, `showModelList`.
13. **`statusLines`** (≈2736): the three status rows of the TUI.
14. **`main()`** (≈2788–5530): everything stateful; §6. Inner functions (all
    closures over `opts`, `messages`, `client`, `gateway`, `stats`, `repl`, `tui`):

| Inner function | Role |
|---|---|
| `refreshStandby`, `standbyHook` | the warm standby model |
| `exploreEvent`, `explored`, `refreshExplored`, `diagnoseModel`, `deepFor`, `makeExploreClient` | exploration wiring |
| `showLikelyRoutes` | the startup panel of rated, probed routes |
| `autoProxy`, `recheckAfterIpChange`, `watchPace`, `fixKeyless`, `keylessProxy`, `loadProxy` | proxy and pace-time/IP events |
| `keyScopeCommand` | `/model key:...` |
| `considerTakeover`, `takeoverHook` | a better model takes the running task |
| `setMode`, `approve`, `confirmRun`, `askUser`, `forEach` | permissions and the `for_each` tool |
| `autoSkipHook` | automatic `/model skip` when the gateway is out of models |
| `gatewayView`, `backgroundReport`, `reportLine` | `/gateway ...` in the background |
| **`runLine`** (≈3943) | **the command and prompt dispatcher**: every slash command, `!cmd`, `/js`, and finally a plain prompt |
| `refreshGit` | the git split pane |
| `compactHook`, `handoffHook` | compaction and failover handoff |
| `restartHook` | `/restart` (§19) |
| `startControl` | the control socket (§17) |

## 6. Startup sequence

`main()` in order:

1. `parseArgs`, session name (`funnyName`), `initHarness(root)` + `snapshotHarness()` (§19).
2. `--provider bridge`: `startBridge` → looks like `openai` from here on.
3. Build `client` (`GeminiClient` / `OpenAIClient` / `OllamaClient`), `stats = new UsageStats()`,
   wire `client.onPhase` and `client.onMeta` (**every request's metadata lands
   in `onMeta`**: `stats.add`, `appendUsage`, `ratings.recordResult`, standby refresh,
   quota refresh, status redraw).
4. `ProviderFallback` hook (`providerHook`) with the local Ollama candidate.
5. If provider is `openai`: `gateway = new Gateway(client)`, `ratings`, `trimLogs()`,
   `loadCooldowns()`, `exploration` (cached results show at once), `gateway.detect()`;
   a bridge gets availability and optional standby; a real gateway gets
   `gateway.login(...)` (dashboard token, §11), `loadProxy(true)`, `gateway.refresh(true)`.
6. Session: `SessionStore.load()`, `--resume FILE` state, `messages` array.
7. TUI: `new Tui({status: statusLines...})`, `tui.start()`; banner.
8. Project scan (`gatherProjectContext`) as the first two messages unless resumed/failsafe/bridge.
9. "✔ ready"; `showLikelyRoutes()` (gateway) in the background; `setTimeout(autoProxy, 4000)`.
10. `repl = new ChatREPL(model, reportLine, root, abort, historyFile)`, hooks
    (`onImmediate`, `immediate`, `onToggleVerbose`, `onCycleMode`), `Failover`
    for a bridge, control socket if `--listen`.
11. `await repl.run()` — the readline loop; each submitted line reaches
    `runLine` through `ChatREPL#run`.

## 7. The life of a prompt

**Prompt cache (decided 2026-12-30).** What was sent once is sent again unchanged, so the provider's cache holds: no
rewriting of earlier messages, and the tool list stays the same in every round (a withdrawn read tool is refused when
called; the closing round says `tool_choice: none` with the tools listed, except on a local Ollama, which ignores it).
When a request cannot be a continuation (history changed, tools changed, model changed, sent again after an error) or
comes back mostly uncached, a `cache` event says so in the TUI and the web (`lib/clients/cache-watch.js`, main client).

**Context trimming (decided 2026-12-09, `lib/agent/context-trim.js`).** The cost of a task is the history re-sent every
round, so tool results are cut to a stub (`(output elided to save context: N chars - run the tool again if needed)`):
(1) nothing is cut while the history fits, not at a new prompt either (decided 2026-12-30: each cut makes the provider
read everything after it again, uncached); (2) `elideToBudget` before each request: over min(window, budget) the results
of turns before the last completed one go first (`elideOldTurns`), then the oldest results down to 70% of the budget,
the newest 4 stay (cut rarely and much).
The fixed load (system prompt, user messages with their attached files and `/skill`, `load_skill` results) is never
cut and does not count against the 24k (decided 2026-12-28): counted, a 24 KB task file alone left no room and
models re-read until the repeat guard stopped them. It does count against the window.
(3) `read_file` (`readFile` in `tool-read.js`) answers a range that is inside earlier reads of the same unchanged
file (size:mtime) with one line when that text is still in the conversation (`limits.scope` = the messages; found by
the text itself, tool call ids repeat), else the text. A sub-agent has its own scope. Fewer rounds (decided
2026-12-09): `read_file` takes `ranges` (up to 6 slices), `grep` takes `context` (0-5), the system prompt says several
independent calls may go in one message (they run in order, which also covers several edits: no `multi_edit` tool, a
schema costs tokens in every request); `edit_file` and `insert_above` return the changed lines +-3, numbered
(`snippet`), so no read-back round. A prompt starting `DIRECT EDIT TASK` runs `directEdit` (`lib/agent/direct-edit.js`):
7 tools, at most 15 rounds. Not done, on purpose: removing tool schemas in general (`spawn_agent` stays when delegation
is off); a sticky model per turn (the switches seen were the failover skipping rate-limited routes, see events.jsonl:
it works, and the new model's cache starts at 0 whatever we do).

**Replay on resume (decided 2026-12-09).** A resumed session or restart draws the saved messages (last 200, framed by
"earlier in this session" / "now" rules) into the scrollback, after the resume note; they are not sent to the model
again. Prompts and replies as live; a tool call is one `●` line plus one `⎿` result line (kind 2), the full result a
panel only the verbose view shows (kind 1), as live. Not drawn: the system prompt, the project scan, panels and
slash command output (never saved). Results the context trimmer elided show their stub; compacted turns, one note.

Lazy backfill (decided 2026-12-10): the resume draws only the newest turns, about one screenful (`replayChunks` in
`lib/session/replay.js`, cut at user messages so a tool call and its result stay together). The older turns wait in the
Tui (`tui.backfill = width => entries | null`) and are drawn above the existing history, at the width of that moment,
when a scroll up reaches the top of what it holds (`Tui#scrollBy`, `Tui#prependHistory`); the view does not jump, the
scroll position counts from the bottom. The "earlier in this session (N messages)" rule goes on top of the last chunk;
Ctrl-L and /clear drop the backlog. The oldest chunk can be drawn only by scrolling, so the first screen is quick for a
long session.

**Interrupting (decided 2026-11-26).** A lone Esc while the harness works aborts the step that is running (the request,
a wait, a tool) and the loop around it decides what comes next; a `/each` or `for_each` batch goes on with the next
item. **Esc three times, or Ctrl-C twice (decided 2026-12-08), within 2 seconds stops the whole turn**: `stopRequested` is set, the running step is aborted, the
prompt queue is cleared, and every loop looks at the flag and ends (the tool rounds of `runToolLoop`, the retries and
waits of `chatRound`, the items of a batch and the retry of an item, the turns of a sub-agent); the turn says
"stopped" instead of printing an error, and keeps its finished rounds as any interrupted turn does. The flag is cleared
when the next turn starts and when this one ends. Slash commands that only show something do not touch it.
Background sub-agents outlive the turn, so the flag does not reach them: `abortSubAgents` also calls `BackgroundAgents.stopAll()`
(decided 2026-12-10), which ends every running agent at once as failed "stopped", frees its file lock and makes a loop still
running behind it end at its next round (`stoppedAgents`), whatever the agent was waiting on.

Ctrl-C while a request runs (decided 2026-12-08): the 1st press aborts the running step, a 2nd within 2 s does what Esc
×3 does (`createInterrupt` in `lib/tui/press-counter.js`, `#haltAll` in `chat-repl.js`); it never quits while busy,
idle it is the base REPL's own (an empty line asks to press again). The prompt queue is volatile: not in `session.json`
or the restart state, never restored, so a start is idle. Force quit (decided 2026-12-09): Ctrl-C ×3 within 2 s, or
one Ctrl-C within 5 s after a Ctrl-C ×2 / Esc ×3 stop (the stop can take longer than the 2 s window: the 3rd press
/queue flush and /queue pick N (decided 2026-12-16): they only reorder #queue and call the abort; the single drainer stays the .then in #run, so nothing is sent twice. Ctrl-X Ctrl-S on an empty line is /queue flush. A steered prompt goes first and the older queue follows it.
must not start counting again). Stop gate (`createStopGate`, `lib/agent/loop-control.js`):
the same tool failing (`error...`) 3 times in a row ends the turn after the round's results, with a system message
`STOP GATE TRIGGERED: ...`.

```
user line ─► ChatREPL.handleCmd ─► (busy? queue / immediate command / steer)
          ─► ChatREPL#run ─► onLine = reportLine ─► runLine(line)
```

`runLine` (inside `main()`):
1. Slash commands are matched by prefix in a long `if` chain (`/model`,
   `/gateway`, `/split`, ...). They print and `return`.
2. `!cmd` runs a shell command and feeds the output to the model as a tool result.
3. A plain prompt: `attachFiles` (file names/globs → file blocks via `lib/project/file-refs.js`),
   optional binding context, plan-mode and "for_each" hints, then
   `messages.push({role:'user', content, request})` and **`runToolLoop`**.
4. After the loop: `applyFileBlocks(reply)` (writes `File: path` blocks),
   `saveSession()`, git pane refresh.
5. On an exception: `repairTurn` (keep finished tool rounds if files changed or
   commands ran, else drop the whole turn), error line, `saveSession()`.

**`runToolLoop`** (`repl.js`): per round
1. `takeoverHook.hold(messages)` (a takeover candidate may pause this model),
   `compactHook(messages)` (compaction at `--compact-at` % of the window),
   `elideOldToolResults(messages, window)`.
2. **`chatRound`** → one model request (§10 for what wraps it).
3. Text-written tool calls are converted (`extractTextToolCalls`).
4. Assistant message pushed; if no tool calls: the **nudge** (the model was asked
   to change something, wrote prose instead — up to `MAX_NUDGES`=2 re-prompts, see
   "Loop control" below for when it fires) or return.
5. Each tool call: loop guard (`seenCalls`, `toolCache`, `MAX_REPEAT_ROUNDS`),
   approval by mode (`needsApproval`, `confirmRun`, `approveWrite`, `approveSelf`),
   `executeTool(...)`, result pushed as a `tool` message. Final round
   (`maxRounds` or repeats) is sent with `toolChoice: 'none'`.

**Loop control** (`lib/agent/loop-control.js`, pure functions with `tests/test-loop-control.js`).
Two rules decide when the loop must not go on. Both are decisions, not tuning knobs: change the
rule here first.

- *The nudge fires only for an imperative request.* A request is a question when each of its
  sentences is one: it ends with `?` or starts with how/why/what/which/where/when/who/is/are/
  does/do/did/should, and is not a polite order (`can you ...`, `please ...`). `Why does X fail?
  Fix it.` is imperative (one sentence is). A question is never nudged: the verbs of
  `CHANGE_REQUEST` (`add`, `update`, `fix`, ...) appear in questions too, and "You have not
  changed anything yet" after a complete answer made the model start over. A reply that ends
  with `?` is a clarifying question to the user and is not nudged either. The other conditions
  stay: no write yet, not plan mode, not the final round, at most `MAX_NUDGES`.
- *The progress stop.* A round is **stale** when it wrote nothing successfully and fewer than
  20% of its non-blank result lines (trimmed) are new in this turn; a repeated call (cached or
  skipped) counts as no new lines. A result with no line counts as the one line `(empty)`, so the
  first empty search result is news and the second is not. A successful write resets the count.
  After `--max-stale N` stale rounds in a row (default 4, 0 = off) the next round is the final
  one, as for `--max-rounds`: tools withdrawn (`toolChoice: 'none'`), the model answers from
  what it has. The stop is announced (see the next rule). This also catches a model that rereads the same file in ranges after the
  answer is known; reading ever new material is only bounded by `--max-rounds`.
- *A grep or listing spelled differently is a repeat.* A `grep` with the same pattern and path (`lib/`,
  `./lib`, `lib` are one path; `context` is ignored) or a `list_directory` of the same directory as the
  call just before it is not run: the model gets `error: this grep asks what your previous grep asked`,
  and the round counts as a repeat (`isFuzzyRepeatCall`). `--done-tool` offers a `done` tool (summary
  argument) that ends the turn like `yield_control`, without a next prompt; off by default.
- *A covered read is a repeat.* A `read_file` with `start` and/or `end` whose lines all lie inside
  an earlier `read_file` of the same path in this turn (a whole file that was not truncated, or a
  range) is a repeat for `MAX_REPEAT_ROUNDS`, so two rounds of rereads end the loop instead of
  four stale ones. The tool still runs and the model gets the real result (a cached slice would be
  wrong after an elided result, a truncated read or an edit); only the counting changes, and the
  harness prints `read_file overlaps an earlier read - counted as a repeat`. A write or a command
  forgets all earlier reads, as it does for exact repeats. A partial overlap is not a repeat (it
  brings new lines), a read of the whole file is only an exact repeat, and `grep` and
  `list_directory` have no fuzzy rule: a reworded pattern or a subdirectory can bring new lines and
  nobody saw those loop yet.
- *The round cap follows progress* (`lib/agent/loop-budget.js`, `tests/test-loop-budget.js`). Every round is
  `newInfo` (new call with a new result, an edit, a test run), `repeat`, `noTool` or `readLimitRedirect` (a
  read refused by the 120-line limit; skipped, a working `sed` after it is judged by itself). At the cap
  (soft 12 for a `continue`, else the default 40) a productive run is extended by 12 up to a hard cap of 48,
  with `round limit extended to N (progress: ...)`; an explicit `--max-rounds` (or a changed `maxRounds`
  setting), a sub-agent and a direct edit task keep their cap. Loop waste is repeats only: three rounds in a row
  of `repeat` or `noTool` stop the loop, and a turn counts for the `loop waste` event only when it ended in
  that way without new information (`waste: N consecutive turns with no new information (repeated or failed
  calls)`).
- *A task has a budget* (`lib/agent/task-budget.js`, decided 2026-12-30). The requests and tokens of a task,
  over all its turns and `continue`s, are counted in `runtime.task.used` (state.json), sub-agents and planner
  calls included. At `taskRequests` (150) or `taskTokens` (5M) the main loop reports requests, tokens and time
  and asks `Go on` / `Stop here`; `Go on` grants the same again. No terminal to ask: it stops. 0 switches one
  off. Data: 422 tasks, tokens p95 2.5M, requests p95 65.
- *Inside the budget a productive turn goes on by itself* (decided 2026-12-30). While a task budget is on,
  the main loop extends past `hardMaxRounds` when the turn changed a file since the last extension; work that
  only reads stays capped, and so does a `hardMaxRounds` the user set. Waste, stall and repeat guards still
  stop.
- *Every stop by the harness says why.* One line, printed before the request that ends the loop
  and emitted as a `loop` event (`warn`): `stopped: <why> - tools withdrawn, the model answers from
  what it has; say "continue" to go on`, with `, or raise --max-rounds` after the round limit.
  `<why>` is the same calls repeated for N rounds, no new information for N rounds, or the round
  limit (N) reached (in that order when several hold). The nudge limit is announced when it is
  hit: `stopped: no change after N nudges, the model answered in prose`.
  *A claim of done work is checked* (`claimsDone`, decided 2026-12-28): a reply or `done` summary that says
  the work is done, in a turn whose calls only read, is sent back once (`DONE_NUDGE`: make the change or say
  you made none). A second such claim, or one with no nudge left (`maxNudges`, final round, a `done` call),
  gets `warning: the reply says the work is done, but this turn only read: nothing was changed or run`.
  Whatever the request's verbs: `read instructions from TASK.txt` has no change verb, so the no-change
  nudge does not fire for it.
  *Native calls are cleaned first* (`tool-loop.js`): arguments wrapped once more are unwrapped
  (`{arguments: '{"command":"ls"}', name}` -> `{command: 'ls'}`, `unwrapArgs`), and DSML wrapper tags a
  provider left in the reply text are removed (`stripCallTags`).
  *Text-call grace* (`ROUND_GRACE` = 3): when a guard withdrew the tools (round limit, repeats, stall)
  and the model still wrote a call as text (`<tool_call>`, XML or JSON form), that call runs and the
  limit moves up by one round, at most 3 times per loop; a note says which guard it overrides. After
  that the call is refused with one warning (theme `warn` colour) per call: `tool call not run (tools
  withdrawn): ● run_command command=...`. A call is never lost silently.
  *The XML block is not shown while streaming* (`callHider`, `lib/reply-trim.js`): from `<tool_call>` or
  `<function=NAME>` on, the reply text is not printed; the call then appears as a normal tool line
  (or the "not run" note). A DSML wrapper tag (`<｜｜DSML｜｜ calls>`) hides even with nothing after it.
  JSON-fenced calls are shown, they may be real code. The token budget and a
  stop by the user already had their own lines. A call the model wrote as text on the withdrawn
  round gets a second line, `tool call not run (tools withdrawn): ● name args`.
- *The `for_each` item retry.* An item whose loop wrote nothing is run again once in a fresh
  conversation only when the first run hit a tool error (a tool result starting with `error`;
  `(declined` is the user's choice and is not one). A run without error that wrote nothing
  was a complete answer or a refusal in prose, and a second identical request gets the same
  answer at the same cost: the item is reported `(no change made)` and the batch goes on.
  The retry is also skipped when the user stopped the batch.
- *The `for_each` batch stops at the first miss* (decided 2026-12-09, after a run of ~50 requests over invented items such as
  `input` and `clobber`). An item is a miss when it wrote nothing, at least one of its tool results says not found
  (`(not found: ...`, `error: ... not found`, `(no matches)`) and no `read_file` of it returned content. The batch ends
  there: the remaining items are reported `(not run)` and the result tells the model to check the list and call again
  with real items. An item that read a file and changed nothing is not a miss (a complete answer). `/each` stops the same way.
- *A read-only streak is answered once* (decided 2026-12-09; nemotron: 16 of 27 failed turns ended in read-only streaks).
  A round is read-only when every call is `list_directory`, `read_file` or `grep`. After 3 such rounds in a row the
  harness appends one line to the last tool result (not a user message, so the request detection is untouched): for a
  change request or in plan mode `you have read N files in 3 rounds and changed nothing: write your plan or make the
  change now`; for any other task `... answer from what you have, or spawn_agent with the files named` (only when
  `spawn_agent` is offered). It counts against `maxNudges` of the model profile and fires at most once per run of
  read-only rounds; any other tool call starts the count again. Pure state in `createReadStreak`. A `run_command` whose script only looks (`sed -n`, `grep`, `cat`, `ls`, `git diff`; `isReadOnlyCommand`) counts as a read round, and is refused while the reads are withdrawn: small models read through the shell, which the read tools alone did not see.
- *A not-found read names the near misses* (decided 2026-12-09; agnes guessed `readme.list`, `DSP.txt`, ... in turn).
  `read_file` of a missing path lists up to 3 entries of the parent directory whose name matches by case, by stem
  (`DSP` for `DSP.txt`) or by containment: `(not found: ./readme.list - did you mean ./README.md?)`. No match: the old
  text. Pure function `nearEntries` in `lib/agent/tool-read.js`.
- *A pasted chat transcript is read from its tail* (decided 2026-12-09; a 17.5 KB Claude Code transcript was read whole).
  A whole-file `read_file` over `SOFT_READ_BYTES` whose first 60 lines hold at least two transcript markers (a line
  starting with `❯` or `▐▛`) returns the last 120 lines and says `(transcript, N lines: the last 120 are shown; read
  start/end for earlier parts)`. A read with `start`/`end` is never touched. `looksLikeTranscript`, same file.
- *A capacity wait takes the stated time* (decided 2026-12-09; the same message came 14-22 times a day). When the
  failed routes name a reset time under 2 minutes (`Soonest cooldown reset ~48s`), the wait before the retry is that
  time + 5 s instead of the 30/45/60 s ladder step; with no time, or 2 minutes and more, the ladder stays. The retry cap
  (3) is unchanged. `backoffSecs(attempts, step)` in `lib/tui/transcript-text.js`.
- *A bare `continue` starts from a status and a short budget* (decided 2026-12-09; nemotron: 3.4 M tokens in 44 requests,
  MIDI turn 1.5 M). A prompt that is only `continue`, `go on`, `carry on`, `keep going` or `proceed` (any case, one
  trailing `.` or `!`) is a bare continue. When the conversation holds tool calls of an earlier turn, the turn message gets
  one line: `[harness] before this: N tool calls (read_file 22, grep 10, ...), changed a.js, b.js; go on from there, do not
  read again what you have` (names by count, at most 4, files written at most 5), and the turn runs with `maxRounds` at most
  12 (`CONTINUE_ROUNDS`) instead of `--max-rounds`; a further `continue` gets another 12. Without earlier tool calls it is
  an ordinary prompt. Not tied to a recorded stop: a user who types `continue` found the last turn unfinished.
- *A big prompt offers `/compact`.* When one request's prompt tokens reach 90 000 (`COMPACT_HINT_TOKENS`), a note names
  the size and `/compact`, once per turn. It only informs; `--compact-at` still compacts by itself.
- Not changed: `MAX_REPEAT_ROUNDS` (exact repeats), `maxRounds`.

**`chatRoundOnce`** is one request: spinner, verbose panels (`showPanel`),
`client.chat`/`chatStream`, streamed text through `MarkdownStream`, reasoning
as a live panel, first-token timeout (`--first-token-timeout`), `control.activity(...)`
events, the closing "cogitated" line with `routeLine(meta)`.

**Tool call line (compact view).** Outside the verbose view every tool call is
`● name key="value" ...` in the transcript, no panel, the name in its tool
colour, the arguments dim grey. No argument is cut to the width: one that does
not fit goes below, indented and wrapped, and only past 20 rows ends in a count
(`toolCallLine` in `lib/look.js`, written with `inKind(2, ...)` so Ctrl-O
swaps it for the ⚙ panel and back). The result follows as the `⎿ 6 lines, 238 chars`
line (`toolResult`, also kind 2); the panel (verbose) has the full text.

State shared across rounds: `messages` (the one conversation array; mutated in
place; callers snapshot `messages.length` to roll back), `writeCount`
(`file-edit.js`, counts file writes), `shownMessages` (WeakMap: what the
verbose panel already printed).

## 8. Model clients

Common surface (all three clients): `chat(messages, {tools, toolChoice, ...})`
→ `{content, toolCalls?, reasoning?, meta}`; `chatStream`; `abort()`; `destroy()`;
`model` (mutable); `listModels()` (OpenAI only). `OpenAIClient` additionally:

- `extraHeaders` (`x-session-id` for sticky routing, `x-freellm-task-type: code`),
- `onPhase(name, meta)` (`waiting`, `streaming`, `idle`, ...), `onMeta(meta)`,
- `meta` fields: `requested`, `routedVia` (`platform/model`), `platform`,
  `status`, `ttfbMs`, `firstTokenMs`, `ms`, `usage` (prompt/completion/reasoning/cached),
  `trail`/`detail`/`fallbacks` (the gateway's failed hops), `rateLimit`,
  `headers` (all `x-*`), `error`, `proxied` (set by `main`),
- errors: `OpenAIError` with `status`, `detail`, `headers`, `body`, `code` (`'timeout'`).
- a `data: {"error":...}` frame inside the stream (the gateway reports a failure after the headers
  are committed) rejects the stream with that error, and a stream that ends with no text, no tool
  call, no reasoning and no `finish_reason` rejects as 502 "stream ended with no content and no
  finish_reason"; both count as an upstream failure for failover.

**The shared message format** (callers build it once; each client converts it natively to its wire shape):

```js
{ role: 'system' | 'user' | 'assistant', content: string }                       // plain turn
{ role: 'assistant', content?: string, toolCalls: [{ id, name, args }] }          // the model asks for calls
{ role: 'tool', name: string, content: string | object, toolCallId?: string }      // the app's result
```

`chat()`/`chatStream()` take `tools: [{ name, description, parameters }]` (`parameters` a JSON Schema object)
and `toolChoice: 'auto' | 'any' | 'none'` (Gemini and OpenAI honour it, Ollama ignores it), and return
`{ content, toolCalls?, reasoning?, meta? }`; `toolCalls` is present only when the model asked for a call.
`toolCalls[].id` is made up by the client (`name#index`) as a local handle: no provider has a call id on
the wire, so two parallel calls of the same tool name in one turn cannot be told apart by the provider.
Per wire: Gemini has roles `user`/`model` only (a result is a `user` turn with a `functionResponse` part whose
`response` must be an object, so a string becomes `{ result }`; Gemini 3 attaches an opaque `thoughtSignature`
to a `functionCall` part that must be echoed back or the API answers HTTP 400, so keep the `toolCalls` objects
as returned); Ollama has a real `tool` role (`tool_name`, string content, `arguments` not `args`); OpenAI uses
`tool_calls[].function.arguments` (a JSON string) and `tool_call_id`. Tool calls arrive whole, never token by
token, so `onToken` fires for text only. Multimodal: a user message may carry `attachments: [{ kind, mime, data, label }]` (images, audio; `lib/attach/`, `doc/09_MODALITIES.md`), mapped per wire; not covered: PDFs.

**Cost estimate (`lib/clients/pricing.js`).** Endpoints that report no cost (Cerebras sends only
rate-limit headers) get an estimate: a static table `PRICES[provider][model] = [input, output]`
in USD per million tokens, applied to the reply's `usage.prompt`/`usage.completion`. Rules:
the key is `--provider`'s name (`opts.label`, e.g. `cerebras`), not the host; a cost the
endpoint reports itself (`usage.cost`) always wins; the estimate lives in `meta.costEst`
and is shown with a `~` (`/last`, `/usage`), never mixed silently with reported costs;
an unlisted model has no estimate (nothing is guessed); cached tokens are billed as normal
prompt tokens (the table has no cache rate). The Cerebras rows come from its public
`https://api.cerebras.ai/public/v1/models` (no key; `pricing.prompt`/`pricing.completion`
per token), read 2026-11-26; refresh the table from that URL when a price looks stale.

Clients for side work are separate instances pinned to one model:
`makeClient(model)` (standby probes), `makeExploreClient(id)` (exploration, headers
`<session>-explore`), both wrapped by `watchNet(c, label)` so the net pane
colours their connections.
Exploration and standby start no spinner and do not set the phase: nobody waits for them.

Metadata calls have a short timeout (decided 2026-12-10): a chat request may wait 15 minutes (a cold model load), but a
question at start (`/api/show` for the thinking capability, a gateway's `/usage`, `/models`, every GET) must not. They wait
`METADATA_TIMEOUT_MS` (10 s) for the answer headers; then the request's connection is closed, the call rejects with
`err.timedOut` and the start goes on without the answer (no thinking, no gateway). A timed-out `/api/show` is not cached, so
the next chat asks again. Only the wait for the headers is bounded, not a long body. Chat requests and POST admin calls keep the
client's own timeout. Check: a server that accepts and never answers (`qjsm repl.js --provider ollama --port P`) shows the
prompt within about 10 s.

Context recovery (decided 2026-12-10): `OpenAIClient#connect` makes a new lws context and connects again, once, when the
native side says "lws_context has been destroyed" and the client's own `destroy()` was not called. A retry after a dropped
reply ("asking once more") otherwise dies on that error. Who destroyed the context in the run that showed it is not known
(`BUGS`); a client after `destroy()` stays dead.

## 9. Tools the model can call

`lib/agent/tool-schemas.js` `TOOLS`: `list_directory`, `read_file`, `grep`,
`insert_above`, `edit_file`, `write_file`, `for_each`, `run_command`,
`ask_user`, `restart_harness`, `spawn_agent`, `shell_parse`, `shell_splice`,
`shell_execute_harness`, `wait_background`. `executeTool(name, args, ctx)`
runs them; file writes go through the journal (`/undo`). Which tools exist in a
turn: `runToolLoop` filters by `forEach`/`opts.omitTools`/`toolAllowed(mode, name)`.
`lib/agent/modes.js`: `plan` read-only, `auto` free, `manual` asks for every write and
command, `edits` (default) free writes, asked commands. Changes to the
harness's own files always ask (`approveSelf`, `--self-edit` to waive). You
can now also choose "Yes, whole session" to remember your preference for the
duration of the session.

### Shell AST tools (decided 2026-12-08, plan 02_PLAN_HARNESS)

`lib/agent/shell-ast.js`; three tools beside `run_command`:

| tool                          | does                                                    |
|-------------------------------|---------------------------------------------------------|
| `shell_parse(script)`         | `shparse -r range -m`, returns the JSON AST          |
| `shell_splice(script, edits)` | `edits` = `[{start, end, text}]` byte ranges, returns the new script |
| `shell_execute_harness(script)` | `shish --ast-harness -c script`, with a confirmation   |

Wire protocol with shish (shish side: 01_PLAN_SHISH_CORE, not built yet):
- the script is argv of `-c`; stdin is the control channel, stdout+stderr go to a scratch file
  (as in `run-command.js`: no blocking pipe read);
- shish prints one line `\x1e{"harness":"confirm","ast":[...],"blocked":[{"command","reason"},...],"script":"..."}` and waits
  (`script` is the transformed text that runs on `y`: a blocked command becomes `:`; nothing blocked: no line, it just runs);
- the harness answers `y\n` or `n\n` on stdin; `n` (or a refusal in the dialog) makes the tool
  result `error: rejected by the user`; the rest of the file is the script's own output.
Edits apply from the end so offsets stay valid; overlapping or out-of-range edits are an error.
The confirmation reuses `approve()` of `repl.js` with an `error` (red) panel titled
`[!] AST Filter Intercepted. Allow execution? (y/n)`, not a new box in `tui.js`: the dialog,
pager view and non-TUI fallback already exist there. Mode rules: like `run_command`.
In-process (decided 2026-12-08): `lib/wasm-bridge.js` runs a preview1 `shish.wasm` with only
fds 0-2 (args, stdin bytes given up front, stdout/stderr collected, `proc_exit`); it needs just a
`WebAssembly` (qjsm `wasm`, a browser). A wasm run cannot wait, so the confirm round trip is two
runs: run 1 with stdin `n\n` returns the confirm line without executing, the user decides, run 2
with `y\n` executes (the parse is pure, so both runs see the same blocked nodes).
Contract (`parseConfirm`, strict): `harness == "confirm"`, `ast` array, `blocked` array of `{command, reason}` strings,
`script` string, else the call fails with `error: invalid confirm line from shish`.
3-pane payload (`panePayload(info, left)`): `{ left, middle: { ast, blocked }, right: { script } }`
= reasoning, AST + blocked nodes, the script that will run; `runHarness` passes it to `confirm(info, payload)`; `confirmAst` emits it as a `shell` event (`data`) for the
3 panes and `astDetail` renders middle and right for the confirmation panel until they exist.
Portable test: `tests/test-shish-portable.js` (Bun: shish.wasm in-process; qjsm: the native `harness-on` build under bwrap,
because qjsm's engines lack WebAssembly exception handling, which shish.wasm needs; decided 2026-12-08). `left` is empty until the turn's reasoning is passed in.

3-pane web UI (decided 2026-12-08): `--shell-ui PORT` serves a page on 127.0.0.1:PORT (`serve` of qjs-lws, one file
`lib/tui/shell-ui.js` for state and page, `lib/tui/shell-ui-server.js` for the server). Display only: the answer
stays the y/n dialog of the terminal (two places answering one promise is a race, not worth it yet).
- state: `ShellUi.runs`, one per `shell_execute_harness` call: `{ id, at, status, left, middle, right, output, code }`;
  status `running` (call started), `waiting` (shish asked, the dialog is up), `rejected`, `done`, `error`.
  The page polls `GET /state` every 600 ms; `GET /` is the page.
- left = the round's `result.reasoning` (else its text before the call); middle = the AST as pretty JSON lines; right =
  the script that runs, its status, then the output and exit code.
- blocked highlight: the AST is of the transformed script, a blocked command is already `:`; so lines of a
  `simple_command` whose only word is `:` are marked, and the blocked `{command, reason}` list sits above the AST.
  (Heuristic; a `range` of the original command in `blocked` would make it exact: ask shish if it matters.)
- PoC (2026-12-08): `web/index.html` is `PAGE` written to a file (`UPDATE=1 qjsm tests/test-shell-ui.js`; the test fails when
  they differ), so there is one source. Opened as a file or with `?demo` it plays a built-in run (running, paused on a
  blocked `rm -rf /`, done) instead of polling. A `waiting` run pauses the view: a banner, an amber pulsing Execution pane, the
  original script with the blocked command in red (found by its text in the original script) above the safe script that runs.
- the page renders with `textContent` only: reasoning and output are model/tool text, never HTML.

`shell_execute_harness` is not offered when `shish --help` lacks `--ast-harness` (`harnessAvailable`).
`shell_parse` and `shell_splice` are pure and stay in plan mode. Test: `tests/test-shell-ast.js` (fake shish, and the real build under `bwrap --ro-bind / /` when
`~/Sources/shish/build/harness-on/shish` exists). shish is built with `-DBUILD_AST_HARNESS=ON` (default OFF);
`PHALANX_SHISH=/path` points the tool at a build that is not installed.

`spawn_agent` → `spawnAgent` (`repl.js`): isolated conversation, either another
phalanx instance found by `lib/agent/peer.js` (`findPeers`, `askPeer`) or the same
process with another model; chosen by `Delegates.rank` and recorded
(`/delegate good|bad`).

**Project directory (decided 2026-12-10).** A small sub-agent given "the project at NAME" listed `.` and read a bare
`README.md`, which the workspace root does not have (17 misses in the physical-modelling session). Two rules:

- `spawn_agent` with `files` holding exactly one directory (under the root, or absolute): that directory is the
  sub-agent's root (`subOpts.root`), and its brief says so; a bare `README.md` then finds the project's.
  More than one entry, or a file, changes nothing.
- A relative path that is missing at the root and has no `/` gets a hint when the same name exists one level down:
  `exists in subdirectories: a/README.md, b/README.md (+N more)`, at most 3 named, at most 300 directories looked at.

### Shell trace (decided 2026-12-22)

Opt-in: `PHALANX_SHELL_TRACE=/path/to/shish` names a shish built with `-DENABLE_TRACE=ON`; `run_command` and `grep` then
run through it with `SHISH_TRACE=exec,builtin,eval,expand,redir,sh,job SHISH_TRACE_TIME=1` and read what it decided.
Without the variable nothing changes (the installed shish is a release build with no trace).

- Transport: a scratch file, not a pipe. `os.exec` runs `closefrom(3)` in the child, so no pipe end is inherited; the
  child opens `SHISH_TRACE_FILE=/proc/<harness pid>/fd/<n>` instead (same user). A pipe would also stall shish whenever
  the single-threaded poll loop (40 ms) lets it fill (64 KB), and a stall is exactly what the timing diagram measures.
  The file is unlinked and read after the exit; over 64 MB the process group is killed (a runaway loop).
- `lib/shell-trace.js` (pure) parses lines `[pid:depth t=SEC.USEC] module.event(...)`, skipping any that do not match
  (shish can interleave long lines), and derives per run: `missing` (`exec.lookup` kind `H_PROGRAM`, `path=NULL`,
  errno 2, and `exec.program.execve_failed`), `unsupported` (`expand.arith.unsupported`, `parse.expect_failed`), `cmds`
  (one entry per command: kind, name, argv, source `loc`, start, duration, status) and the process tree.
- The result goes to the same rows as `lib/shell-record.js`: `shell.jsonl` `trace: { events, wall, forks, procs, ncmds,
  missing, unsupported, failed, slow }`. With the trace on, every foreground `run_command` is a row, also with exit 0
  (`false || nosuch` can hide a 127); missing commands also go to `shish-gaps.jsonl` as `kind: 'missing', source:
  'trace'`. `tools/triage.js` prints them under "Shell diagnostics" with a timing sketch of the longest run.
- Not traced: background shells and the `grep` tool. A pipeline stage that execs without a fork has no exit status in the
  trace (`status: null`; its time runs to the process's last event).

### Shell gaps (decided 2026-12-08)

`run_command` and the `grep` tool run through `shish -c`; what the model uses that shish lacks shows up as an error line of
the form `<string>:LINE:COL: ...` in the tool result. The harness detects those lines and records them, so the gaps get
implemented in shish instead of being rediscovered (127 `grep -r` failures alone sit in the session logs of 2026-11-25..29).

- `lib/shish-gaps.js` `detectGaps(output)` recognises only lines with the `<string>:L:C:` prefix (so a system tool's own
  message never counts): `X: -o|--long: invalid option` (kind `option`), `X: write error: Broken pipe` (`sigpipe`: a
  real shell is silent when the reader exits), `unexpected token ...` (`syntax`), `X: command not found|not implemented`.
- `noteShellGaps({ tool, command, output, root })` (called from `lib/agent/tool-requests.js` for `run_command` and `grep`,
  only when the shell is shish, never throws) appends one JSON row per gap to `~/.cache/phalanx/shish-gaps.jsonl`:
  `{ at, kind, builtin, option, message, tool, command, root, shParses }`. `shParses` (syntax gaps only) is the result of
  `sh -n -c COMMAND`: `true` means real sh parses what shish rejected, a real parser gap; `false` is the model's own error.
- `qjsm lib/shish-gaps.js` prints the summary: one line per `kind builtin option` with count and the last command.
- `lib/shell-record.js` `recordShell({ tool, command, output, status, timedOut, root })` is the general record, for any shell
  (also non-shish): `run_command` (foreground and background), `grep`. A run with exit != 0, a timeout or a diagnostic
  (`not-found`, `syntax`, `bad-substitution`, `permission`, `no-file`, `bad-option`, read from the merged output; stdout and
  stderr share one file) is one row of `sessions/<key>/shell.jsonl` and one `SHELL` line of `session.log`. `tools/triage.js`
  lists the rows under "Shell diagnostics"; `--tools run_command,grep` limits marks and rows to those tools.
- The `grep` tool itself runs `grep -rnE`, so a shish without `grep -r` breaks the tool: that is the first gap to close.

## 10. Failover: what happens when a request fails

**Which models a switch may pick** (`lib/failover/failover-mask.js`, decided 2026-12-27): two session settings,
both saved in `state.json` `settings`.

| setting | set by | effect on an automatic switch |
|---|---|---|
| `noFailover` | `--no-failover`, `/config session noFailover on` (acts at once, drops the mask) | none at all |
| `failoverMask` | `/model pin [MASK]`, `/model unpin` | only to matching models, even with `noFailover` |

`MASK` is a glob or a model name, or a comma list of them (any one is enough), matched against the id and its base name (after the last `/`, without `:free`); bare `/model pin`
stores the current base name, so "the same model elsewhere" is just a mask. While a mask is set `auto*` and
`fusion` never match. Every automatic switch path asks `failoverAllowed(opts)` and `mayFailover(opts, id)`; a new
path must too. An explicit `/model NAME` or `/route` outside the mask is refused.

All inside `chatRound` (`repl.js` ≈1028), in this order, each step either
`continue`s the loop with another model/route or falls through:

1. **Cooling route**: `providerHook.pf.cooling(...)` → skip to the next provider.
2. `chatRoundOnce`. On error: `classify(e)` (`provider-fallback.js`) and
   `recordLocalFailure` (`availability.js`, shadow block so the model is not
   picked again at once).
3. **Short rate limit**: the model's `availability` entry says it is back within
   120 s → wait on the same model (`waitUntil`), keeping the prefix cache.
4. **`autoSkipHook`** (`/model skip` automatically, ≤ `AUTO_SKIPS`=8 per round):
   the gateway ran out of models, an upstream failure, a gone model, a timeout, or any limit (`classify(e).kind
   === 'limit'`: 429, 402; decided 2026-12-04 after C1: a pinned model whose keys are paused answered 429 "N keys
   are paused by provider free limits", which matched none of the older texts, so with no warm standby the round
   fell to the local 4B model while 240 gateway models were ready);
   picks the **next model by rating** (`pickNext` with `rate: rateOf`, standby first).
5. **Standby**: a warm standby model takes the turn if the error is transient
   (`isTransient`).
6. **`Failover`** (bridge, pinned site only): next site + `failoverHook.handoff`
   (compacted conversation, `buildHandoff`) + `onSwitch`.
7. **`providerFallback`**: endpoint refuses/out of quota/down → next provider,
   finally local Ollama.
8. **Backoff** (`BACKOFF_SECS` 30/45/60) with everything released, then surface the error.

**The hop line (design 2026-11-25).** One automatic skip is one transcript line, not
three or four (the "no model could serve..." wave note, the skip note and the
"switching to" note used to follow each other per hop, and a run of nine hops
filled the screen). It is printed once the next model is known, in `/model skip`:

    ⇄ SPENT  REASON[: N models of P1, P2, P3 +K more][, back TIME]  →  NEXT  rating R

Rules: the spent model and the next one are named, coloured by strength tier
(`strengthColor`); providers teal, times amber, the reason red (amber for a plain
rate limit), the arrow lime; at most 4 providers are named, the rest is `+K more`;
without colour (piped) the same text. A skip typed by the user keeps its own notes
and the chooser. The `failover` event text is unchanged. A single-model hop names
the provider that served the spent model (`via`: the last request's platform, else
the only provider the gateway lists for it) as `provider/model`.

**The give-up panel (2026-11-25).** When every route failed and the round waits before
trying again (`chatRound`, backoff), the message is an amber panel in the TUI (a card
when piped or without TUI), not one long line: the
title `every route failed · waiting 30s · retry 1/3`, then one line per route
(`routeFailure`: provider dim, model by strength colour, the first sentence of the
error cut at 90 characters, the gateway's "Soonest cooldown reset" as an amber
`back in ~48s`). The full error stays in verbose mode.

**A switch to another provider or the local model does not stick (decided 2026-11-26, D11).** Each round
starts on the client the caller holds; step 1 routes it away while its route cools down (30 s to 60 min by the
kind of failure) and the transcript names the switch once (`providerNoted`). When the cool-down ends the
primary route is tried again, which is wanted: the local model is a stop-gap, not a new home. A user who wants
to stay switches the model with `/model`.

**`model=NAME` on `/brief`, `/handoff` and `/compact` (decided 2026-12-31, I9).** It names a local ollama model that
writes this one run; `/handoff-model` and the saved session stay as they are. The name is checked like
`/handoff-model`'s. On `/handoff` it implies `local=on` (without it the chat model writes). Where no model is called
(`/brief show|save|copy|report`, `/handoff for=planner`) it is refused, not ignored.

**Why the provider fallback and `/handoff-model` stay outside the one order (decided 2026-12-04, D14).** The one
next-model order (`pickNext`: standby, then best rated, steps 4 and 5) ranks models *of one gateway* by routing
score and rating. The provider fallback (step 7) is a different thing: it leaves the endpoint, and its candidate
list is the local Ollama model only (`localCandidate`, chosen from `--local-model`, `qwen3:4b-instruct`, then the first
installed model), which has no rating, no routing score and no availability entry to rank by. Folding it in would give
`pickNext` a candidate it cannot score. It is the last resort, tried only when no gateway model can answer, so it
needs no place in the order. `/handoff-model` is not a failover target at all: it names the local model that
*writes the summaries* (`/handoff`, `/compact`, `/brief`, the failover handoff;
without a chosen name `/handoff`'s local notes use `KNOWLEDGE_MODEL` when installed, `knowledgeModel()`,
the rest `HANDOFF_MODEL`: in `tools/model-compare.js` lfm3 was faster, invented fewer paths and fits the card), and it never answers the user's
turn. The two options may name the same model by default but are set independently (`--local-model` against
`--handoff-model`). Rule: a model that can answer the user's turn joins `pickNext` (it needs a rating); a stop-gap
on another endpoint stays in `ProviderFallback`; a model that only summarizes stays in `handoffModel`.

**Transient or not (decided 2026-11-26, E7).** `causeOfStatus(status, code)` (`lib/failover/cause-of-status.js`)
reads the HTTP status and the gateway's `error.code` first (`upstream_error`, `rate_limited`, 429/5xx, 401,
400/404/413/422 = the request itself is wrong); only a failure without either (a dead connection, a timeout)
is classified by the regex over its text. `isTransient`, `isTransientProbe` and `diagnose` all go that way;
probe results carry `status` and `code` for it.

**Gateway error frames (decided 2026-12-16).** An SSE stream that carries a `data: {"error":...}` frame (the
gateway's committed-headers failure) or that ends with no text, no tool call, no reasoning and no
`finish_reason` rejects as an `OpenAIError` 502, not an empty success; `isUpstreamFailure` (the text test,
`lib/failover/gateway-errors.js`, shared by the pinned and the auto paths) matches both, so a round on an
`auto` model skips the model that served it and asks the next one again.

**Mid-stream failure (decided 2026-11-26, D9).** A streamed reply can fail after text was printed: a limit,
an outage, a connection cut (`dropped after N ms`). Rules:

- A server error frame in the stream (`e.status` set) is the exception (decided 2026-12-20): its partial is not
  continued, the retry starts over and says so first (`discardNote`, 2026-12-24).
- What was printed of the *answer* is kept (`e.partial`, set by `chatRoundOnce` from the tokens it wrote);
  reasoning text is not kept, it is shown but not part of the conversation, and a failure with only reasoning
  shown simply asks again.
- The next try, on whichever route the steps above pick (the same one for a cut connection, once; another one
  for a limit or an outage), is sent the conversation plus the partial text as an assistant message plus one
  user message, `CONTINUE_PROMPT`; these two messages are for that request only, never stored in the history.
- The continuation prints without a new reply mark, right after the text already on screen, and the round's
  result is the partial text followed by the new text, so the history holds one reply.
- Tool calls are only complete at the end of a stream, so a cut one is never kept: with no answer text shown
  the round is asked again from the start; with text before it, the continuation repeats the call.
- Failures keep adding to the partial (a second cut continues after both parts). The retry of a cut
  connection is made once per round and not past the token budget; a limit or an outage goes through the
  steps above as before. `repairTurn` is not involved: the turn never failed.
- A continuation costs the whole prompt again; that is the price of not losing a long reply.

Skipped models live in `skippedModels` (Map, 10 min, `skipModel`, `releaseRecovered`
ends self-set skips when availability shows recovery) and are saved over `/restart`.

### Retries of one round (measured 2026-12-17, `qjsm usage-baseline.js --retries 2 --since 2026-12-10`)

29 turns needed 2 or more tries of one round; 26 ended ok (90%), most after 3 tries (17) or 4 (7). Retries mostly move to a
sibling model of the same family (`gemini-flash` > `gemini-3.5-flash` > ...) after an upstream error, and that works. Rule:
`chatRound` keeps its current choice (cooldown gap, wait on a short limit, sibling, auto-skip, standby, failover, at most
`AUTO_SKIPS` skips); no platform exclusion is added, because 9 of 10 retried turns recover without it. The one run of 12
tries (2026-12-12, the gateway rotating through every route with `other` errors) is the case to watch: `--retries 5` lists
such turns, and a turn with 5 or more tries is worth a `BUGS` entry.

## 11. The gateway subsystem

`lib/gateway/freellm.js` `Gateway` wraps an `OpenAIClient` pointed at a freellmapi.
Two APIs:

- **Public** (`/v1/...`, the client's key): `/v1/usage` (month ledger, `byPlatform`,
  `byKey`), `/v1/providers`, `/v1/quota-forecast`, `/v1/models` (catalog,
  `execution_status` ready/needsKey/exhausted, `context_window`).
- **Dashboard** (`/api/...`, needs a session): `/api/keys` (keys: cooldowns,
  caps, `maskedProxyUrl`, `keyless`, `modelScope`), `/api/keys/providers`,
  `/api/fallback` (+ `/routing`, `/rate-limit-usage`, `/token-usage`,
  `/penalty-inspector`), `/api/models`, `PATCH /api/keys/:id {proxyUrl}`,
  `DELETE /api/keys/:id/cooldowns`, proxy settings.

Session token: `Gateway.login()` tries `FREELLMAPI_DASHBOARD_TOKEN`, then
`FREELLMAPI_EMAIL`/`PASSWORD` (`POST /api/auth/login`), then the token of a
logged-in dashboard tab over CDP (`lib/gateway/cdp-token.js`). `gateway.dashboard` is
true afterwards; `hasLimits` says the limit APIs answer; `isBridge` marks a chat-bridge.
At start-up `--provider freellm` with a debugging browser running (`startupCdp`)
logs in as `/gateway login` does, so a missing dashboard tab is opened.

`Gateway.refresh(force)` (throttled by `REFRESH_MS`=3 s) fills `state`
(`usage`, `rate`, `budget`, `dashModels`), writes `saveQuota` (quota snapshot is
loaded first at startup, `snapshotAt` marks stale data), and runs the
**reports**: `#reportQuota` (80/95/100 % of the month budget → `emit('quota')`),
`#reportKeys`, reachability events.

Text views: `usageText`, `keysText`, `providersText`, `forecastText`,
`quotaText`, `modelsText`, plus `availability.js` `limitsText`/`limitedText`.
All tables use `fitTable` (§15) and one line per entry at any width.

`gatewayRef` (module level) is the same object as `gateway` for module-level
helpers (`modelInfo`, `ratingInputs`).

## 12. Availability, rating, exploration (choosing models)

Three data sources combine into "which model next":

### Availability (`lib/gateway/availability.js`, `loadAvailability(gateway)`)

Joins `/v1/models`, `/api/models`, the rate-limit and token-usage tables, the
penalty inspector and `/api/keys` into `av.byModel: Map<id, entry>` with
`{blocked, permanent, until, approx, kinds[], blocks[], platforms[], status,
intelligence}`. `kinds`: `rpm tpm rpd month cap cooldown ip credit tier scope key exhausted`.
`intelligence` is the best score of the same weights under any spelling
(`vendor/` and `:free` ignored): the gateway scores one provider's copy lower.
The gateway reports exhausted-ness, not recovery times: `until` is computed
(minute window ≤ 60 s, key cooldown expiry, next UTC month, daily window ≤ 24 h
marked `approx`). `IP_ERROR` (regex over the last upstream errors) relabels a
cooldown as `ip`. Learned cooldowns and local shadow blocks are persisted
(the provider file, §18). `reportChanges(av)` diffs consecutive loads and emits
"limited / usable again (pace time over / accessible after IP change)"
events; `noteIpChange()` marks an exit-address change for 15 min.

**Provider blocks (decided 2026-12-04, D5, harness side of gateway proposal 3.7).** The gateway lists a model
`ready` while its provider is `rate_limited` in `/providers`. Rule: a model the gateway calls usable becomes
blocked (kind `provider`, "the provider is rate limited") when every platform it is served by is `rate_limited`
in `/providers`; platforms `/providers` does not list count as usable, so one healthy route keeps the model
open. `until` is the earliest `resume_at` of those providers (none: no end shown). The gateway's own verdict
wins when it already blocks the model. `/providers` is asked with the other tables; if it does not answer, no
provider block is applied. Pure function `applyProviderBlocks(byModel, providers, now)` in
`lib/gateway/provider-blocks.js`, test `tests/test-provider-blocks.js`. Success: probes failing with
rate-limited on a model that was listed usable drop (measure with `usage-baseline.js`/exploration verdicts).

**Load rules (2026-11-25, measured with a fake gateway of the live size: 699 models, 1500
rows, 83 keys, `/v1/models` 359 KB).** One `loadAvailability()` blocks the loop for 0.5-1 s
(compute 250 ms, the rest decoding and `JSON.parse` of 7 responses). Callers that finish
together run their continuations back to back in one pass of the loop, so a few
concurrent loads are one multi-second freeze (the 4.8 s and 9 s stalls in the strace logs).
Rules: (1) a load that is in flight is shared by every caller (`loadAvailability(gateway)`
returns the same promise); `{ fresh: true }` is for a caller that just changed gateway
state (proxy, cooldowns): it waits for the running load, then runs its own; (2) `groupId`
is memoised per display name; (3) the IP-error regex runs once per provider row, not per
cooldown of each key. `lib/lag.js` (section 2) shows what is left.

**The timed refresh (decided 2026-12-04, D3).** Skips are released and the routing-health numbers move only when a
load runs, so `watchPace` (its 10 s tick) loads the availability when the last one is 60 s old or older, the
session is idle (`!repl.busy`) and no exploration is pending; then `drawStatus`. Never while a request or stream
runs (the 0.3 to 1 s block would stall the chunks; a failing round loads by itself anyway), never twice in a row
(`loadAvailability` shares a running load, and the age test counts any load, from whoever). No new TTL: `/api/models`
and `/api/fallback/routing` are already asked once a minute (`SLOW_TABLES`), which is exactly this period; the
other five tables (usage, limits, penalties, keys) carry the cooldowns the load exists to refresh, so they are asked
every time. A timed load is therefore 5 requests; the cost that is left is N1's. Not done: a refresh during a
request.

### Checked or not, tasks, `/ledger` (decided 2026-12-25, session analysis M1-M5, L1, C1-C3, D1-D3)

**One classifier, one state** (`lib/agent/check-state.js`): the tool loop feeds it every tool call and result; the
nudge, the turn row, the status line, the end-of-task card and `/task` all read it, none of them guesses again.

| Term | Rule |
|---|---|
| check | a command that RUNS a test or build (`make`, `ctest`, `qjsm tests/x.js`), not one that names such a file |
| code edit | a write tool or a shell write whose target is not a `.md`/`.txt`/`.done` file, `ChangeLog`, `TODO`, `BUGS` |
| `passed` | the last check after the last code edit exited 0 and that status was the script's |
| `masked` | exit 0, but of a pipe's last command or of a command after the check |
| `failed` / `unchecked` | it exited non-zero / no check ran since the last code edit |

- `run_command` adds `set -o pipefail` to a piped check when the shell has it (shish does, dash does not), never to
  other pipes: `grep x f | wc -l` must not start failing. Exit 141 (reader closed the pipe) is `masked`.
- A reply that would end a turn with `unchecked` or `masked` code is sent back once (`limits.checkNudge`, 0 off).
  Not in plan mode, sub-agents, the final round, or without `run_command`.
- The turn row gains `taskId`, `abort` (who stopped it), `check`, `shellEdits`, `files`, `guards`, `guardEdit`
  (per guard, 1 if an edit succeeded within the 6 calls after it; `tools/turn-stats.js --guards`). `verified` keeps
  its old, looser meaning (any run that exited 0), rows stay comparable.
- A **task** (`lib/session/task.js`) is a prompt and the `continue`s and corrections after it; its id is kept in
  `state.json`. `/task run FILE check=CMD` makes the harness the judge: it runs CMD after the turn, sends a failure
  back twice at most, and renames FILE to `FILE.done` only on exit 0. Without `check=` nothing is marked.
- A **job file** (nudged until `.done`) is `task*`/`improve*`, or a file the prompt says to execute; a `.txt` the
  job merely reads is data.
- `/usage` ends with today's tokens by task outcome (`spendText`); what no task accounts for is "outside tasks".
- `session.log` has every tool call. `transcript.jsonl` lines each have an id, replies included
  (`reply: true`, skipped by the web history, which has the conversation).
- `/ledger` (`lib/session/ledger.js`, `tools/ledger.js`) groups turn rows by task. `/task run`'s verdict is its
  own row (`type: 'gate'`), written after the turns, and wins over what a turn's own check said.
- Limit: `passed` means some test or build passed, also one the model wrote itself. Only `check=` is independent. Rows from before `check` say
  `not recorded`, never `unchecked`.

### Finished task files

A prompt whose job file is gone while `FILE.done` exists is not started (`finishedTask`); a commit naming a file that
is still there is only mentioned, since a commit that added the task names it too.

### Edit checks (`lib/agent/edit-check.js`, decided 2026-12-04, L1 and L2)

Rules that reject a write before it happens, in `runToolLoop`, so no file is touched and nothing has to be
undone: the model gets an `error: ...` result and tries again. A rejection is cheaper and safer than an
auto-`/undo` after the write (the journal restores whole files, and a wrong write may already have been read back).

1. **`for_each` for a repeated job (L1).** The request (the last user message that has `.request`) repeats a
   change (`repeatsChange`: every/each/all, a change verb and several targets - a counted or plural thing, a glob or
   two files, so that `all the flags` in one README is no batch - the same test that adds the `for_each` note to
   the prompt) and the model starts with `insert_above`, `edit_file` or `write_file` without having called `for_each`
   in this loop: the first such write is refused with "use for_each". Once per loop: a model that insists
   goes through on its second try, so a request that only sounds repeated is never blocked. Only where
   `for_each` is offered (not inside an item, not in a sub-agent that omits it).
2. **Item name in the anchor (L2).** Inside a `for_each` item (`opts.item`) whose text is an identifier, an
   `insert_above` anchor must contain it as a word; an anchor on a neighbouring declaration is refused with the
   line the model should have used. Items that are not identifiers (paths, phrases) are not checked.
3. **Comment-only task (L2).** `omitToolsFor` already withholds `edit_file`/`write_file` for a comment-only task, so
   nothing can be removed; `insert_above` text must then consist of comment lines (`/* ... */`, ` * `, `//`, `#`,
   blank) only, else it is refused. The auto-undo of the earlier plan is replaced by this pre-write check.
4. **`max_lines` (L2).** An `insert_above` text over `MAX_INSERT_LINES` (40, a guess: a doc block of a function is
   10 to 20 lines) is refused with the line count, because items that paste a whole copied block are the failure this
   catches. Open: tune the number from real item logs.

All four are pure (`editRejection({...})` returns `null` or `{ text, nudge }`), tested in `tests/test-edit-check.js`.

### Failed edits (`lib/agent/edit-recovery.js`, decided 2026-12-30)

A failed edit call is answered with what the next call needs, else the model turns to the shell:

- `old_string` or anchor not found: if exactly one block of the file has at least 60 % of its lines equal,
  whitespace aside, it is shown unnumbered, ready to pass as `old_string`; else the lines that hold a line of it.
  Two equal candidates show no block: a wrong one ready to copy is worse than none.
- no `path`: the file read last is named.

### Tool hardening (`tool-requests.js`, `tool-read.js`, `file-edit.js` in `lib/agent/`, decided 2026-12-08)

Rules against wasted turns; every refusal starts with lowercase `error:` (the loop and the panels test `^error`).

- `write_file` only creates: when the path exists on disk (so also when made earlier in the session) it is refused and
  the message names `edit_file` / `insert_above`.
- `edit_file` warns when `new_string` is more than 2 lines shorter than `old_string` and `old_string` is under 15 lines
  (`WARNING: You removed N lines ...`); the older per-line "REMOVED" warning stays and takes precedence.
- `read_file` never refuses an overlapping range: it returns the lines with a one-line note first. The ranges read are
  kept per file in the process and forgotten when a write tool changes that file.
- `run_command` refuses a script whose command words (not arguments, quoted text or heredoc bodies) include `nc`,
  `netcat`, `top`, `htop`, `vim`, `nano`, `less` or `more`; `timeout 5 nc ...` passes. The hard timeout is
  `runCommand`'s own default (20 s).

### Rating (`lib/gateway/rating.js`)

`score(rec, inputs)` → 0..100: intelligence (gateway score or name tier, up to
55), context window (+4..−4), learned adjustment (decays, half-life 7 days,
capped ±25) and request reliability (`reliability(ok, fail)`: −10..+10, steep near 100 %, weighted by the request count, 0 without data), latency, probe result (tier 0/1), state
now (limited −40, cooling −10, quota nearly used −8). Limit-type failures
(429, quota, cooldown) do not count against the model. `Ratings` appends to
`facts.jsonl`; `recordResult` (real requests, from `onMeta`), `recordProbe`
(exploration; transient failures are ignored). `repl.js` glue: `ratingInputs(id)`,
`ratingOf(id)` with a 5 s `rateCache` invalidated by `availability.at` and
`ratings.version`, `setRater(ratingOf)` so every list sorts "best first" via
`rateOf`. **Perf rule**: `modelInfo(id)` uses an indexed `WeakMap` (`infoIndex`);
never scan the budget rows per call (that cost 27 s once).

**Headroom (decided 2026-12-04, B3).** `quotaLeft` is per model: it sums the month's budget of every platform that
serves the model, so a model on a nearly spent provider and the same model on a fresh one look alike, and a big
provider keeps being chosen after failures (kilo took 17 of the 38 picks after a failure on 2026-11-25). Headroom is per
platform (`lib/gateway/headroom.js`): `1 - used/budget` summed over the platform's rows that have a budget
(`gateway.state.budget.models`), null when none has. A model's headroom is the best of the platforms that serve it
(the gateway can route to that one), null when no platform's is known; a platform without a cap says nothing, it is
neither good nor bad. `score()` adds a term: under 10 % left -10, under 30 % -4, over 70 % +2, else 0. The term is
small on purpose: it breaks ties between models of equal quality and moves a model only a few places, so a much
better model on a spent provider still wins. Keys cooling and the day window (requests left) are B4, which shares
this definition. Checked against the live gateway on 2026-12-04: only 12 of 47 platforms have a month budget in
`/api/fallback/token-usage`, and **kilo has none** (10 rows, `budget` 0, no `rpdLimit`, no `tpdLimit`), so this term
leaves kilo's rating alone and does not by itself lower kilo's share after failures; it helps late in the month for
the platforms that do have a cap (groq, google, cloudflare, ...). Open: a load-share term (a platform that carried
most of the recent requests is the one most likely to be limited next; `usage.jsonl` has the platform of each
request), needs a decision and the B1 data.

### Exploration (`lib/gateway/exploration.js`)

`Exploration.run(ids, makeClient, {concurrency=2, tools, deep, force, diagnose,
platformsOf, priority, onEvent, onResult, onDone})`: background worker lanes on the main loop.
The queue goes by `priority(id)` (`exploreOrder` in `repl.js`: served in the last 24 h,
then rating); a model whose platforms are all busy (a transient diagnosis with `retryAt`
in this run) is skipped, not cached (`skipped` event and count).

- **Tier 0** (`probeUsable`): one tiny request with a `ping` tool (does it answer,
  call tools, how fast). **Tier 1** (`probeDeep`, only for `deep(id) > 0`, i.e. the
  30 best rated, `deepFor` in `main`): a fixed synthetic compacted conversation
  (`lib/gateway/probe-context.js` `buildProbe`: system prompt, summary with filler, harness
  tool schemas, three "needles" at 10/50/90 % depth) sized to a quarter of the
  model's window (`deepBudget`, 1.5k–12k tokens); it must report the facts in
  one `report_findings` call (`grade`). Budget 1500 reply tokens, one retry with 3000 when
  the reply was cut off at the limit after all facts were recalled. Result in `entry.deep`.
- **Failures are diagnosed in the worker** (`opts.diagnose` = `diagnoseModel`,
  `lib/agent/diagnose.js`): error text + the gateway's state for the model, provider
  and keys; a "flaky" verdict (second try answers) re-runs the probe. Stored:
  `diagnosis {cause, detail, transient, retryInMs, steps}`, `retryAt`.
  `isTransientProbe(e)` (busy provider) → no rating penalty, retry in 10 min;
  a real failure retries after 1 h (`FAIL_TTL_MS`) and keeps the model out of the
  startup list; tier-1 failures retry after 6 h.
- `fresh(id)` / `needsDeep(id)` decide what is probed again; `force` (sweep) ignores the cache.
- Results: `probe` lines of `facts.jsonl`, key `ORIGIN|MODEL`; `setLive` adds reachability/limit state in memory only.

Wiring in `main()`: `exploreEvent` (events + one live panel per worker lane,
verbose-only), `explored` (rating update, standby fill, `considerTakeover`),
`refreshExplored`, `showLikelyRoutes` (startup panel: 8 best rated, probe column
fills in), `/model health`, `/model explore PATTERN` (sweep), `/model sweep`.

### Scopes

`keyScope` (`/model key:ID,...`, restricts to models a key reaches,
`lib/gateway/key-models.js`) and `modelScope` (`/model a,b,c`) combine in
`inKeyScope(id)`; `pickNext(..., {allowed: inKeyScope})`, the likely-routes list,
standby and takeover honour it. `inKeysOnly` (key scope alone) is used by the
sweep so a sweep can find models outside the list.

## 13. Standby, takeover, handoff, compaction

- **Standby** (`--standby`, `lib/failover/standby.js`, `refreshStandby`/`standbyHook`): the
  model the gateway would pick next (by rating), pinned and probed so it is warm;
  `/standby`. Used by failover step 5 and as a sub-agent model.
- **Takeover** (`considerTakeover`, `lib/failover/takeover.js`): when `explored()` finds a
  tool-capable model that `betterReason` calls better (stronger tier, or
  ≥2× faster) *while a request runs*, the running model and its sub-agents pause at their next step (`holdAtStep`)
  (`takeoverHook.hold`), the candidate gets a compacted handoff, says what it
  would do (`stepText`), the user is asked (`repl.choose`), then the model is
  switched. `--no-takeover` disables; declined models are not proposed for 30 min.
- **Handoff / compaction** (`lib/failover/handoff.js` `buildHandoff`): base messages stay,
  last N turns (`--handoff-turns`) verbatim with big tool results clipped, older
  turns summarised by a *local* Ollama model (never the exhausted site; a plain
  `digest` if it is unreachable). `compactHook` runs it at `--compact-at` % of the
  window or on `/compact`; `handoffHook` is `/handoff-model`.

## 14. Proxy and IP handling

Why: keyless providers and some keyed ones limit per IP address.

- `lib/gateway/proxy-probe.js`: reads/sets the gateway's upstream proxy, measures its
  overhead (`measure`), asks the exit address (`exitIp`), and `newExit` opens the
  Tor control port itself (`AUTHENTICATE`, `SIGNAL NEWNYM`, `QUIT`; no script).
- `lib/gateway/ip-check.js` `externalIp`: direct or via SOCKS, several "what is my IP" hosts.
- `lib/gateway/ip-fix.js`: `ipCandidates` (keyless keys with limited models),
  `ipProxyTargets` (keyless keys, and the keys of a provider with several keys only while it is IP-limited), `ipProxyReleases` (those keys back to direct),
  `setKeyProxy`, `clearCooldowns`.
- `main()`: `/proxy [on|off|exit|keyless [apply|clear|fix]|auto]`; `fixKeyless`
  (route keys through the proxy, NEWNYM, probe the new address, clear cooldowns,
  test one request per provider, a second round if needed); **`autoProxy`** (default
  on; startup + when a platform turns IP-limited + every 5 min; targets: keyless keys, keys of an IP-limited multi-key provider, releases of the latter 30 min after the limit; only if the proxy
  answers; `--no-auto-proxy`); `watchPace` (every 10 s, "pace time ran out" events)
  and `recheckAfterIpChange`.
- **Automatic exit change**: `autoExit` (called by `watchPace`) asks Tor for a new exit when every
  keyless provider is exhausted (`keylessExhausted`), at most every 10 minutes (`AUTO_EXIT_GAP_MS`),
  prints the `ip-pane` panel and schedules `exploreKeylessAgain` (a background probe of the unverified
  keyless models); the Tor control host is `torHost(socksUrl)` (`TORHOST` wins). Off with
  `--no-auto-proxy` or `/proxy auto off`.
- The net pane marks each connection `SOCKS`, `DIRECT` or `SOCKS/DIRECT` (`netRoute`).
- Limits of the detection (see `TODO.md`): "per IP" is inferred (keyless flag,
  error text matching `IP_ERROR`); the gateway exposes no per-IP flag.

## 15. The terminal UI

### `lib/tui/tui.js` `Tui`

Rows: transcript scroll region on top; a rule with the activity (spinner);
input rows (grow with text); status rows (3). Everything printed with
`console.log` while the TUI is active goes through `Tui` into a flat history:

- `#hist` lines with parallel `#kinds` (0 always, 1 verbose-only, 2 compact-only)
  and `#owner` (panel id). `setVerbose(on)` switches views, past lines included;
  `write(text, kind)` appends.
- **Panels**: `openPanel(text, kind)` returns an id, `updatePanel(id, text)`
  splices the lines and repaints at most every `REPAINT_MS`=120 ms.
  `repl.js` wraps them: `showPanel`, `keepPanel` (full text for `/view N`),
  `livePanel` (returns `{n, update}`), `backgroundReport` (live "loading …"
  panel, then the result).
- **Repaint rule (decided 2026-12-04, H2, less flicker).** `#drawHistory` and `drawPane` write only the rows
  that differ from what they painted last (`#shown`, `#paneShown`: the clipped row text), and a row is written
  as its text followed by an erase to the end of the line, never erased first, so a changed row is never
  blank on screen even without synchronized output. The caches are dropped (the next paint writes everything)
  whenever something else changed the cells: `write()` (the terminal scrolled or wrote into the rows),
  `#layout` (resize, input rows, resume after a full-screen view), `setPane`, and a box drawn by
  `setOverlay`. A panel update whose lines are the same as before returns without a repaint
  (`updatePanel`), and the prompt listener of `ChatREPL` sets the prompt once per turn of the loop however many theme
  changes came in (the palette listeners stay synchronous: derived colours must be current at once).
- **No terminal scroll with a pane (decided 2026-12-09, flicker).** The scroll region is as wide as the screen, so a
  scroll moves the pane's cells too, and the pane had to be painted again after every new line (VTE 0.76 has neither
  synchronized output nor left/right margins). With a pane open, `write()` does not emit the scrolling newline: the
  transcript columns are drawn again from the history (`#rowsFrame`), each row padded with spaces to the transcript
  width instead of erased to its end, so the pane's cells and its cache stay valid. An erase in the text (`ESC[K`) can
  still reach the pane; then the pane is drawn again in the same write. `#shown` remembers whether it was painted with
  a pane. Cost: about one screen of the left columns (3 KB) per scrolled line.
- **A calm net pane (decided 2026-12-09).** Cards keep the order the connections were first seen in (`stableOrder`), not
  "running request first"; a running request shows whole seconds (`<1s`, `7s`) and its meter moves once a second; the
  pane is redrawn at most every 250 ms (`PANE_MS`). Counters and rates change on the 1 s poll only. Trade-off: a running
  request on a card below the visible part of the pane is not pulled to the top.
- **Resize and /redraw draw everything again (decided 2026-12-10).** After a resize the terminal reflows what is on
  screen (a phone's keyboard opening shows it: broken box borders, stray pieces); erasing only the bottom area left
  that in the transcript. `Tui#redraw()` clears the visible screen, sets the scroll region, re-wraps the history at
  the new width, and draws the history, the pane, the rule, the status and the prompt again from memory (the scrollback
  above is not touched). `resize()` is `redraw()` after the new size is read and the overlay dropped (its owner draws
  it again); `/redraw` is `redraw()` on demand, for a terminal that garbled the screen without a resize. A full-screen
  view (held) defers it to `resume()`.
- **Re-wrap on a width change (decided 2026-12-09).** `#hist` holds rows wrapped at write time, so a pane opening or closing
  (`setPane`) left the old text at the old width: after `/split off` the transcript stayed half as wide. The rule: `Tui`
  keeps `#soft[i]`, true when row i ended because the text hit the width (not at a `\n`); on a width change
  `lib/tui/rewrap.js` (`rewrapRows`, pure) joins the soft rows back into logical lines and wraps them at the new width,
  and the transcript is drawn again from the history (`#drawHistory`). The SGR in effect at the end of a row carries to the
  next, as in `write()`. Rows of a live panel (owner id) are left as they are: a box does not re-wrap, it is clipped.
  `resize()` is meant to use the same function (the terminal's own reflow is what it relies on today).
- **Split pane** (`setPane(fn)`, `drawPane`): right-hand column (≥80 cols);
  content from `paneLines` (`repl.js`): `diff`, `git`, `status`, `net`.
  `/split [diff|git|status|net|off|next|prev]`; keys in `ChatREPL`:
  F2/Shift-F2, Alt-1..7, Alt-0, Alt-\\, Ctrl-X d/g/s/n/q/c/r/o/Tab (`SPLIT_CHORD`).
  `tui.width` excludes the pane; use `panelInner()` for table widths.
  A pane with more lines than rows shows a scrollbar in the last terminal column (decided 2026-12-28); the pane
  function is then asked again for one column less. Its thumb can be dragged with the mouse; a press on the track
  brings the thumb there (`grabScrollbar`, `dragScrollbar`).
  Each view keeps its own scroll position (decided 2026-12-28), also over a restart (`settings.paneScroll` in
  state.json, written after a command and by `flushState` at exit and `/restart`); the view that was open is opened again at the start (`settings.paneView`, '' = closed,
  `reopenPane`). `setPane(fn, view)` restores the position; `keepPaneScroll()` is called before the content changes, or the new view's length would clamp the old offset.
  `net` reads (the status pane no longer shows sockets, 2026-12-10) the process's sockets (`ownSockets()`, synchronous, no child process; decided 2026-12-08,
  replaces the `ss` polling): `LWSContext.sockets()` (rule of 2026-11-26: the harness has no reference to the
  contexts its clients create, so the static is the way in) gives each connected socket, and its `tcpInfo` getter
  `{ state, bytesSent, bytesReceived, rtt, bufferedAmount }` (kernel TCP_INFO, cumulative) the counters. An entry is
  `{ kind: 'tcp', state, local, peer, sent, received, rtt, lws: { id, protocol, buffered } }`; sockets without
  `tcpInfo` or `peer` (UDP, UNIX, a listener) are skipped. Dropped on purpose (user decision, "Option C"): unix
  sockets and the queue sizes (`recvQ`/`sendQ`), and sockets of other threads' runtimes or of other processes (only
  the lws contexts of this process are metered, as before). Polling rule (`pollDelay`): 1 s while a request is in
  flight (the panes show live traffic), 3 s while idle; a poll is only property reads. Rates are computed from the
  time between polls, so the interval does not change their meaning.
- Drawing: `drawRule`, `drawStatus`, `drawInput`/`drawEditor`, `ensureInputRows`,
  `suspend()`/`resume()` around the pager (alternate screen).

**Screenshot and recording.** The terminal is never read back. `Tui.screenText()` rebuilds the screen from what was
drawn (history rows, and the kept pane, rule, input and status rows), so a new screen area must keep its rows there
too. The recorder taps `ttyWrite` (`terminal/internal`), so output must go through it to be recorded; `record()` of
`terminal/capture` is not used because it holds the whole cast in memory until the end.

### `lib/tui/chat-repl.js` `ChatREPL extends REPL`

- `handleCmd(expr, from)` (submitted line): queueing while busy (`#queue`,
  `restoreQueue`, `dropQueued`, `flushQueue`, `pickQueued`), steering (`Ctrl-X Ctrl-S` → `sendNow`, stop words
  cancel the request), `onImmediate`/`immediate` (instant commands run beside a
  running request), `/model NAME` while busy switches and re-sends.
- `runNow(line)`: run a command from a shortcut key at once.
- **Dialogs**: `choose(question, options, {view, drop})` — options are strings or
  arrays of cells (aligned columns, `drop` = column indexes dropped first when
  narrow, selected row highlighted, long lists scroll with PgUp/PgDn/Home/End),
  `confirm`, `ask`. A control-socket line answers a dialog too.
- `openPager(title, text, {select})` → `Pager`. Select mode: cursor, marks
  (space, shift+↑↓ range, `a`, `c`), actions (`Enter`, `e`), column filters
  (←/→ focus a header, type to filter, Backspace, Ctrl-U, Esc Esc) with the
  table rebuilt by `select.build({rows, focus, filters})`; only visible rows are
  decorated (the cut is the slow part).
  **Selecting many rows (decided 2026-12-04, asked for `/model health` filtered to `usable`).** Every way of
  selecting **marks the rows directly** (the box turns `◉`); there is no second "selection" highlight, and space
  stays the toggle of the one row under the cursor. Keys: Shift+↑/↓ one row, Shift+PgUp/PgDn a page and Shift+Home/End to
  the ends extend the range from where it started (the rows between the start and the cursor, marks made before kept);
  Ctrl+A marks every visible row (like `a`; the rows a filter hides are not touched). All of them also work while a
  column filter has the focus: they leave the header and act on the filtered rows at once; typing, Backspace, Ctrl-U
  and space-as-text stay in the filter. Mouse (a pager with `select` asks the terminal for drag reports while it is open,
  sends the mode again every `MOUSE_REASSERT_MS` as the theme editor does, and gives the TUI's click mode back on close):
  a left press moves the cursor to the row, Shift+press extends the range from the cursor to the row, Ctrl+press toggles
  that row, a left drag marks the range from the pressed row to the row under the pointer; the wheel scrolls as before.
  Not done: dragging past the top or bottom edge does not scroll, no "select all" entry in the context menu (it does
  not open in a pager), clicking a header does not focus its filter.
- Keys registered in the constructor: Shift-Tab/Alt-Tab (mode), Ctrl-O (verbose),
  Ctrl-X chords, PgUp/PgDn, split keys. **`ChatREPL` has exactly one
  `handleKey`** (§22); chord and dialog logic live in it.

### Rendering helpers

- `lib/look.js`: palette (`STOPS`, `ACCENT`, `WARN`), `note(text, kind)`,
  `card(emoji, title, items, colour)` (title + indented bullets),
  `panel(title, text, cols, {max, more, border})`, `meter`, `quotaCell`, `pctCell`.
- `lib/session/usage-stats.js` **`fitTable(width, make, flex, drop)`**: `make(bar)` returns
  rows with meters of `bar` cells; meters shrink (6, 3, 0), flexible columns
  (indexes in `flex`) are cut with an ellipsis (ANSI-aware `cut`), columns in
  `drop` disappear in order. Rule: **one entry, one line, at any width**.
  Use it for every table; `formatTable` only for fixed-size output.
- `repl.js` helpers: `fgHex`, `strengthColor(tier)`/`tierOf(id)` (the rainbow of
  `/model list`: model names are coloured by strength everywhere),
  `leftCell(id)` (what is left of a model), `likelyModels` (picker candidates).

### Verbose and events

`ui.verbose` (Ctrl-O): full tool results, every request/response with headers,
reasoning, raw content (`lib/tui/rawcolor.js`). Background events
(`lib/events.js`: `emit(kind, text, level)`, kinds `explore gateway quota key
failover standby takeover rating proxy`; levels good/info/warn/bad) go to a ring
buffer (1000), `/events`, and — through `setSink` — to the transcript tagged
**verbose-only**. `decorateExplore` gives explore lines emoji/colour; `setNamer`
colours model ids by strength.

**Replies to remote commands (decided 2026-12-30).** The output of a slash command sent by a control client (ctl,
web) goes to that client only: not to the main panel, the transcript or the other clients. The terminal still shows
the echo line, so the user sees who asked. Prompts, `!` shell lines, `/restart` and commands that start model work
(`isTurn`, lib/commands/run-line.js) show as typed ones do, as do the slash commands that ask a model (`/brief`,
`/compact`, `/handoff`, `by=`): capturing one for its whole run would swallow the output of commands beside it.
**A client's command opens no form, pager or viewer at the terminal** (decided 2026-12-30): while `runtime.remote`
counts one, `/view`, `/model health`, `/sessions`, `/js view` print their text. Questions (`choose`) still open: a
client answers them (`ask_open`). `reportLine`/`reportBusy` take the client's `reply`.
So a command prints with `console.log`; it opens no panel when `runtime.remote` is set, and a late report
(`backgroundReport`) settles after its reply, because the client leaves once the line is done.

**Raw view (Ctrl-W, TUI).** The transcript area shows the wire instead: request and status lines with their
headers, one JSON value per line, XML, binary as hex. The three model clients record it (`lib/wire/wire-log.js`,
a `RequestLogger`); authorization, api key, cookie and token values are never recorded. It is a capped buffer in
memory (1 MB, a long body keeps head and tail), not the debug log. The transcript goes on being written and is
drawn again on the way back; the input line stays. Traffic of worker threads is not in it.
In the raw view Alt-W turns line wrapping off and on (off: one row per line, cut with `…`) and Alt-C the colours
(decided 2026-12-30). Both start on, last for the session and do nothing outside the raw view.
Only the chat exchange is shown; other requests (model lists, a gateway's admin API, which would drown it) are kept
but hidden until Alt-H, and are the first to leave the buffer (decided 2026-12-30).

**Views (Alt-V, TUI).** The main pane holds the conversation only. Gateway events, exploration and probe messages go
to a status view, a sub-agent's lines to an agents view (`toView(name, text)`; without a TUI they are printed as
before). Something new that is not part of the conversation goes into a view, not `console.log` (decided 2026-12-30).

### Status bar (`statusLines`)

Left: mode, project path; centre: effective model (`routeName`), routed-via,
provider; right: context meter. Second row: last usage, last error (shown 90 s,
then a failure count), session totals, quota meters, key/model scope marks,
routing health. Third: hints.

### Folded panels (decided 2026-12-30)

Alt-R folds the reasoning panels, Alt-A the planner and sub-agent panels, past ones too; the same key opens them.

- A folded panel is one line: title, size, lines, ~tokens, what it holds, `/view N`.
- "What it holds" is guessed from the text by `lib/content-kind.js` (markdown, JSON, code per language, diff, tool
  calls, files, quoted reasoning). A heuristic: a wrong guess only mislabels the line.
- While reasoning streams, the line shows size only (detection on every chunk would cost the event loop).
- State is per run (`lib/tui/collapse.js`), not persisted. Panels replayed from a resumed session do not fold.

### Tool lines open on a click (decided 2026-12-30)

In the compact view a click on a tool's call or result line opens it into a box, a second click closes it.

- The call line and the result line fold separately; neither moves to the other. The box holds the call and the result
  (a file change: its diff), about half the screen at most, `/view N` for the rest.
- The lines stay console output (`Tui.panelOf`), so ctl clients still get them.
- Replayed lines fold too; their box is built from the saved message (`replayEntries` gives `fold`), without `/view`.
- In the verbose view the tool's box is always open and a click on it opens `/view N`.

## 16. Commands: how they are wired, how to add one

A slash command touches up to six places:

1. **`runLine`** (`repl.js`): `if(prompt === '/x' || prompt.startsWith('/x ')) { ... return; }`.
   Keep handlers short; put logic in a `lib/` module and test it.
2. **`HELP_TEXT`** (one line per command, argument syntax first) — `/help` and
   `doc/22_MANUAL.md` must agree.
3. **`HELP_SECTIONS`** (the `/help` grouping) and **`REPORT_COMMANDS`** (commands
   whose output is shown as a report panel).
4. **`INSTANT`** regex list in `lib/tui/instant-commands.js`: commands that may run
   while a request is running (read-only views, flags). `GATEWAY_VIEW` routes
   `/gateway ...` to `reportLine` → `gatewayView` → `backgroundReport` (non-blocking).
   **Rule (decided 2026-12-30): a command waits only when it needs the main model, changes the conversation
   (messages, undo stack, summary) or ends the process.** Everything else runs at once, settings included
   (`/delegate`, `/mode`, `/think`, `/limits`, `/route`); what it needs from the network is asked asynchronously.
   Waiting: `/clear /reset /undo /compact /handoff /brief [NAME] /each /goal TEXT /task run|check /system TEXT
   /skill NAME|off /restart /provider NAME /tools probe /proxy keyless fix /tandem run /triage handoff
   /report by=`, and the bare forms `/agent /review /image` (a form takes the keyboard). `/say` and `/agent MODEL`
   send to another model, so they run at once too. `tests/test-instant-commands.js` fails for a command of
   `/help` that is in neither list. An id of an agent is reserved while its planner opens.
5. **`completeArgs(cmd, args, word)`** (Tab completion), plus the `case '/x':` list.
6. **`doc/22_MANUAL.md` and `TODO.md`** (project rule: update the subproject `TODO.md`
   whenever work changes the state of what it describes).

Slow commands must not block: use `backgroundReport(prompt, async () => text)`
(live panel) or a worker + `emit`. Output while a request streams goes straight to
the transcript; do not open a panel that captures stdout in an instant command.

### How to add a limit (`lib/agent/limits.js`, decided 2026-12-17, plan `doc/03_LIMITS.md`)

1. Add the name to `LIMITS` (`value`, `group`, `text`; `off: true` when 0 switches a detector off, `min: 1` when 0 makes no sense).
2. Read it with `limitsFor(opts, profileNow)('name')` (or `limitOf('name')` for a module default); a count against it goes
   through `hits(count, limit)`, so 0 means off. A message that names the number takes it from the same call.
3. A model profile may hold the same key (`stopGate`, `maxStale`, `maxNudges`, `readBytes`, `cmdBytes`): it beats `settings.json`
   and the default; a `/limits set` value beats the profile.
4. A test in `tests/test-limits.js` pins the default; `/limits` and the completion pick the name up by themselves.

`/brief show`, `save` and `copy` run at once, beside a running request (also a running `/brief`): they only read
the stored brief, so there is nothing to wait for (decided 2026-12-28).

### Command forms (`/brief`, `/handoff`, `/agent`, `/review`; decided 2026-12-27)

**The command line is the only state.** A form is read from the line and writes back to it; it holds only focus and cursor.

| Layer | Where | Rule |
|---|---|---|
| declarations | `lib/commands/spec/` | plain data; `commands.js` has every command, one file per typed command; `lib/commands/declared.js` generates dispatch matching, usage errors, completion and `web/commands.js`; a new command needs an entry there and a row in `commands/index.js` (`31_COMMANDS.md`) |
| data model | `lib/form.js` (`Form`) | fields and the line grammar; `read`, `write`, `kept`, `dialogFields`; no tty, no DOM |
| one per form | `lib/form/{brief,handoff,agent,review}.js` | subclass: faults, colors (fields: `lib/commands/spec/`); `lib/form/index.js` picks the form of a line |
| forms without a line | `lib/form/{config,selector}.js` | same field shape; `/config ?` and the selector of `/model next`, terminal only |
| TUI panel | `lib/form/tui.js` (`FormView`), docked by `FormDock` (`lib/tui/form-view.js`) | modal (bare command, Run executes), docked under the live prompt |
| TUI questions | `lib/form/dialog.js` (`optionDialog`) | `choose()`/`ask()`, for a terminal without the panel |
| web | `lib/form/web.js` | native controls above the composer; needs no `terminal/form` |
| widget | qjs-modules `terminal/form` | stateless `form()`/`formKey()`; knows nothing about commands |

- a form is data plus the methods of `Form`; renderers take fields and values and never name a command
- one-shot choices (resume picker, approvals, context menu) are not forms and stay where they are
- each form declares its fields in word order, with how each is written (`as`: word, flag,
  key, rest, tail); one reader and writer serve all commands. Faults still come from the real parsers
- `writeForm` edits only that option's words: what the form does not show stays as typed
- a value equal to the default removes its word; a new word goes where the grammar wants it
- typing re-reads the form and never rewrites the line; a form key rewrites the line, then re-reads it
- partial input (`mode=au`) is a fault on that field, not a rewrite
- the field specs are plain JSON (no functions), so both views draw the same table
- the last values are per session (decided 2026-12-28): `forms.json` in the session's cache directory for the
  terminal, `localStorage` keyed by session name on the web; `keptLine` drops the one-time words
- web only: a field with `spin` (a count) is a spinbox, a text box with -/+ and Up/Down, never `type=number`, which
  cannot hold `6k`; a choice is the session chooser's drop-down (button, search box, list), never a `<select>`
- the web page imports `lib/form/web.js` itself: the server maps `lib/...` to the source or installed copy of the
  pure files (`shared` in `web/server.js`), so their relative imports resolve in the browser. They must stay free of
  qjsm modules
- on the web a bare command opens the form instead of being sent; Send again runs it
- under a typed line with a form, only Up and Down are the form's: Tab still completes and Shift-Tab still cycles
  the mode. A recalled, unedited history entry keeps Up/Down for the history
- a command line with a form is never multi-line: the buffer is collapsed to one line when the form shows

## 17. Control socket, peers, delegation

`lib/agent/control-socket.js` `ControlSocket`: a Unix socket `$XDG_RUNTIME_DIR/phalanx/o<pid>.s`
plus `<pid>.json` (name, model, root). Client → server: lines of input (Ctrl-X
Ctrl-S prefix steers). Server → client: JSON lines `hello accepted output
waiting ready info activity`. `activity` phases: `request reasoning answer
toolcall toolresult idle`. Started by `--listen` or `/remote-control`
(`startControl` in `main`). `control.event/update/activity` calls are scattered
through `chatRound*`, `runToolLoop`, failover (`providerHook.announce`).
`ctl.js` is the client; `lib/agent/peer.js` lets one session hand a task to another
(`findPeers` on the same root, `askPeer`), used by `spawnAgent` and `/delegate`.
`--worker` makes a session a delegate target.

Sockets (decided 2026-12-24): `control-socket.js` and `peer.js` use `Bun.listen`/`Bun.connect`
(real Bun, or qjs-lws under qjsm) and import only `node:` modules, so both run on either.
- A listener binds `PATH~N` and is renamed to `PATH`: the late `stop()` of a closed one unlinks only its own name.
- Bun takes only part of a large write: all sends go through `outbox` (`lib/agent/unix-socket.js`).
- A path over 107 bytes is checked there, before lws or Bun see it.
- qjs-lws writes and closes on a later turn of the loop: `ControlSocket.close()` stops the listener
  50 ms later, and `restartNow` waits 100 ms before its blocking `exec`. Lines sent in the same tick
  as `process.exit` are lost under qjsm.
- `ctl.js` is the same: it runs on either, and writes its output with `writeSync`, so an exit right after loses nothing.

### Optional delegation (2026-12-15)

Decision: the primary stays on its own provider (agnes through the gateway); local Ollama models
are its workers. `DELEGATE_NOTES` says "you can" and explicitly states "Delegation is optional:
you may always read, edit, and run commands directly." The `DELEGATE_REQUIRED` constant and the
mandatory rule ("docs MUST go to spawn_agent") have been removed. Delegation is now always optional;
models may invoke `spawn_agent` when helpful but are never forced to. The `withDelegateNote` function
adds the delegation note once after a custom `/system` text (idempotent: never duplicates). The
read-only streak nudge in `createReadStreak` encourages direct action ("answer from what you have, or
make the needed edit/run the check now") instead of pushing `spawn_agent`. `/delegate add|remove`
refresh the system prompt, as `on|off` do.

### Web image upload (2026-12-18)

`web/upload.js` + `POST /upload` in `web/server.js`: the page sends an image (raw body) and gets a path under
`$XDG_RUNTIME_DIR/phalanx/uploads`; the `input` message then carries `files`, and the server forwards `submit` + `files`
to the session socket (`submitOf`, `openControl`), the route `phalanx-ctl send --attach` uses. The page offers it only
when the model in use has `img` in its `/model` row (`seesImages` in `web/app.js`). Design: `doc/09_MODALITIES.md`,
"Images from the web page". Gotcha: qjsm's `fs` default export has no `rmSync`; import it by name. Test: `tests/test-web-upload.js`.
A turn that is dropped (interrupted, failed, `/model` while busy) gives its attachments back with `AttachStore.restore`,
because the line runs again with the same `[Image #N]` labels and `take` would find nothing.

### Report commands while a turn streams (2026-12-18)

`onImmediate` (`lib/boot/repl.js`) runs a busy-time command through `reportBusy` (`lib/tui/session-ui.js`): the panel
of a report command (`REPORT_COMMANDS`) goes to the web and the control socket as when idle. It captures `stdout.puts`
only until the command's first await: the stream of the running turn writes through the same `stdout.puts`.
Test: `tests/test-report-busy.js`.

### Web pictures (2026-12-30)

`web/image-ui.js` draws the `image` and `image_job` events and the picture panel; it only writes `/image` lines into
the input (`web/image-lines.js`), nothing is sent from there. `web/server.js` serves `/pictures` and `/picture` through
`web/pictures.js`: only files the history names or uploads. Design: `doc/28_IMAGES.md`. Test:
`tests/test-web-pictures.js`.

### Web slash popup (2026-12-11)

`web/commands.js` (`SLASH`: name, synopsis, description, argument words) feeds the popup that opens above the web input
when the line starts with `/` (`cmdMatches`, `paintCmds` in `web/app.js`; the command forms take its place for
`/brief`, `/handoff`, `/agent`). A new command goes in `HELP_TEXT` and in this
table; `tests/test-web-commands.js` fails when a `HELP_TEXT` command is missing from it.

### Web UI follows the TUI theme (2026-12-09)

Decision: the web UI draws its panes in the colours of the TUI theme (`lib/palette.js`, `theme.json`),
not in colours of its own. The session sends `{type:'theme', data}` over the control socket (`panelTheme()`:
per panel type `{mode, border, fill}`) right after `hello` and on every theme change; `web/server.js` relays it;
`web/app.js` sets `--p-<type>-ink` (the border colour, for labels), `--p-<type>-line` (border, or the fill when the
mode has no border) and `--p-<type>-bg` (the fill, `transparent` when the mode has none) on `:root`, with `.` in the
type name written as `-` (`net.model` -> `--p-net-model-line`). `style.css` uses them with the old colours as
fallbacks, so a page without a session looks as before. Mapping: thinking -> reasoning entries, tool -> tool entries
and code fences, error -> error cards, net.* -> the net pane cards (the web sees only model, cdp, http, tcp).

### Web UI follows a restarted session (2026-12-11)

Decision: a session id is the pid, and /restart gives the session a new pid under the same name. Two ways the page
catches up: `web/server.js` (`follow`) waits up to 10 s after a session socket closes for a live session of the same
name and sends `{type:'session_moved', session_id: old, to: new, list}`; `web/app.js` (`followRestarts`, on every
`sessions_list`, polled every 5 s) does the same when an attached view's id has vanished. Both call `moveView`,
which drops the old view and selects the new id (attach, history replay). A session that really ended still shows
`[session NAME closed]`, after the 10 s.

### Web UI re-attaches after a reconnect (2026-12-25)

Decision: the server holds the session sockets per WebSocket, so a new connection has none. `web/app.js` remembers on
`onclose` which views were attached and, on the next `sessions_list`, drops and attaches each anew (history replay).
`web/server.js` sends a prompt to the gateway (`ask`, model `auto`) only for the `local` mock session; a line for a
real session without a socket is refused with a message, never answered by a model that lacks the session.

### Web UI load bar (2026-12-11)

Decision: opening a session in the web console that takes more than a moment (reading the saved conversation,
drawing it) shows one overall progress bar in the header, right of the session picker (`#loadbar`), and the input
is locked until it reaches 100%. `web/server.js` (`attach`) sends `{type:'load', session_id, pct}`: 15 before the
history is read, 40 with the `history` message, 100 when the session socket is open (or the attach failed).
`web/app.js` (`setLoad`) draws the history in chunks of 25 messages (`history`, 40 -> 95), so the bar can paint; the
messages of one session are handled in order through `v.q`. A load that gets no 100 within 30 s unlocks anyway.
Other slow work uses the same `setLoad(v, pct, label)`.

### Async prompts (2026-12-08)

An approval or question (self-edit, write, run, AST filter, `ask_user`) is a
*pending prompt* in a `PromptBroker` (`lib/agent/prompt-broker.js`), not
state hidden in the TUI. `ChatRepl.choose/ask/confirm` open one and await its
promise; the TUI dialog is only one view of it.

| direction | message | meaning |
|---|---|---|
| server → all | `{type:'ask_open', promptId, kind, title, message, options, detail}` | a prompt opened; `kind` choose\|confirm\|ask; `detail` the command or diff text |
| client → server | `{"type":"ask_reply","promptId":"p3","choice":0}` or `"text":"..."`, optional `"note"` | one JSON line; `ask_respond` is an alias |
| server → all | `{type:'ask_resolved', promptId, by, choice?, text?, note?}` | settled once; every client closes its view |
| server → sender | `{type:'ask_error', promptId, error}` | unknown or already settled (idempotent: the first reply wins) |

- A client that attaches while a prompt is open gets its `ask_open` right
  after `hello`, so the page can show it.
- A plain-text line from a client while a `choose` dialog is open still
  answers it (the old path); it settles through the same broker.
- `waiting` stays (old clients, `peer.js`, `ctl.js`).
- A reply never blocks the event loop: it calls the broker, which settles
  the promise once; the opener tears its own UI down in the settle callback.
- Whether a prompt opens at all stays with `needsApproval(mode, tool)`:
  `auto` never opens one, `ask` does. The broker does not decide that.
- Where it lives: `ChatRepl.choose/ask/confirm` open the prompt and settle through `prompts.reply` from every path
  (dialog key, readline line, plain remote line, `ask_reply`, cancel), so `ask_resolved` always fires; the TUI
  teardown runs in the settle callback. `repl.js` sets `repl.onPromptEvent` (to `control.event`) and hands the
  broker's `reply`/`pending` to `ControlSocket` (5th constructor argument). `#onAbort` (Ctrl-C, Esc×3, steer, stop)
  calls `cancelAll('cancel')` first, the cleanup handler `cancelAll('exit')`.
- One prompt at a time: `#dialog` is a single slot (tool calls run one after the other); `finish` only clears it
  if it is still its own. Concurrent prompts would need a queue of views.
- Web monitor (decided 2026-12-08): three panes, `#pane-reasoning` (reasoning, answer), `#pane-tools` (tool calls,
  write cards, asks), `#pane-execution` (the rest); `PANE_OF` in `web/app.js` routes a block by its class.
- Clients: `web/app.js` draws an `ask` card in the Monitor view (`ask_open`), sends `ask_reply` through
  `web/server.js` (`by:'web'`) and locks the card on `ask_resolved`; the old `\x1e` AST modal closes with it.
  `spin()` draws the spinner line (`#spinner`) of the shown session from `activity` phases, with the quips of
  `lib/tui/quips.js`, which the server serves to the page (an install copies it next to `console.html`).
  `phalanx-ctl asks` lists, `phalanx-ctl reply ID ANSWER` answers (`by:'ctl'`). Sessions started before an install
  do not send these events; `web/server.js` needs a restart.
- Disconnects: nothing is registered per client, so a client leaving
  strands nothing; the TUI (or another client) can still answer.
  `cancelAll()` (session exit, `/restart`) settles every open prompt with
  its decline choice (the last option, `''` for `ask`) so no promise hangs.

Names (decided 2026-12-08): `phalanx` is the harness, `phalanx-ctl` the CLI
that remote-controls a session (`ctl.js`), `phalanxd` the web server
(`web/server.js`): the background process name and the runit service name.
Env vars are `PHALANX_*`; state is in `~/.cache/phalanx`, `~/.config/phalanx`.

### Image jobs (decided 2026-12-30)

A `/image` run is followed by the client that sent it, without holding up the session:

- `make`, `edit` and `refine` are **jobs** (`lib/image/jobs.js`), numbered per session. The sender alone gets
  `{type:'job', id, label}` and, when it ends, `{type:'job_done', id, ok, path?, image?, version?, error?}`. A
  `/image` line that fails before a job exists, and a `get`, send `job_done` with `id: null`.
- `phalanx-ctl send` waits for its jobs after `ready`, prints no more of the session's output (it may be another
  turn's), prints one line per job and exits 1 when one failed.
- `/image jobs` lists them, `/image cancel ID` closes the connection of one. Both run beside a turn. Cancel does
  not give quota back: the bridge may still finish, `/image list` then shows the picture.
- A restart is refused while a job runs (the answer would be lost); `/restart force` drops the jobs.
- Attachments on a `/image` line (Ctrl-V, `send --attach`) are its reference pictures, as with `-r`; their labels
  are not part of the prompt.
- The terminal preview is written to the terminal only, not to control clients.

## 18. Persistence: every file the program writes

| Path | Writer | Content |
|---|---|---|
| `~/.config/phalanx/settings.json` | `config.js` `setSetting` | defaults for options (`SETTINGS`), `limits`, `thinkByModel` (effective model name -> think mode) |
| `~/.config/phalanx/env` | user | `KEY=VALUE` environment (`FREELLMAPI_*`) |
| `~/.config/phalanx/system.md` | user | replaces the built-in system prompt |
| `~/.config/phalanx/delegates.json` | `delegates.js` | sub-agent model track record |
| `.../sessions/<key>/shell.jsonl` | `lib/shell-record.js` | one row per shell a tool ran that failed, timed out or printed a diagnostic (exit, diag kinds, tail) |
| `~/.cache/phalanx/shish-gaps.jsonl` | `lib/shish-gaps.js` | one row per shish gap seen in a tool result (see "Shell gaps") |
| `~/.cache/phalanx/sessions/<key>/session.json` | `SessionStore` | `version`, `updatedAt`, messages, baseline; written via `.tmp` + rename, an unreadable one is kept as `session.json.corrupt` |
| `.../session.log`, `history`, `state.json`, `diffs/` | `SessionLog`, `ChatREPL`, `session-cache.js`, `FileExchange` | transcript, input history, name/model/project/title/message count, saved `settings` and `skippedModels`, the `/model` pattern, file diffs (see "Sessions" below) |
| `.../changes.jsonl` | `changes-store.js` | the changes pane, so it outlives a restart |
| `~/.cache/phalanx/facts.jsonl` | `lib/session/facts.js` | probes, rating events, probe claims of all sessions (doc/23_SHARED-STATE.md) |
| `~/.cache/phalanx/usage.jsonl` | `appendUsage` | one line per request (trimmed to 90 days); the other clients (explore, standby, sub-agent) log theirs with `label`, the main client has none, and the baseline counts turns from the unlabelled rows only; `attempt` = n-th automatic skip retry of its round (0, the first try, is not written); `proxied` = upstream went through the gateway's socks proxy (true/false, absent if unknown), the baseline lists a proxied platform as its own row (`kilo +socks`) |
| `~/.cache/phalanx/turns.jsonl` | `appendTurn` | one line per tool loop (a user turn, or a sub-agent run with `agent`), 90 days: the outcome of the turn for fitting the rating (F8), see "Turn outcomes" |
| `~/.cache/phalanx/events.jsonl` | `appendEvent` | the `quota`, `failover` and `proxy` events (30 days; `trimLogs` keeps a repeated text once an hour), read back with `readEvents` |
| `~/.cache/phalanx/providers/<provider>.json` | `provider-files.js` | per URL: dashboard token, quota snapshot, model catalog, cooldowns (see "Provider files") |
| `~/.cache/phalanx/quota.jsonl` | `saveQuota` | 15-minute quota history (180 days) |
| `~/.cache/phalanx/logs/` | `session-cache.js` `debugLogPath` | `-x` debug logs |
| `$XDG_RUNTIME_DIR/phalanx/` | `ControlSocket` | sockets and info |
| `/tmp/phalanx-restart-<pid>.json`, `$TMPDIR/phalanx-resume-*.json(.bak)` | restart (§19) | restart request, resumed state |
| `/tmp/phalanx-<uid>/<encoded-root>/<session-id>/scratchpad/` | `lib/session/scratchpad.js` `ensureScratchDir` | per-session throwaway files (scripts, probes, generated media); never deleted on `/restart`, left on clean exit for inspection |

### Provider files (decided 2026-12-28)

`~/.cache/phalanx/providers/<provider>.json`, one file per provider, its entries grouped by URL
(`lib/session/provider-files.js`). `provider` is `freellm` (a freellmapi), `bridge` (a chat-bridge) or the `--provider`
name. Mode 0600: it holds a secret.

```json
{ "http://localhost:3001": { "token": "...", "quota": { "at": 0 }, "models": [], "cooldowns": { "learned": {}, "shadow": {} } } }
```

| Key | Content |
|---|---|
| `token` | the dashboard session token read over CDP, so a start does not ask the browser again; a refused one is dropped |
| `quota` | the last quota snapshot (the history stays in `quota.jsonl`) |
| `models` | the last `/v1/models` catalog, for completion before the gateway has answered |
| `cooldowns` | learned cooldowns and shadow blocks; an entry without them reads the old `cooldowns.json` once |

Ratings, exploration and the `.jsonl` logs stay where they are: they are per model or per request.

### Turn outcomes (`turns.jsonl`, decided 2026-12-17, F8)

`usage.jsonl` says whether a request worked (99% do, for every model that carries traffic) and how long it took; it says
nothing about whether the model got the task done. `runToolLoop` therefore writes one line when it ends, whatever the way
(`lib/agent/turn-record.js`, `appendTurn`/`readTurns` in `lib/session/persist.js`, 90 days). The loop sets a few facts where
it decides something (`createTurnFacts`); everything else is read from the messages and the usage records of the loop.
`qjsm tools/turn-stats.js [--days N] [--since DATE] [--agents] [--json]` reads it per model (`lib/session/turn-stats.js`).
The full field reference, what is not recorded, and how to use it to improve model use is `doc/07_TURN-DATA.md`.

| group | fields |
|---|---|
| who, when | `at, startAt, ms, sinceLastMs` (gap to the previous turn of the session: a quick follow-up is often a correction), `session, origin, agent` (a sub-agent run), `build`, `v` |
| model | `requested`, `models` (routed ids in the order they served the turn), `family` (profile), `mode`, `direct` |
| task | `task` (first 200 chars of the request, to group similar tasks), `taskChars`, `change` (`wantsChange`) |
| requests | `requests, retries, failedRequests, fallbacks, tokens {prompt, completion, reasoning, cached}, peakPrompt, requestMs, ttfbMs` |
| tools | `rounds, calls, failed, tools {name: n}, seq` (tool names per round, 60 at most), `spawned` |
| edits | `edits` (files changed), `editCalls, editFailed, editRounds, firstEditRound`, `runs, runFailed, firstRunRound, lastExit`, `verified` (a run that exited 0 after the last edit) |
| loop | `roundKinds` (newInfo, repeat, noTool, ...), `nudges, jobNudges, gate` (tool that tripped the stop gate), `extended, grace, maxRounds`, `limits` (session overrides), `bounded` |
| end | `stop`: `ok yield gate round-limit repeat stale waste budget reserve no-change interrupted error`; `error` (first line); `replyChars, endedInProse, codeBlocks` |

A line with `type: "undo"` (`at, session, files`) is written by `/undo` when it restored files: the user took the last turn back.

The fit (task F8) compares models on similar requests, not over all turns: the hard tasks go to the strong models, so a plain
failure rate ranks them last. Useful cuts: change turns that ended `ok`/`yield` with `edits > 0` (`done`), the share that is
`verified`, rounds to the first edit, tokens and seconds per finished turn, `interrupted`/`gate` shares, an `undo` after the turn,
a short `sinceLastMs` with a different `task`; group by the leading words of `task` or by `taskChars` and `change`.

### Tool-call view of /context and /log (decided 2026-12-04)

`/context tools` and `/log tools` list only the tool traffic of the history: the assistant messages that carry tool calls and
the `tool` result messages, one line each, without the chat turns. Each line keeps the number the message has in the full
list (`/context`: its index in the whole context; `/log`: its index among the conversation turns), so `/context show N` still
selects it. A call line shows the tool name and its arguments as JSON cut at 80 characters; a result line shows the tool
name, the char count and the first 80 characters, like `summarizeMessages`. With `-x` the raw message objects of the same
selection are printed. Why: the full tool traffic is otherwise only in `<model>.log`, and a long session buries it between
the chat turns. Not decided: a `tools` filter for `show`/`save`/`copy` (they already take a selection by number).

### `/context usage`: where the window goes (decided 2026-12-05)

Like Claude Code's `/context`: a grid of the model's window, and the tokens per category. Bare `/context` is this view
(also `/context usage`); the message list moved to `/context all` (changed the same day: the usage picture is what one
wants first). `/context show|save|copy` and `/context tools` are as before. Instant (read-only, sends nothing).

- **Categories**, in this order: `system prompt` (`messages[0]` when it is a system message), `project scan` (the other
  messages before `baseMessageCount`), `tool schemas` (the JSON of the tools the mode offers), `user`, `assistant` (text
  and its tool calls as JSON), `tool results`, then `free space` and `compaction buffer` (the part of the window above
  `compactAt` percent, where `/compact` fires on its own). A category without tokens is not listed.
- **Numbers are estimates**: characters / 3.5, like `estimateTokens`. When the last reply reported its prompt tokens, a
  line says so (`last reply: 11.2k prompt tokens`), so the estimate can be checked against the real count.
- **Grid**: 10 x 10 cells, one cell per 1% of the window, a glyph and a colour per category; a category with tokens gets at
  least one cell, the rest are shared by largest remainder; the buffer cells are the last ones, free space before them.
  Without a known window (a provider that does not tell it) there is no grid, only the table, and the percentages are
  of the total.
- **Layout**: grid left, table right when the width is at least 64 columns, else the table under the grid.
- Not done: per-message size bars, a count per tool name.

### Sessions (decided 2026-11-26)

- **Key.** `--name NAME` is the key. Without it the key is `BASENAME-HASH`: the project directory's name and a
  hash of its real path (`lib/session/session-cache.js` `sessionKey`). The model is **not** part of the key any more, so
  switching model keeps the conversation. A directory of the old form `MODEL-HASH` for the same project is adopted
  (renamed, the newest one) the first time. Two live sessions on one key share and clobber one `session.json`:
  give each its own `--name`.
- **`session.json`** `{ version: 1, updatedAt, messages, baseMessageCount }`, written to `session.json.tmp` and
  renamed, so a crash leaves the old file whole. A file that cannot be read is renamed to `session.json.corrupt` (never
  overwritten, a note says so) and the session starts cold; a file without `version` is version 0 (same fields).
- **`state.json`** is the session's metadata and settings, small, read without opening the conversation:
  `{ version, updatedAt, name, provider, model, modelPattern, root, startRoot, roots, env (names), title, messages, settings, skippedModels }`.
  `title` is the first prompt (60 characters), `messages` the count. `settings` holds `mode`, `stream`, `think`,
  `temperature`, `numCtx`, `maxRounds`, `scan`, `verbose`, `fallbackModel`, `root`; it is written whenever one of them
  changed (after every turn and every command). `allowPaid`, the `--no-*` switches and the cdp endpoint are **not**
  saved: a paid or reduced run is decided at every start. `skippedModels` keeps entries until they expire.
- **Working directory (decided 2026-11-26).** `state.json` also keeps `startRoot` (the real path of the directory the session
  was first started in, never changed afterwards), `root` (the directory it is in now, the last one) and `roots`, the
  chain of directories: `[{ at, root, how }]` with `how` = `start` (the first entry), `cd` (a `/cd`), `--root` (a later
  start with `--root` that named another directory than the last one) or `fallback` (the last directory was gone); a directory equal to the previous entry is not
  added, and the chain keeps the first entry and the last 99. `/cd` appends to it at once and writes a `CD: OLD -> NEW`
  line to `session.log`. A plain start works in the directory it was launched from (`--root` names another one and wins); it
  is added to the chain as `start` when it differs from the last entry. (Decided 2026-12-04, replacing "a start goes on in
  `root`": the key is the project directory, so a `/cd` elsewhere in an earlier run must not move the next start away
  from the project it is named after; a start in `~/Sources/quickjs/qjs-lws` landed in `~/Sources/dejavu`.) Only
  `--resume` (the restart of a running session, which carries its `root`) goes on where the session was. `pickRoot` in
  `session-cache.js` is no longer used at start. All paths are absolute and real (symlinks resolved). The browser shows `started in` and `moves` when the session has been elsewhere.
- **Environment (decided 2026-11-26).** A session records the environment variables it uses, values included (API keys
  are the point: a session can be taken up from a shell that does not export them). Which: the ones the run reads for its
  provider (`relevantEnv`): `NAME_API_KEY` and `NAME_API_URL` of the provider alias (`OPENAI_*` for plain openai),
  `GEMINI_API_KEY`, and for freellm `FREELLMAPI_URL`, `FREELLMAPI_KEY`, `FREELLMAPI_DASHBOARD_TOKEN`; nothing else of the
  environment. Where: `sessions/KEY/env.json` `{ version, updatedAt, vars: { NAME: value } }`, **mode 0600** (written to a
  0600 temp file and renamed), kept apart from `state.json`; `state.json` and the browser only carry the **names**
  (`env: [...]`). Values never go into `state.json`, `session.log`, `/export`, the debug logs, a handoff or what is sent
  to another session; displays mask a secret (a name with KEY, TOKEN, SECRET, PASSWORD or AUTH: the first 4 and last 3
  characters of a value of 16 or more, else `***`; a URL's `user:password@` part is masked). At start a recorded variable
  that the provider needs and that is not set in the environment is set from the record, and the note names it (masked);
  a variable that is set always wins and replaces the record at the next save. `/env` shows the record masked, `/env forget`
  deletes the file; `/sessions prune` deletes it with the session. A recorded value can be stale: a refused key shows up
  as the provider's error, and `/env forget` is the way out.
- **Precedence** at start: command line, then the session's saved `settings`, then `settings.json`, then the built-in
  default. `--resume FILE` (restart) still overrides all of them, as before. The saved `name` is reused unless
  `--name` is given or another live session has it.
- **Listing and cleanup.** `/sessions` (and `--sessions` on the command line) list the saved sessions, newest first:
  key, age, messages, model, project, title. `/sessions prune [DAYS]` / `--prune-sessions DAYS` delete the ones not
  touched for DAYS (default 30) except live ones. Nothing is deleted without being asked.
- **Per-session scratchpad (decided 2026-12-15).** Each session creates a dedicated scratch directory under
  `/tmp/phalanx-<uid>/<encoded-root>/<session-id>/scratchpad/` (`lib/session/scratchpad.js`). The `<encoded-root>` is the
  session's project root with `/` and unsafe chars replaced by `-` and a leading `-` preserved (e.g. `/home/user/proj` →
  `-home-user-proj`). The `<session-id>` is the session's cache key (from `lib/session/session-cache.js` `sessionKey`), made
  filesystem-safe. This directory is created lazily on first access or at session start; a failing create (e.g. unwritable
  `/tmp`) is logged but does not crash the session. The bounded tool interceptor (`lib/agent/loop-control.js`) permits paths
  **only inside this scratchpad** when a bare `/tmp` path is used; all other `/tmp` paths are rejected with an error
  pointing to the session's scratchpad or `$REPO`. Paths escaping via `..` or symlinks are resolved and rejected
  (`isInScratch`). The concrete scratchpad path is emitted once in the system prompt as a lowercase rule:
  `scratch files (throwaway scripts, probes, generated media) go in <scratchDir> — never the project root and never bare /tmp.`
  This note is inserted idempotently across `/system TEXT`, `/delegate add`, and session restarts, and is ignored by
  `isDefaultSystem`. On `/restart` the scratchpad is **preserved** (the session id is stable). On clean exit
  (`/exit`, `/quit`, `repl.exit()`) the scratchpad is **left in place for inspection**; it is never auto-deleted.

### Spend on direct providers (decided 2026-11-26)

Found when a `--provider cerebras` session (qwen-3.8-27b, 528 model turns in an hour, every turn resending the whole
history) used up a quota that `/usage` never showed.

- **What a model may write outside the project (decided 2026-12-30).** Only the session scratchpad: the write tools
  take its absolute paths (not journalled, not counted as a change), `run_command` refuses a redirect or `tee` into
  any other `/tmp` path (`bareTmpWrite`), and each refusal names the scratchpad path to use. Reason: the prompt sent
  scratch files there while `write_file` rejected them, so a model wrote bare `/tmp` through the shell.
- **The harness's own abort is not an interrupt (decided 2026-12-30).** `abort(reason)` logs the reason as the usage
  row's error (the first-token watchdog), so `/triage` counts only the user's Ctrl-C as `interrupted`.
- **Usage is recorded for every provider.** `usage.jsonl` gets a row per request also without a gateway: `origin` is the
  endpoint of the client (`baseUrl`, or `ollama://host:port`), `platform` the provider name (`cerebras`, `gemini`, ...).
  `/usage history` therefore also covers direct runs (it filters by origin only when a gateway is in use).
  `quota.jsonl` stays gateway-only (it snapshots the gateway's own counters).
- **Token budget.** `--token-budget N` (default 1000000 for a direct hosted provider, i.e. not `ollama`, not the freellm
  gateway; 0 turns it off) caps the prompt+completion tokens one run of the REPL spends. It is checked before every model
  round: over the budget the tool loop stops with a note and no new request goes out, also for a `continue`. `/budget`
  shows spent and limit, `/budget N` or `/budget off` changes it for the run. The reason is that `maxRounds` is per prompt
  and a `continue` restarts it, so nothing else bounded a long autonomous job.
- **Context window.** A direct provider has no window to ask for, so `--num-ctx` (default 16384) is also the size the
  history is kept under: old tool results are elided to it, and auto-compaction (`compactAt` percent of it) works as it
  does for Ollama. Raise it with `--num-ctx` for a model that takes more. Elision only touches tool results; user and
  assistant text is left to compaction.
- **Failover line.** The line names the candidate by its own `label` (`ollama/qwen3:4b-instruct`), not by running the
  client's label function on the candidate record (that printed `cerebras/undefined`).

### Attaching files named in a prompt (decided 2026-11-29)

`attachFiles` (`lib/project/file-refs.js` `extractFileRefs`) reads the paths, globs and directories typed in a prompt.
A glob such as `tests/test-*.js` once matched about 60 files and the first 12 in alphabetical order were attached
(a quarter of the context for files nobody asked for). The rules now:

- **The limits follow the model.** `attachLimits(window)` turns the context window in tokens (`ctxWindowNow ?? opts.numCtx`,
  the number the status line, compaction and `/brief` use; read per prompt, so a `/model` switch changes it) into the
  limits of one message. Attached text may take about 8% of the window (3 characters per token):
  `total = clamp(window * 3 * 0.08, 8 KB, 64 KB)`, one file `clamp(0.4 * total, 4 KB, 20 KB)`, the file count
  `clamp(floor(total / 4 KB), 2, 12)`, the broad-glob limit `clamp(files + 2, 4, 14)`. Examples: a 16k window (the
  `--num-ctx` default) 8 KB / 4 KB / 2 files / 4 matches; 128k 30 KB / 12 KB / 7 / 9; 1M the caps, 64 KB / 20 KB /
  12 / 14. An unknown window counts as 16384. Not used yet: the room that is left in the window (a long conversation
  attaches as much as a fresh one).
- **A search order attaches no *scanned* reference** (decided 2026-12-09, amended 2026-12-16). A prompt that names
  `run_command`, `list_directory` or `grep`, or asks to `find ... files`, gets no scanned or glob attachments that
  turn (`isSearchPrompt`): the model finds the files itself. A file name is not prose: `grep` inside a name
  (`@improve-38-grep-default-path.tmp`) does not make the prompt a search order - `isSearchPrompt` strips `@` and
  path-shaped tokens before testing - and an explicit `@path` is always attached, even in a search order; bare tokens
  and the glob/directory scan stay off for it.
- **An explicit `@file` over the per-file limit gets a head, not just a name** (2026-12-16). The first lines up to the
  per-file limit above (4-20 KB, cut at a line boundary) are attached with a size/lines note and a `read_file`
  `start=`/`end` hint; the model then reads the rest itself. The head is not a `File:` block: a `File:` block
  (`lib/project/file-blocks.js`) is the write-back path, and a truncated file the model echoed back would overwrite
  the real one with its head, so head-only files are not recorded in `fileExchange`. Binary and generated files
  stay named only.
- **A bare wildcard is not a glob at all.** A token whose last path segment has nothing but wildcards in it
  (`*`, `**`, `***`, `?`, `[...]`, `{...}`; so also `./*`, `src/*`, `**/*`, `lib/**`) names no file: it is ignored,
  not expanded, not counted, not mentioned (make output and shell prose are full of them). A wildcard next to
  something literal (`*.js`, `test-*`, `src/*.c`) is a glob and still bound by the limit below. A directory is
  attached by `src/` (a few of its source files), not by `src/*`.
- **A broad glob attaches nothing.** A glob that matches more files than the glob limit is too broad to mean "these
  files": none of its matches is attached or listed one by one. The message names it once: "`tests/test-*.js` matches 63
  files, none attached (too broad): name the files you mean, or use grep / list_directory". (A pasted plan or a make
  log that mentions `*.js` or `lib/*` no longer floods the request.)
- **A glob inside quoted prose is not a glob (2026-12-04).** A glob that appears only inside a double-quoted span that
  contains whitespace ("all *.js files are wrong") is part of a sentence, not a file pattern: it attaches nothing and is
  not named. A glob in a quoted span without whitespace ("src/*.js"), or anywhere outside such a span, still counts; a
  literal file name in the prose still attaches. Only double quotes count: an apostrophe ("don't ... lib/*.js ... it's")
  would pair up wrongly and hide a real pattern. Backticks mean code and are not prose either.
- **Priority.** The budget is spent on literal file paths first (in prompt order), then on the matches of a narrow
  glob, then on the picks of a directory (`src/`). Before, whatever came first in the text won.
- **Unchanged files are not re-attached (2026-12-16).** Every user message that carried files gets an `attachedFiles:
  [{ path, fp }]` field. `contextFiles(agent.messages)` builds a Map path→fp from the messages still in the conversation;
  a later message wins. Before attaching, `extractFileRefs` fingerprints each candidate (length + 32-bit FNV-1a of the
  content). If the path is in the map with the same fp the file is skipped; it does not count against the budget. An
  explicit `@path` in the prompt is always attached (the user is asking for it). The model sees one line: "Already in
  this conversation, unchanged: a.js, b.js"; the console shows "in context, unchanged: a.js, b.js" (kind "skip"). The
  `attached:` line then lists only the files really attached. `/reset`, `/clear`, compaction, handoff, `/undo` and
  session resume need no invalidation - they work because the message carrying the file is gone or still there.
- **Gotcha: `SentFiles` is for output files only, `FileExchange.recordSent` is a log.** Neither decides what is
  attached. `SentFiles` numbers the `<model>-output-N.ext` files the model writes. `FileExchange.recordSent` is called
  only when files are actually attached; it is a flat list of every send and survives `/clear`.
- What does not fit is named with size and lines (`Not attached`), at most `MAX_REFS` 10 rows and "... and N more".
- **The note on screen** lists at most 6 names of files not attached and counts the rest.
- Unchanged: `MAX_DIR_FILES` 4, templates (`lib/{name}.c`, `<name>.c`) are not paths, generated and binary files
  are only named or skipped.

Rewrap (2026-12-10): `lib/tui/rewrap.js` takes `sgrAfter`, `wrapCells` (as `wrapLine`) and `rewrapRows` from the `terminal`
module when the running qjsm has them (qjs-modules `quickjs-textcode.c`, about 50x faster on a 10000-row history) and
keeps its own JS copy as the fallback for an older qjsm, so the install does not depend on the qjsm version.

Sub-agent colours (decided 2026-12-10): agent N has the colour `agentColor(N)` of `lib/agent-colors.js`, a pastel rainbow
of eight (hues red, orange, yellow, green, teal, blue, violet, pink at about 55% saturation, 66% light; the ninth agent
takes the first again). Every whole-word `agent-N` written to the transcript is coloured in it (`Tui#agentNames`, so
tool results, notes, `/agents` and the model's replies alike); a tail that may still become a name ("agent", "agent-1")
is held back up to 40 ms because a streamed token ends anywhere. The status pane (Alt-3) lists the agents as chips,
dark ink on the agent's colour; it no longer lists sockets (the net pane, Alt-4, does).

Sub-agent lines in the transcript (decided 2026-12-10): what a sub-agent's tool loop prints is told from the main
model's by a gutter, the main agent's lines stay as they are.

```
▎agent-2 ● read_file path=engine/zaltz.c     call line: bar, the name in the agent's colour
▎  ⎿ not found: engine/zaltz.c - ...         result, warning, nudge, guard note: the bar only
```

- The bar `▎` is in `agentColor(N)`, on every line of the sub-agent: call, result, the tool warnings ("file not found",
  `console.warn` in `tool-requests.js`), guard and nudge notes. The name goes on the call line only.
- Piped or without colour each line starts with `[agent-N] `, so `phalanx-ctl` output and logs can be grepped.
- Where: `agentLines(id, text, { tag })` and `agentConsole(id)` in `lib/agent-colors.js`. `runToolLoop` shadows `console`
  with `agentConsole(opts.agentId)` when it runs a sub-agent (`opts.agentId`, set by `spawnAgentRun`), so no call site
  changes and two agents at once cannot mix. `executeTool` gets `limits.agentId`; its warnings go through `warn()`, which
  tags with it for the synchronous part of the call (all warning sites are in file tools that finish before their
  first await).

### Resume from the command line (decided 2026-12-30)

`-r`, `--resume [ID]`. ID is a saved session's key or name. Without ID a picker like Claude Code's opens before boot
(`lib/tui/resume-picker.js`; `lib/boot/resume-id.js` resolves the option).

- A value that names no session but is a file is the state file `/restart` passes (unchanged).
- The session goes on in its last directory (`pickRoot`) unless `--root` is given; one that runs elsewhere is refused.
- Picker: two lines per session (name and title; age, project, size), newest first, typing searches. A running one
  is marked in bold yellow. It starts with the sessions of this directory (all when there are none); Ctrl-A switches.
  Space previews (with an empty search), Enter resumes, Ctrl-R renames, Ctrl-D then `y` deletes, Esc clears the
  search, then closes. Sessions without a saved conversation are not listed. No branch or worktree filters: sessions
  do not record a branch.
- Without a terminal and without ID the saved sessions are printed and the exit status is 1.

### Session browser (decided 2026-11-26)

`/sessions` in the TUI opens a full-screen browser (`lib/tui/session-browser.js`, hosted by `ChatREPL#openSessionBrowser`
like the pager: alternate screen, keys go to it first, the mouse wheel is up/down). Without a TUI (piped, `--sessions`)
and with `/sessions list` the same sessions are printed as the text table; `/sessions prune [DAYS]` is unchanged.

- **Layout.** A header line, the **list** on top (decided 2026-12-10: all the rows the details do not need, at least 3), a
  rule, the **details** of the highlighted session below (12 rows, `DETAIL_ROWS`: the 8 fixed lines and the last prompt and
  reply; at least 6), a key line. The list scrolls so the highlighted row is always
  visible; the highlighted row has a background colour over the full width. Columns: marker (`*` running here, `●`
  running elsewhere), key, age, messages, model, project, title; each is cut to its width, the title takes what is left.
- **Delete, rename, mouse** (2026-12-24). `d` then `y` removes the session directory, `r` moves it to the new name's
  key as `/rename` does; both refuse the open and a running session. The browser takes mouse reports itself.
- **Details** (for the highlighted row): key and name, state (this session, running in pid N, or saved), project,
  provider/model, message count and size of `session.json`, last update (absolute and age), the saved settings, the
  title, and the last prompt and the last reply (two lines each; read from `session.json` when the row is highlighted,
  cached per key, nothing is read for a file over 8 MB).
- **Keys.** Up/Down (j/k), PgUp/PgDn, Home/End move; **Enter or `l` loads**; **`i` inspects**; `q`, Esc Esc, Ctrl-C close.
  Inspect opens the pager with the whole conversation drawn as the original output was (decided 2026-12-09): the same
  coloured entries as a resumed session's scrollback (`replayEntries` of `lib/session/replay.js`, without its "earlier"
  and "now" frame lines): the prompt in its colour, the reply as rendered markdown, tool calls as one line, results as
  their one-line summary (the compact view; the full result panels belong to the verbose view and are not shown here).
  The system prompt and the project scan are not drawn. Returns to the browser on `q`.
- **Columns, filter, sort (decided 2026-12-09, like `/model health`).** The list has a header row with the column titles
  (Key, Age, Msgs, and Model and Project when the terminal is wide enough, Title); the details pane stays below it. In the
  rows `←`, `→`, `f` or `/` put the focus on a header; the focused header is inverse, a column with a filter shows
  `⌕text` in amber, the sorted column `▲` (ascending) or `▼`. With a header focused: typed characters filter that column
  (substring, case-insensitive, on the text the cell shows; every filter must match), Backspace / Ctrl-U edit it, `←`
  `→` change the column, **`Tab` sorts by it** (ascending, descending, off), `↓` or Enter go back to the rows, Esc Esc unfocuses.
  In the rows Esc Esc clears the filters first and closes only when there are none. The cursor stays on the same session
  when the view changes (else the first row). Sorting: Key, Model, Project, Title as text; Msgs as a number; Age by the
  update time (ascending is the youngest first). The header line says `N of M saved` while a filter is on. The sort and the
  filters are pure functions (`columnCells`, `viewOf`, `headerRow`) so they are tested without a terminal. Not in this
  version: the mouse, and sharing the code with the pager's `select` (which has filters but no sort yet).
- **Colour (decided 2026-12-10).** The header cells carry the glyph of their detail label before the title (`◈ Key`,
  `◷ Age`, `✉ Msgs`, `◇ Model`, `⌂ Project`, `❝ Title`), bold in the theme's `HEADER` colour. The row cells are quiet:
  `TEXT` gray, the title in the darker `PROSE` gray, a missing value `MUTED`. (A first version coloured every column by
  what it holds, with models by strength; it was too wild next to the rest of the screen and was dropped.) The padding
  stays inside the cell so the highlighted row's background runs on. `rowCells()` makes the cell texts; `rowText()` joins
  them plain, the browser paints them with `paintCell()`.
- **Load** switches this process to that session: it restarts like `/restart` but with `--name KEY` (the key is the
  session's directory name, so the saved conversation and settings come back), no `--resume`, no harness check (the code
  did not change). Its `--model` is dropped when the saved provider is the one running now (the session's own model comes
  back), else kept. The conversation of the session being left is already saved (after every turn). Refused with a
  message in the key line: the session that is open now, and one that another process is running (use
  `phalanx-ctl -s NAME`). The new process runs under the key as its name.
- Not in this version: deleting from the list (use `/sessions prune`), renaming.

### Theme editor (decided 2026-11-29)

`/theme` in the TUI opens a full-screen editor for the colour palette (`lib/tui/theme-editor.js`, hosted by
`ChatREPL#openThemeEditor` like the session browser). The colours are edited with `rgbPicker`/`rgbKey` of
`terminal/widgets` (qjs-modules). The change is **live**: every edit recolours the running TUI at once.

- **Mutable palette.** `lib/palette.js` stays the one place with the colours, but they are no longer frozen: the
  scalar colours are `export let` (importers see the live binding), `STOPS` and `TOOL_COLORS` are changed in place,
  `ACCENT` and `WARN` follow `STOPS[0]` and `STOPS[2]` (they are not entries of their own). New API: `ENTRIES` (the
  editable colours: name, group, description, in list order), `getColor`, `setColor(name, '#rrggbb')`, `resetColor`,
  `onThemeChange(fn)`, `themeOverrides()` (only what differs from the defaults), `loadTheme(obj)`.
  `THEME` (a string, the theme's name) is not an entry.
- **Cached colours.** A module that turned a palette colour into a module-level constant (`HL` in `look.js`,
  `fg(P.X)` in `markdown.js` and `rawcolor.js`, `CUR` in `session-browser.js`, `ROLE_COLOR` in `repl.js`, `ps1` of
  `ChatREPL`) re-derives it in an `onThemeChange` listener, or computes it per call. A colour that is read where it
  is used needs nothing. Rule for new code: never cache a palette colour at load.
- **Persistence.** `theme.json` in the config directory (`~/.config/phalanx/`): `{ "FILE": "#ffcc00", "TOOL_COLORS.grep":
  "#3e6efa", "STOPS.0": "#2dd4bf" }`, **only the colours that differ from the defaults**, so a changed default reaches
  the user for everything not edited. `palette.js` reads it when it is first imported (before any consumer builds a
  cache); an unreadable file, an unknown name and a value that is not `#rrggbb` are ignored. Written with
  `writeConfigFile` (write + rename). Colours are stored lower-case.
- **Layout.** Header, the **list** of entries (group headings, a swatch, the name, the hex, `*` when it differs from
  the default), a rule, the **picker** (`rgbPicker`: three sliders and the preview with the hex) and a **sample**
  line of the entry in use, a key line. The editor's own header and swatches use the palette, so they change
  while editing.
- **Keys.** The editor has two focuses. *List* (the start): Up/Down (j/k), PgUp/PgDn, Home/End choose the entry;
  Enter, Tab or Right go to the picker. *Picker*: Up/Down/Tab choose the channel, Left/Right change it by 1
  (Alt 4, Shift 16, Ctrl 64), Home/End set 0 and 255 (all as `rgbKey` does); Esc or Enter go back to
  the list. In both: `r` resets the entry to its default, `R` resets all (live, not yet saved), `s` saves
  `theme.json`, `u` goes back to the last saved state, `q`, Esc Esc or Ctrl-C closes. Closing with unsaved
  changes says so once (key line) and a second `q` closes and keeps them for this run only.
- **Piped / no TUI.** `/theme` prints the entries with their hex; `/theme reset` deletes `theme.json` and resets
  the running palette.
- Not in this version: typing a hex value, several named themes, light-background themes. Mouse and the preview pane
  are the next step, below.

#### Theme editor: panel styles (decided 2026-12-04)

Panels have two looks, and the theme editor chooses per panel **type** which one and in which colour:

- **border**: a rounded box in the colour, the background is the terminal's own (nothing is painted, so it also works
  on a light terminal). `terminal/widgets` `panel(.., { kind: 'box', border })`.
- **fill**: no border, the whole panel on a background of the colour, one blank row above and below.
  `panel(.., { kind: 'plain', background })`: the look the net pane cards already have.

- **Types** (`PANEL_TYPES` in `palette.js`: name, group, description, default mode and colours):
  `thinking` (the reasoning panel), `tool` (tool call, result and diff panels), `request` (the verbose request and
  reply panels), `error`, `warn` (give-up and "keyless exhausted" panels), `info` (quota, help, keys, about, ip
  change, loading, `/view`: every panel that has no type of its own), and the eight net pane cards `net.model`,
  `net.sub`, `net.standby`, `net.explore`, `net.compact`, `net.cdp`, `net.http`, `net.tcp` (today `TYPES` in
  `net-pane.js`).
- **Style of a type**: a mode (`border` or `fill`) and **a colour per mode**, so flipping the mode brings back a colour
  made for it (a bright border colour as a background would hide the text). The defaults are fixed copies of what the
  panels had before they were typed (`info` the default `ACCENT`, `error` `ERROR`, `warn` `WARN`, `request` and
  `tool` `SHELL_VAR`, `thinking` `CORAL`), each with a dark fill; the net cards start in fill mode with the colours of
  `TYPES` and a bright border. They no longer follow the entry: editing `ACCENT` recolours notes and the prompt, the
  border of the info panels is `PANEL.info`.
- **API** (`palette.js`): `PANEL_TYPES`, `panelStyle(type)` returns the options for `widgets.panel`
  (`{ kind: 'box', border }` or `{ kind: 'plain', background }`), `getPanelMode`, `setPanelMode(type, mode)`; the type's
  colour of the active mode is an entry of `ENTRIES` named `PANEL.<type>` (group `panels`), so `getColor`, `setColor`,
  `resetColor` and the change event work as for any colour. `look.js` `panel(title, text, cols, { type })` takes the
  style of the type below the explicit options, so a call site says what the panel *is* (`{ type: 'thinking' }`), not
  which colour it has. A site that still passes `border` keeps it (it wins over the type).
- **theme.json**: flat like the rest, only what differs from the defaults: `"PANEL.thinking.mode": "fill"`,
  `"PANEL.thinking.fill": "#102030"`, `"PANEL.thinking.border": "#e07a5f"` (the stored names of the two colours and the
  mode); an unknown type, a bad mode and a value that is not `#rrggbb` are ignored. The one entry `PANEL.<type>` of
  `ENTRIES` is an alias for the colour of the active mode (never written).
- **Editor**: the entries of the group `panels` are rows with a mode chip (`[border]` or `[fill]`); the picker edits
  the colour of the active mode; the key `m` flips the mode of the selected panel row (list or picker focus; a row
  that is not a panel type ignores it, and the key line names `m` only on a panel row). `r` resets mode and both
  colours of the type. Marker colours of the cell map go to the active mode, so a click on a sample panel selects its
  type.
- **Sample**: one small panel per type with a one-line body, drawn through `look.js` `panel`; the eight net cards as two
  rows of one-line chips (`legendChip`, the legend of the net pane), in their mode: on the background in fill mode, in the
  colour in border mode. The sample grew by about 24 lines; the preview scrolls to the selected entry.
- **Net cards in border mode** (built): `block()` in `net-pane.js` passes `type: 'net.<kind>'`; the card keeps its outer
  width (the lines are cut and padded to the width as before) and is one row taller than the filled card.
- **A panel with a background AND a border (decided 2026-12-05, asked in the theme editor)**: a panel type has three
  settings, not two: its **mode** (`border`: a box on the terminal's background, `fill`: a borderless rectangle on its
  background, `both`: a box on its background, `widgets.panel({ kind: 'box', border, background })`), and its two colours
  (`PANEL.<type>.border`, `PANEL.<type>.fill`, both stored all the time). `m` on a panel row cycles border → fill → both.
  The entry `PANEL.<type>` names the colour that is shown: in `both` mode the border colour; the picker edits it, and `b`
  switches the picker to the background colour and back (the key line and the name line say which one: "editing border" /
  "editing background"); `r` resets the mode and both colours. In `both` mode a cell of the sample that is the border or
  the background of the type selects that type's row (both colours carry the type's marker in the cell map). The cell map
  is built again after a mode change (the layout of the sample changes with the mode). Old `theme.json` files keep working
  (`border` and `fill` are still valid values); `both` is saved as `"PANEL.<type>.mode": "both"`. The net card legend chip
  in `both` mode is the label in the border colour on the background colour.
- **Separator between cards of one colour (decided 2026-12-04)**: in fill mode two cards of the same kind one under the other
  (several `model` connections) have the same background and run together into one block. `stackBlocks()` in `net-pane.js`
  puts a one-row separator between such neighbours: a light horizontal line (`─`) in black on the colour of the kind, as wide
  as the cards. Cards of different kinds, and every card in border mode (they have their own border), get none.
- Not in this version: a text colour per panel type, typing a hex value (see the list above), a per-type gradient.
- **`/theme list` (piped listing, decided 2026-12-04, built 2026-12-10)**: a panel row shows its mode after the hex, `PANEL.thinking
  #e07a5f [border]`, and carries the `*` when the colour **or the mode** differs from the default: `*(default #e07a5f, border)`
  names the default mode with the default colour of the active mode. The line is `themeListLine(entry)` in `theme-editor.js`
  (the list row `rowText` and this line share the chip), so a test can read it.
- **Tests (2026-12-10)**: net card border mode and `legendChip` in `tests/test-net-pane.js`; the drawn output of `look.js`
  `panel({ type })` in `tests/test-panel-type.js` (a tty test; an unknown type draws a box like `info`); `themeListLine()` in
  `tests/test-theme.js`. Open: nothing has been tried in a real terminal with live panels while the mode flips (`TODO.md`, theme editor 0).

#### Theme editor: pick a colour from a preview (decided 2026-11-29, not built yet)

To change a colour "directly", the editor shows a sample screen and the user points at a cell; the entry that coloured
the cell is selected and edited with the sliders. There is no way to read what the terminal shows at a cell (the
terminal owns its screen, `terminal/screen.js` is only a write buffer), and a shadow screen would need a terminal
emulator (scroll regions, scrollback), so the sample is **built by us** and its cells are known by construction.

- **Sample.** A fixed set of lines made with the real functions of `look.js`, `markdown.js` and `rawcolor.js`: banner
  line, panel with border and header, a tool line per kind, a note, a warning, an error, highlighted text (file,
  tokens, size, time, number, arrow), a model reply with inline code and a fenced block, a diff, a shell command, a
  selected and a marked row, the status colours. `sampleLines()` returns the lines as strings.
- **Cell map.** `cellMap(lines)` renders the sample **once with every entry set to a unique marker colour** (entry
  `i` is `#0000` + `i` in two hex digits; at most 255 entries, a test checks it). The markers go in with
  `loadTheme()` (one change event, because look.js, markdown.js and rawcolor.js cache SGR strings and only re-derive
  on the event) and the saved colours go back the same way in a `finally`; the sample is therefore built between the
  two events by `sampleLines()` called inside `cellMap`. The SGR of the result is parsed by `sgrCells()` of
  qjs-modules (`terminal/style`: generic, rows of `{ ch, w, fg, bg, bold, dim, ... }`, state carried across lines;
  phalanx only adds the marker lookup) and each marker is turned back into the entry index. Two entries with the same real hex stay
  distinct, which a lookup by colour could not do. The map is rebuilt when the width changes, not on every colour
  change (the entry of a cell does not change with its colour).
- **Gradients.** `gradient()` blends the three `STOPS`; a blended marker is not a marker. A cell whose colour is no
  marker maps to the nearest of `STOPS.0..2` by its position in the run (first third, middle third, last third).
- **Drawing.** The preview is drawn with the real colours: the same lines as the sample, not the marker version
  (`previewLines`, which re-emits the parsed cells and underlines those of the selected entry). It sits **right of the
  list** when the terminal has `WIDE_COLS` (112) columns or more (the list takes `LIST_WIDTH` 50, the preview the rest,
  at most 120); narrower terminals have no preview, the list keeps the whole width (the first plan, a preview between
  list and picker, would take the rows the list needs). The preview is scrolled so that the first row that shows the
  selected entry is in view (`previewTop`); the map is rebuilt when the width changes, not on every colour change.
- **Selecting.** The left button on a preview cell selects the entry of that cell's foreground (the background when
  the cell has no foreground marker, e.g. a selected row); the list cursor goes there and the focus stays on the list.
  `Tab` or `p` on the list (when the preview is shown; on a narrow terminal Tab still goes to the picker) moves a cell
  cursor in the preview, drawn in reverse video, starting at the first cell of the selected entry: arrows and
  `hjkl`, PgUp/PgDn, Home/End move it, Enter selects the entry of that cell, Esc, Tab or `q` go back. A cell without a
  marker (plain text in the terminal's own colour) says so in the key line and selects nothing. The left button on a
  list row selects that entry too (a heading row does nothing).
- **Mouse.** While open the editor needs mouse reports: when the TUI has them on already (`tui.mouse`, passed as the
  `mouse` option) it only uses them, otherwise it turns them on (`mouseEnable`) and off on close. `chat-repl.js`
  `handleMouse` hands the raw report to the editor's `mouse()` when the pager has one; `decodeKeys` of the raw input
  gives the mouse key (1-based `x`, `y`). The wheel moves the list 3 rows; over the picker's three slider rows it
  changes that slider instead. A click on a slider sets the channel to the column (`rgbKey` with `row` the screen row
  of the first slider, `col` 3 because `rgbPicker`'s lines start after two spaces of indent, and `width`). A left drag that began on a
  slider row follows the pointer (drag mode, see "Speed and steps"), also when the pointer leaves the three rows.
- **Speed and steps (decided 2026-12-04).** Measured on a 148 column terminal: a frame cost 140 ms, 134 ms of it
  the preview (`previewLines`: `sgrLines` of the sample 61 ms, a `JSON.stringify` per cell 22 ms, the runs 13 ms); the
  list and the pickers cost 8 ms. With the key repeat of the terminal (about 30 keys/s) every key queued a 140 ms
  frame, so the editor lagged behind the fingers. Rule: **a key redraws at once with the preview of the last full
  frame, and the preview is rebuilt only when no key came for `PREVIEW_IDLE_MS` (80)**: the state (colour, channel,
  cursor) takes every key, only the expensive redraw is dropped. The first frame and a resize build the preview at
  once. `cellsToSgr` builds its run key without `JSON.stringify`. Steps with Left/Right in the picker (and the
  wheel): plain ±1, Alt ±4, Shift ±16, Ctrl ±64 (HSV: the same counts of the channel's unit, clamped to its range). Mouse: the
  editor asks for drag reports (`mouseEnable(out, 'drag')`, mode 1002) while it is open, also when the TUI had click
  mode on, and puts the TUI's mode back on close; a left drag on a slider sets the value to the column under the
  pointer (`rgbKey` and `hsvKey` already take the `drag` action), a release ends it. **The mode is sent again every
  `MOUSE_REASSERT_MS` (1000) while the editor is open** (found 2026-12-04 in gnome-terminal: after the editor opened,
  clicks and drags selected text most of the time, because the terminal had dropped the reporting mode; a trace of the
  editor on its own (`editor-trace.js reassert`) worked every time, without the re-send it mostly did not; nothing in the
  program turns the mode off, the cause in the terminal is not known). Cost: 16 bytes a second.
- **Tests.** `sampleLines()` fits the width; `cellMap` finds every entry that the sample uses; two entries with the
  same hex map apart; a gradient cell maps to a `STOPS` entry; a click at a known cell selects the expected entry
  (all without a terminal). Entries the sample cannot show are listed by the test, so a new palette entry that is not
  in the sample is noticed.
- **Open.** Colours that only appear in situations the sample cannot stage (a spinner state, the raw verbose view
  of a long response) are reachable by the list only. Picking from the real transcript (tagging `style()` output at
  write time) is not planned.

#### Keyboard help and the context menu (decided 2026-12-03, built: the table, `/keys`, the menu items, the menu box and the openers)

The keys are spread over four places (the base REPL's emacs keys in qjs-modules' `repl.js`, `chat-repl.js`, the
pager / session browser / theme editor, the dialogs) and the manual. They are collected in **one table**,
`lib/tui/keys-help.js` (`KEY_SECTIONS`: sections of `[keys, what]` rows), and everything else is made from it.

- **`/keys [WORD]`** (alias `/shortcuts`) prints the table, as a panel in the TUI and as plain text when piped; with a
  word only the sections whose title contains it. It runs at once, also while a request is running. `/help` lists
  it and the startup tips name it.
- **Manual.** In `doc/22_MANUAL.md` the section "Keyboard shortcuts" between `<!-- keys:begin -->` and `<!-- keys:end -->` is the table as
  markdown (`keysMarkdown()`). `tests/test-keys-help.js` fails when the manual block differs from the table;
  `UPDATE=1 qjsm tests/test-keys-help.js` rewrites it. The table is the source, the block is never edited by hand.
- **What the table holds.** Only keys that exist in the code; a key that is added or changed in `chat-repl.js` or a
  full-screen view is changed in the table in the same change.
- **Context menu (step 2, not built).** A floating box over the transcript like tmux's pane menu: items with their
  shortcut in parentheses, separators between groups, unavailable items greyed out (cancel with nothing running).
  Opened by a right click, by `Ctrl-X` then `m`, or by `Alt-M` (the same pattern as the split pane: one key, with a
  `Ctrl-X` fallback where the terminal does not pass it; `F1` is not used, terminals keep it for their own help).
  Arrows and Enter, the hotkey letter or a click choose, Esc closes. An item runs the same command or key as its
  shortcut. The items come from the same table (rows that name an action, not the input-line editing keys), so the
  menu cannot show a key the table does not have.
- **Menu items in the table (built).** A row of `KEY_SECTIONS` may carry a third element, a list of
  `{ label, run, shortcut?, when? }`; `menuItems()` returns them flat in table order with the section title as `group`
  (the menu draws a separator where it changes). `run` is either a command line starting with `/` (submitted as typed)
  or `{ key }`, the raw bytes fed to the key handler as if typed (Ctrl-O is `'\x0f'`), so an item does exactly what its
  shortcut does. `shortcut` is the text in parentheses (none: the label is the command). `when` is `'running'` or
  `'idle'`: the item is greyed out in the other state (cancel and send-now need a running request). Input-line
  editing rows have no items. The commands that open a screen (`/theme`, `/sessions`, `/keys`) have no key, so they
  sit in their own table section "Commands with a screen of their own". `tests/test-keys-help.js` checks the shape.
- **The menu box (built).** `lib/tui/menu.js` holds `ContextMenu` (draws only through the `tui` it is given) and pure functions: `menuModel(items)`
  (a separator where the group changes; a hotkey per item, the first letter of a word of its label that no earlier
  item took, underlined; none for a disabled item), `availableItems(items, {running})` (sets `disabled` from `when`),
  `menuLines(model, {cursor, title, maxWidth})` (the box as SGR lines plus `rows[y]`, the item on each line),
  `placeMenu` (moved inside the transcript area), `menuHit(box, at, x, y)` (item under a screen cell, -1 border,
  undefined outside) and `menuKey(model, cursor, key)` (arrows, Ctrl-P/N, Home/End, PgUp/PgDn move over the items
  that can be chosen and wrap; Enter or the hotkey letter chooses; Esc or Ctrl-C closes; hotkeys of disabled
  items do nothing). It paints with the existing palette entries BORDER, SELECT_BG, MUTED and HINT, so `/theme`
  recolours it. The Tui draws it with `setOverlay({lines, x, y})`: the box is painted again after every write, pane
  and history redraw so output going on underneath does not cover it; moving or removing it draws the history
  again; a resize drops it (its owner draws it for the new size). It stays in `phalanx` until there is a second
  user (the `qjs-modules` session, asked 2026-12-04, recommends this; the API is kept free of phalanx
  specifics so it can move to `terminal/widgets`). A menu taller than the transcript area (17 items plus separators against about 20 rows on a 24-row terminal) shows a
  window of its rows that follows the cursor (`maxHeight`, `first`), with ▲ / ▼ in the border where rows are hidden.
  Tests: `tests/test-menu.js`, `tests/test-tui-overlay.js`.
- **Input-event popover.** Ctrl-X M: `lib/tui/event-debug.js` (`EventDebugBox`, and pure: `parseMouse`, `parseKey`, `inputState`,
  `pushEvent`, `eventDebugLines`) draws buttons held, last x/y, modifiers and last key, then the last events, as a
  `Tui` overlay at the lower right; `ChatREPL#handleKey` logs keys, `#handleMouse` logs and swallows mouse reports
  while it is open. Test: `tests/test-event-debug.js`.
- **Openers (built).** `ChatREPL.openMenu(at?)` (no pager and no dialog open, the TUI on): `Alt-M` and `Ctrl-X` then `m`
  put it in the lower left corner of the transcript, a right click (button 2, press) over the transcript opens it at the
  cell, moved inside the transcript by `placeMenu`; a second right click moves it. While it is open every key goes to
  `menuKey` and the wheel is ignored. A left click on an enabled item chooses it, on a greyed item or the border does
  nothing, outside the box closes it; a lone Esc closes it (`termReadHandler`). Choosing closes the menu first, then
  runs the item: a `/command` through `runNow`, Ctrl-C through `sigintHandler` (the abort of the running request),
  other raw keys through `handleKey` as if typed. The items are built when it opens (`running` = a request is in
  flight); a resize drops the box and with it the menu (`menuOpen` notices). `tests/test-menu-open.js` drives it headless. The drawing code is generic and goes to qjs-modules'
  `terminal/widgets` if it turns out so.
- **Context (decided 2026-12-30).** The menu offers what applies to the thing under the pointer;
  `lib/tui/menu-context.js` `contextItems` builds it. An item that does not apply is left out, not greyed.
  Order, a separator between: running request, the block or pane under the pointer, view, side pane, application.
  The title names the block (`prompt`, `reply`, `panel #3`, `tool #7`, `side pane`), else `phalanx`.

  | under the pointer | its own items |
  |---|---|
  | prompt, reply | open it, copy it |
  | panel | open it, copy it |
  | tool line or box | open or close the box, view, copy |
  | side pane | the views, previous / next, off |

  A block says what it is by a `target` property on its click action (`fn.target = { kind, n, text }`).

`XDG_CACHE_HOME`/`XDG_CONFIG_HOME` override the bases (tests set them to a temp dir).
All JSON writes use `writeConfigFile` (write + rename). Persisted data survives
a restart and is the source for startup lists (likely routes need no network).

## 19. Self-edit and restart

The harness can edit and restart itself (`/restart`, the `restart_harness` tool).

- `initHarness(root)` finds the source tree (`isSourceTree`: has `smoke.sh` and
  `repl.js`) — the running script, or one next to the project — and
  `snapshotHarness()` copies the running version aside (`harness.snap`).
- Edits to the harness's own files ask the user every time (`touchesHarness`,
  `approveSelf`, `--self-edit`); `SELF_NOTES` tells the model.
- `prepareRestart(opts, messages, base, overrides)`: runs the **check** first —
  from a source tree `sh smoke.sh repl.js` (≈13 s: imports of every `lib/**/*.js`,
  a few tests, a pty start with 8 commands; timeout 180 s), else `qjsm repl.js --help`.
  A failing check aborts and leaves the session unchanged. Then it writes the
  state (messages, model, mode, skips, session id) to a temp file and
  returns the new argv (`--resume FILE`) and a fallback (the snapshot).
- `restartHook`: runs cleanup handlers, then either hands the request to the
  parent process that started it (`PHALANX_RESTART_FILE`, exit code 75) or
  becomes a supervisor that `exec`s the new process, falls back to the snapshot if
  it dies within 15 s, and loops while children ask for another restart.
- The conversation, session id (sticky routing, handoff) survive; the prompt queue does not.

## 20. Tests and verification

- `tests/test-*.js`: plain scripts (they import `../lib/...`), run from this directory as `qjsm tests/test-x.js`; a test throws
  (or exits non-zero) on failure and prints `test-x: ok`. Run all:
  `for t in tests/test-*.js; do qjsm $t >/dev/null 2>&1 || echo FAIL $t; done`.
  They use mocks and fixtures only; **none runs against a live gateway** (see
  `TODO.md` for what was never seen in a real terminal).
- `tests/test-pager-select.js` needs a tty (`script -qec "qjsm tests/test-pager-select.js" /dev/null`);
  it skips itself otherwise.
- `smoke.sh [REPL.js]`: the restart gate (§19); `SMOKE_ARGS`, `SMOKE_READY_MAX` (seconds to wait for the ready line, default 90).
- Syntax and names: `node --check file.js` is a fast pre-check (the code is plain ES modules);
  `node --expose-internals check-names.cjs repl.js $(find lib -name '*.js')` finds undeclared and doubly declared names.
- Health numbers: `qjsm usage-baseline.js --days 1` (before/after a change to failover or exploration).
- Add a test per new `lib/` module, named after it; keep tests independent of the
  network and of `~/.cache` (set `XDG_CACHE_HOME` to a temp dir *before* importing
  modules that read it, as `test-exploration.js` does).
- When a test needs the `terminal` module's speed or a real terminal, say so in its header.

## 21. Conventions and invariants

- **Language**: code, comments, docs, commit messages in English.
- **Comments**: block comments above functions explain *why* and the data shape;
  lower-case style, no ceremony. Public functions of a `lib/` module have a short
  usage example in the file header.
- **Surgical changes**; match the surrounding style (2-space indent, single
  quotes, `if(` without a space).
- **Commits**: stage files by name; no `Co-Authored-By` trailers in this project;
  every change of the harness is logged in `ChangeLog` in this directory (GNU
  style, format in the repo-root `CLAUDE.md`), not in the repo-root `ChangeLog`.
- **`TODO.md`** is the project's task list: every feature gets a "Done / Open"
  section; update it in the same change.
- **One entry per line in every table** (`fitTable`), colours via the shared
  palette (`look.js`), model names coloured by strength, times and percentages
  amber, good green, bad red/orange.
- **Never block the loop** (§2); **never scan big tables per call** (cache with a
  `WeakMap`/TTL); **never call `terminal.js` `truncate`/`wrap` on hundreds of lines
  per key press** (§22).
- **Background work reports through `emit`** (verbose-only) and only the result
  the user asked for goes to the normal view.
- **Hooks are module-level** (`let xHook = null`) and assigned in `main()`;
  `lib/` code never reaches back into `repl.js`.
- **Privacy**: the exploration and probes send only synthetic text
  (`probe-context.js`), never the user's conversation, to the many free providers.

## 22. Gotchas that have bitten before

- **A table is laid out for one width**: rewrapping its rows as text destroys the box. `MarkdownStream(width,
  { reflow: true })` puts a mark (OSC 7777: row count, source) before it, `Tui#write` and `prependHistory` make it a
  panel that is drawn again per width. Set `reflow` only for text that goes into `Tui#write`.
- **Never grow a long array in place** with `splice` or `unshift` (QuickJS
  leaves it slow: push plus `splice(0, 1)` on 10000 elements goes from 22 to
  450 us, for good). The history arrays of `Tui` are replaced by `slice` +
  `concat` (`doc/21_TUI-PERF.md`).
- **A websocket frame over 2 MiB is lost, silently, with every later one**
  (qjsm `serve`; `send` in `web/server.js` swallows errors). The history frame
  of a long session was 2.9 MB, so the page stayed at "loading... 15%".
  `fitFrame` in `web/history.js` keeps it under 1.5 MB; send anything that can
  grow in pieces.
- **Duplicate class methods**: in JavaScript the later `handleKey` silently
  replaces the earlier one. `ChatREPL` once had two; the Ctrl-X chord lived in
  the shadowed one and never ran. Grep `^  name(` before adding a method.
- **`terminal.js` width functions are slow** (`charWidth` scanned range tables
  per character; ~1.2 ms per line in `truncate`, ~2 ms in `wrap`). A 613-row
  list took ~0.8 s per key. Mitigations: decorate/cut only visible rows
  (`Pager#decorate`); a faster `terminal.js` is in the qjs-modules repo (install
  pending). Do not "fix" it in this tree.
- **Rating cost**: `modelInfo` must stay O(1) per call (`infoIndex`).
- **Epoll was not the culprit** for a blocked TUI: measure with `setTimeout` lag
  before blaming the event loop.
- **Panels capture stdout**: do not open a panel in a command that runs while a
  reply streams.
- **Lone Esc vs. Esc sequences**: the editor delivers Alt-keys as `ESC`+key and
  `Esc Esc` as one key string; chat-repl treats a lone Esc specially (≈line 255).
  Alt shortcuts may be eaten by the terminal; every shortcut has a Ctrl-X chord.
- **`QUICKJS_MODULE_PATH`** uses `;` and replaces defaults (§2).
- **`lws.so` single runtime** (§2); `cmake --install .` in the source root can
  delete the installed `lws.so` (see `examples/phalanx` README / registry notes).
- **freellmapi quirks**: the key in `X-Fallback-Trail` is an *ordinal* (`key2`),
  never an id; a successful request shows no key. Dashboard calls need a session;
  without one `availability`, ratings by quota, exploration diagnosis and key
  tables degrade (`gateway.dashboard`, `hasLimits` checks everywhere).
- **Transient vs real probe failures**: a busy provider must not lower a rating;
  `isTransientProbe` and `diagnose` decide; never treat a 429 as "model bad".
- **Exploration entries and needles.** A passed entry carries `v` 3 (tier 0 as it is now); an older pass is `verified` but not
  `current`, so the run asks it again from scratch (`Exploration#current`). The tier 1 probe takes `seed`
  (`needlesFor(seed)`, `lib/gateway/probe-context.js`): each run varies codename, port and owner, `grade` uses the probe's own needles;
  without a seed the fixed `NEEDLES` stay (tests).
- **Tor control.** `newExit` authenticates with `CTRLPASS`, else (a local Tor) with the control cookie (`torCookie`: `CTRLCOOKIE`,
  `/run/tor/control.authcookie`, `/var/lib/tor/control_auth_cookie`); `newnym` asks `GETINFO newnym-wait` and waits it out (at
  most 12 s) before `SIGNAL NEWNYM`, since Tor answers a throttled NEWNYM with 250 OK and builds no circuit; callers ask for the
  address again until it differs (`exitAfterNewnym`, `autoExit`, `/proxy exit`, the keyless fix). `/model health` and the sweep
  event show what the probes cost (`Exploration#cost`).
- **Proxy policy (decided 2026-11-26, A1).** A keyed provider goes direct, kilo included: the proxy adds latency to every
  request (about +0.5 s on kilo) and the usage data cannot show a gain. Only a keyless key (its quota counts per address) is
  sent through the proxy by itself. A keyed provider with several keys gets its keys on the proxy **only while one of its
  models is limited per IP address** (`ipLimitedPlatforms`, kind `ip`), and loses them again once no model of it has been
  IP-limited for 30 minutes (`ipProxyReleases`; hysteresis, so a limit that returns is not chased on and off); the release also
  runs at startup, which takes the keys the old policy put on the proxy (22 of kilo) off it. `autoProxy` does both.
- **Live refresh (2026-11-26).** Every 2 minutes while the session is idle and no exploration runs, `watchLive` refreshes the live state
  of the verified models (`refreshExplored(availability, { notify: false })`: the last availability and one TCP connect, no request to
  the gateway, no standby or takeover side effect); the status bar shows `⌕ usable/verified live` when nothing is being probed
  (`Exploration#liveSummary`). Open: the TCP check goes to the gateway, not to the model's upstream.
- **Sweep options (2026-11-26).** `/model explore [--tier0] [--workers N] PATTERN..`: `--tier0` skips the tier 1 context probe (a sweep
  that costs 2 requests per model and no 3 to 12k prompt tokens), `--workers N` sets how many models are asked at once (1 to 8,
  default 2: the `concurrency` of `Exploration#run`). The options are words starting with `--`; the rest are patterns as before.
- **Address change verdict.** After `noteIpChange` the models that were limited are counted again at the recheck 25 s or more later
  (`ipLiftTally`): one `proxy` event says how many limits the new address lifted, per kind (`req/min 8/10, req/day 0/20, ...`);
  the events are kept in `events.jsonl`, so the data to adjust `ipLimitedPlatforms`/`clearCooldowns` (which kinds really lift) builds up.
- **Proxy latency.** `/proxy` shows what the proxy adds per platform: the median time to the response headers of the proxied
  against the direct requests of the last 7 days (`proxyLatency`, `lib/session/usage-baseline.js`), for platforms with 3 rows of each.
- **Availability tables.** `/api/models` (the chain) and `/api/fallback/routing` change rarely and are asked once a minute
  (`SLOW_TABLES`, `lastTables`), the other five tables (usage, limits, penalties, keys with their cooldowns) every load;
  `{ fresh: true }` asks all of them. `av.keyCounts` (platform to enabled keys) lets `spentPlatforms` (`lib/failover/fallback-trail.js`)
  say that every key of a platform ran out in the trail of an answer: the models only that platform serves are skipped
  for `TRAIL_SKIP_MS` at once.
- **No per-item call that re-derives the whole catalog** (found 2026-11-25 in the real
  lag.jsonl: 31 `getFilteredModels` calls of 100-150 ms inside one 6.8 s stall, and the
  4.8 s stall of strace.log.txt, which sits between the end of a /v1/models download and the
  seven requests of the next load). `/model skip` of a spent provider called `skipModels(name)`
  once per model of that provider, and each call built `allModelNames()`, which filtered and
  sorted the whole catalog (699 names, rated) just to learn the names. Now `allModelNames`
  copies the names (O(n)), and the provider loop calls `skipModel` directly: the names come
  from the catalog already. `timed` rows in lag.jsonl carry `where`, the callers, so the next
  one is found without a perf recording.
- **A stall with no timed section** is found by sampling: `qjsm tools/perf-stalls.js` records the running
  sessions with perf in 5-minute slices and keeps those with a `stall` row (`lib/perf-stalls.js`,
  `tests/test-perf-stalls.js`); the output is in `~/.cache/phalanx/perf-stalls/`.
- **No formatting or regex work inside a sort comparator** (found 2026-11-25 in a perf
  recording of a 6 s freeze: 61 % of the time inside `Array.prototype.sort`, 27 % in regex
  tests). `limitsText` formatted two table rows per comparison to read a flag that was
  known up front (570 ms for 1500 rows, 100 ms after), and `modelStatusTable` stripped
  colours with a regex per comparison. Work out the sort keys once per row (a `Map` or a
  field) and sort on those; `limitsText`, `limitedText` and `modelStatusTable` are `timed`.
- **Reasoning models** write their thinking into the content: the old
  system-prompt probe called them disobedient (16 of 276 models); tier 0/1 grade
  tool calls and recalled facts, not style.
- **Shadowed names**: QuickJS accepts a module-level function with the same name as an import, and
  the function silently wins (`exhaustedPlatforms` in `repl.js` once made the proxy trigger of
  `lib/gateway/ip-fix.js` inert). `check-names.cjs` parses with acorn, which rejects such a redeclaration, and
  also lists undeclared names (a missing import such as `fg` only throws when the path runs); run it
  before a commit.
- **`runCommand` must never read a pipe that a descendant may hold open** (found
  2026-11-25 in an strace of a 31 s freeze of the whole REPL: the `ss ... | grep`
  of `/split status` timed out after 3 s, the shell got SIGKILL, but `ss` kept the
  pipe's write end and the blocking `read()` on it hung the single thread until the
  user pressed Ctrl-C). Design: the command writes to an unlinked temporary file,
  not a pipe; after the shell exits (or is killed) the file is read, which never
  blocks, whatever a leftover background process does. Output is capped (4 MB: the
  command is killed beyond that). A pipe also deadlocked past its 64 KB buffer.
- **Restart safety**: anything the restart check imports must load without a
  network and without `~/.cache` state; keep `lib/**/*.js` import-clean.
- **A scraped web reply is not the model's text** (2026-12-27, qwen through
  chat-bridge). A code block arrives as `json`, the line numbers 1..N as text
  lines and non-breaking spaces as indentation, which `JSON.parse` rejects.
  `dropGutter` in `lib/planner/protocol.js` handles that shape; test a saved
  reply with `parseReply` when "I could not read your last reply" shows up.
- **A planner's report without a next step** is not usable, but it is kept:
  if `DONE:` follows, report and `DONE:` line are the run's result (`go` in
  `lib/planner/session.js`). Any other reply drops it.
- **The planner's file list includes uncommitted files** (`projectList`,
  `listWithSubmodules`, `lib/project/project-brief.js`), so their contents can
  be sent to the web chat. Ignore a file to keep it out.
- **The planner reads inside submodules; the brief does not**: `git ls-files`
  names a submodule as one path, so a planner could open nothing in it. `/brief`
  and explore keep `listFiles`, vendored trees would swamp them. A call with no
  `in` (`list`, `grep`, `heads`, the opening index) skips submodules, `list` and
  `grep` name them: qjs-sound has 8848 files with them, 402 without, a whole grep took 14 s.
- **A planner's read calls must not hold the event loop** (`recon.js`):
  `recon.call` is async; `grep` and `imports` pause between files once 50 ms
  have passed (one big file can hold the loop for 0.5 s) and end on
  Escape or `/stop`. Only files with a hit are redacted (all of qjs-sound's
  third_party, 182 MB, took 6 s to redact), and above 500 matching lines only
  counts are sent.
- **Setting `dialogs`** (2026-12-28): off, no form and no `choose()` dialog
  opens. Instead the command's help is shown in a boxed pane above the typed
  line, so the line stays where the eye is. There is no completion box: Tab
  and Shift-Tab move a yellow marker over the words of the pane's synopsis (in
  synopsis order), the value shows grey behind the line and in the pane's
  foot (`4000` marks `CHARS`), Enter takes it, Esc drops the marker. The pane has
  no `Usage` row. For `/agent` and `/planner` it is not the `/help` text but
  the command forms and every option with every value (`paneSynopsis`), so
  each one can be marked; a mark below the last row scrolls the pane
  (`lib/tui/help-pane.js`; `/agent`, `/planner`, `/review`, `/brief`,
  `/handoff`, `/config`), and `?` prints it. Tab completes every positional
  and option value of these (`complete-args.js`). A bare command runs or
  prints its usage, as without a form. Read on every use.
- **One `chat-bridge serve` for all phalanx processes** (decided 2026-12-28,
  `startBridge`). It keeps the tabs and chats of every client, so a second one
  would fight over them.
  - Found with `pgrep -f chat-bridge.*serve`, its port with `lsof -p PID`,
    checked with `GET /v1/health`. Only a bridge with its own browser (no
    `--attach`, no `--profile`; for a remote CDP host: that `--host` and
    `--port`) and the same `--allow-paid` counts: paid sites are never used
    unasked, so that one case can give a second bridge.
  - None: started detached (`setsid`, output in
    `~/.cache/phalanx/bridge-CDPPORT.out`). Not answering after 3 tries:
    killed and replaced. A lock directory (`~/.cache/phalanx/bridge.lock`)
    keeps two phalanx from starting two.
  - `stop()` never ends it. A running phalanx that finds it gone starts it
    again on the same port, so no client needs a new URL; the planner resends
    on ECONNREFUSED (nothing was delivered) and the new bridge replays the
    history into a new chat. 3 starts a minute, then it stays down.
  - runit service `chat-bridge` (port 8089), installed **disabled**: not
    linked into `/etc/service`. Enabled (linked, no `down` file), phalanx
    waits for runsv to start it and spawns one only if none appears; killing
    a hung one is its restart.
- **A restored model must reach the client too** (`bootResume`): setting
  `opts.model` alone left the requests on the configured default, while the
  session list showed the restored one. Check the model in the turn row.

## 23. Glossary

- **gateway / freellmapi**: the local OpenAI-compatible router over free providers.
- **bridge / chat-bridge**: free chat web sites behind an OpenAI API.
- **route**: `platform/model` a request is served by (`X-Routed-Via`).
- **row**: one provider's entry for a model in the gateway tables (`platform/modelId`).
- **model id**: the gateway's unified id (`groupId` merges provider variants).
- **READY / limited / cooling**: availability states; `kinds` say which limit.
- **pace time**: how long a window/cooldown still has to run before a limited
  model is usable again.
- **tier**: model strength 0 (strongest, violet) … 9 (unknown, green), from the
  gateway's `intelligence` or the name (`modelStrength`).
- **rating**: 0..100 "how good a pick is this model now" (`lib/gateway/rating.js`).
- **tier 0 / tier 1 probe**: the cheap tool-call probe / the synthetic-context probe.
- **standby**: the warm second model.
- **takeover**: a better model picking up a running task.
- **handoff / compaction**: the summarised conversation given to a new model.
- **sweep**: `/model explore PATTERN`, re-probing matching models.
- **verbose-only line**: transcript line of kind 1, visible only with Ctrl-O.

### Web model table (decided 2026-12-10)

The Sessions tab lists the usable models like `/model next`: control event `{type:'models', data:{current, scope,
rows}}` (repl.js `pushModels`, every 5 s while a client listens, only when changed; rows from `likelyModels`'
`row`). The page filters (short list: warm, verified lately, rated 55+; or all) and sends ordinary input lines:
`use` = `/model NAME`, `pin` = the model joins or leaves the `/model a,b,c` scope (`/model scope off` when none is
left). No new command channel. Notes keep their SGR colours (`lib/look.js` `mirror`), the page paints them with
`ansiHtml`.

### Web network pane (decided 2026-12-08)

The harness pushes its lws sockets to control-socket clients; the web console draws them.

- repl.js: while a control client is connected, once a second `control.event({ type: 'net_state', data })`, with
  `data = netState(ownSockets())` (lib/project/resources.js): `[{ id, protocol, state, local, peer, bytesSent,
  bytesReceived, rtt, bufferedAmount }]`. Sent only when it differs from the last one; the read is synchronous (tcpInfo).
- web/server.js forwards it unchanged as `{ type: 'net_state', data }`.
- web/app.js keeps the last payload per session and works out the rates itself (bytes/s against the previous payload,
  as `annotateRates` does in the TUI); the pane shows 10 rows at most. Chip: `SOCKS` when the peer port is 9050, else
  `DIRECT`; a red `✗` for a state other than ESTAB.
- Open: `#pane-network` sits in the right column of `web/console.html` (the 3-pane monitor grid is Reasoning/Tools/Execution).

### Background shells (decided 2026-12-17)

`run_command` with `background: true`, and every foreground `run_command`, is a job of `bgShells`
(`lib/agent/state.js`, a `BackgroundShells`). This is the shell registry; sub-agents stay in `background-agents.js`.

- **Entry**: `{ id 'bg-N'|'fg-N', kind, command, cwd, startedAt, elapsedMs, state, exitCode, pid, logPath, tailBuffer }`.
  States: `pending-approval` (no process, no event yet), `running`, `exited`, `killed` (a stop), `failed` (declined,
  rejected at the shell contract, spawn error). `start`, `list`, `logs`, `stop`, `wait`, `waitAll`, `prune`; `beginFg`
  registers a command the tool call waits for (`runCommand` gets `onSpawn` and `isStopped`, so `x` kills it).
- **Contract**: a background job waits for `confirmRun` (`approve`); with `shish --ast-harness` it runs through
  `runHarness` (`confirmAst`, output teed through `onOutput`), else through `spawnShell` (own session, output appended
  to the log by the child, so it survives the harness). Logs: `<scratchpad>/shells/bg-N-<ms>.log`; memory keeps the last
  32 KB.
- **Output that outlives us** (decided 2027-01-01): a harness run writes to `<log>.out`, removed when the job ends
  while we run; after "move to background" or `/restart` it is the job's log, since nothing tees it any more.
- **Foreground logs** (decided 2027-01-01): `fg-N-<ms>.log`, made with the first output; kept for the 10 ended
  foreground jobs the list keeps.
- **Across `/restart`** (decided 2027-01-01): running background jobs go into the state file (`handover()`) and the
  new process takes them up (`adopt()`): it follows `/proc/PID/stat` and the log, since they are not its children.
  The exit code is read from the zombie; it is unknown when someone else reaped it. A harness job cannot be asked
  to confirm a further command after that, it is declined. Foreground jobs end.
- `/bg`, `/bg list` and `/bg logs` are report commands: a panel in the TUI and in the web page.
- **Events**: a background job that ends (any state) enqueues `{ type: 'shell-exit', id, kind, command, exitCode, state,
  elapsedMs, logPath, tail, reason }`; foreground ones never. `takeEvents()` hands each out once, in exit order.
- **Delivery** (never mid-turn): `runPromptTurn` puts pending events in front of the user message (`deliverShellEvents`);
  idle, `wakeOnShellExit` queues `/bg --notify` with `repl.restoreQueue` (runs at once when idle, after the turn when
  busy), `runShellExitTurn` then makes the user-role message and runs the tool loop. Many events are one message with
  the tail lines shared out (`formatShellEvents`). A piped run has no idle prompt: `runToolLoop` waits for the shells
  (`waitAll({ ack: false })`) before it ends and delivers them as a message; at exit leftovers are killed.
- **wait_background** `{ ids?: string[], timeout_seconds?: number (default 120, max 600) }`: no ids = every active
  background job. Returns one block per job (state, exit code, time, log, last lines), `STILL RUNNING` at the timeout.
  A job returned by a wait is marked delivered: no second notification. The wait is a promise on the loop, other
  completions still queue. Allowed in plan mode (read-only).
- **TUI**: `ShellsPanel` owns the input rows like a `choose` dialog (`ChatREPL#openShells`, Down at an empty prompt);
  the status line shows `❯_ N bg`, reversed while the panel is open. `ChatREPL#requestExit` asks before `/exit`, Ctrl-D,
  Ctrl-C ×2 or ×3 when jobs run: stop and exit / `detach()` (foreground jobs end, background ones are left) and exit /
  stay. A signal (SIGTERM) kills the jobs (`killAll` in the cleanup handler) unless detached.
- **Tests**: `tests/test-background-shells.js` (registry, events, wait, the idle wake-up through a fake client and the
  real tool loop), `tests/test-shells-pane.js` (panel, Down, exit prompt; needs a terminal: `script -qec ...`).

### yield_control (decided 2026-12-08)

A checkpoint tool: the model calls it when a logical step is done, the harness ends the turn and offers the next prompt.

- Schema in `lib/agent/tool-requests.js` (`summary`, `suggested_next_prompt`); allowed in plan mode; never offered to
  sub-agents or `for_each` items (they have no user to yield to).
- `runToolLoop` (repl.js) does not run it as a tool: it prints the summary and `Next: ...`, answers the call, skips
  the other calls of that round, and returns. The suggestion goes to `ChatREPL.setPrefill()`. Decided 2026-12-09: it is
  only a proposal, never text of the line. While the input is empty it is drawn dark grey after the prompt (the
  ghost of `ChatREPL.ghost()`, wrapped over rows by `drawEditor`), Tab turns it into real text to edit or send, Enter
  on the empty line sends nothing, any typed key hides it, and the next submitted line drops it.
- Piped (no TUI): the summary and `Next:` are printed, nothing is pre-filled.
- The built-in system prompt tells the model to call it after each step of a multi-step task.

### Spinner (decided 2026-12-08)

With a fast model the phases (sending, waiting, headers, streaming, tool-call) follow each other within a second, and the
quip was picked from the phase of every frame, so the text jumped. Rules now:

- the quip is chosen once per 4 s slot (`slotQuip` in lib/tui/quips.js, by the phase at the start of the slot) and stays
  until the slot ends, whatever the phase does meanwhile;
- the glyph frame comes from the clock (`elapsed / 120 ms`), not from a counter of ticks, so a late timer skips a frame
  instead of showing two in a row;
- the facts (phase text, rates) are rebuilt twice a second at most, and the rule is written only when its text changed;
- `setPhase` redraws the status pane at most every 80 ms (leading edge at once, one trailing redraw).

### Activity lamp (decided 2026-12-30)

The last status row starts with a lamp: black text on a vivid gradient, one width in every state.

| lamp | phases |
|---|---|
| idle | none and no turn running; `you` (waiting for the user) |
| thinking | sending, waiting, headers, reasoning; a running turn between two requests |
| responding | streaming, receiving |
| tool-call | tool-call, tool, sub-agent |

On a change the background swells towards white 3 times in 1.5 s, redrawn every 80 ms, then rests (no timer at rest).

### An updated install (decided 2026-12-30)

A running session notices a `cmake --install` that changed the code: `CODE_ID` (hash of the installed `bin` and `lib`,
made at configure time) differs from the one read at start (`lib/session/update.js`). Web or doc changes do not count.

- The status row shows `⟳ /restart` where `/help` was; both are clickable (`lib/tui/status-click.js`).
- The first command typed after an install asks: restart, then run it / run it now / cancel. Once per install.
  Prompts, remote lines, `/restart`, `/exit`, `/stop` are never held back.
- The held command goes to the new process in the restart state (`thenRun`).

### phalanxd service (decided 2026-12-08)

`phalanxd` is `web/server.js` run by qjsm under runit; it needs no Bun (qjsm has `Bun.serve`/`Bun.connect`).

- Source: `runit/phalanxd/run.in` and `log/run` (svlogd). cmake fills `@CMAKE_INSTALL_PREFIX@`, the qjsm found, user,
  host and port (`PHALANXD_USER|HOST|PORT`, defaults roman, 127.0.0.1, 8099) into `run` and installs it into
  `PHALANXD_SERVICE_DIR` (default `/var/service`; empty: no service; not yet enabled by the install). The web files go to `<prefix>/share/phalanx/web`.
- Installing only puts the directory in `/var/service`; runsvdir watches `/etc/service` (-> /etc/runit/runsvdir/current),
  where each service is a symlink, so enabling is `sudo ln -s /var/service/phalanxd /etc/service/phalanxd` (root).
  A restart of the server is `sv restart phalanxd`.
- The install restarts a running server without root (decided 2026-12-30): `cmake/restart-phalanxd.sh` terminates the
  `qjsm` of this install whose parent is `runsv`, which starts it again. It runs as the service user, so no sudo; a
  server started by hand is left alone. Skipped with `DESTDIR` set.
- `log/main` is created by the install: svlogd does not, and the log service restarts every second without it.
- The run script sets `XDG_RUNTIME_DIR=/run/user/<uid>`: runsv has none, and the sessions' control sockets are there.

### Panels and notes in the web Monitor (decided 2026-12-10)

What the TUI log shows besides the conversation reaches the web as `activity` phases `panel` {n, id?, title, text, vonly}
and `note` {n, text, kind}: `showPanel`, `reportLine`, `livePanel` (`mirrorLive`: at most every 250 ms, the latest text
wins, the web redraws the card of the same `id`), and `note()`/`card()`/`waveNote()` of `lib/look.js` through
`setNoteSink` (not while a report command's stdout is captured into its panel, `capturing`). The `→ model` panel of a chat
round is not mirrored (the `request` phase is it).

The same lines go to `transcript.jsonl` of the session (`lib/session/transcript.js`; live panels at idle, `flushLive`), `n` =
messages in the conversation then. `web/history.js` returns them with the conversation (system messages and full prompts
included, long ones folded by the page) and `history()` in `web/app.js` puts each before message `n`: that is the backlog
of a page that attaches later, and it survives `/restart`. A live panel still running at the attach comes from the control
socket itself (`#live`, sent after `hello`, cleared by `endLive()` when the journal gets it at idle).

Verbose is decoupled: verbose-only panels (`vonly`) are always sent; the page hides them with CSS until its own Verbose
button is on (kept in localStorage). The TUI's `/verbose` and Ctrl-O do not move it, and its button does not send `/verbose`.

### Web console login (decided 2026-12-10)

The console can start and steer sessions, and nginx publishes it, so it needs a login that is asked once per browser.

- One shared secret: `<configDir>/web-token` (64 hex chars, mode 0600), made from `/dev/urandom` at the first start.
  `qjsm web/server.js --show-token` prints it; deleting the file and restarting rotates it and logs every browser out.
- `POST login` (JSON `{token, path}`) with the right token sets the cookie `phalanx_auth=<token>`: `HttpOnly`,
  `SameSite=Strict` (this also stops cross-site websocket hijacking), `Secure` when `X-Forwarded-Proto` is https,
  `Max-Age` one year, `Path` = the directory the page is served from (so under nginx's `/phalanx/` the cookie is not sent
  to other apps on the host). A wrong token waits 1 s and answers 401.
- `isPublic` (`web/auth.js`) lists what needs no cookie: `login`, `login.html`, `sw.js`, the manifest, the icons
  (browsers fetch these without credentials) and the console's static code, for the chat view framed on another site
  (`doc/27_OVERLAY.md`). Data and the websocket upgrade answer 401 without it, `/` the login page. An installed app and
  the browser share the cookie, so the PWA never asks again.
- `--no-auth` switches it off (development, tests). `web/auth.js` holds the pure parts (`parseCookies`, `safeEqual`,
  `cookiePath`), tested by `tests/test-web-auth.js`.

`/quota.json` asks the gateway dashboard with the tokens of `web/dashboard-token.js`: the one in phalanxd's env,
then the one a session read from the browser (the env one runs out after 30 days). Test:
`tests/test-web-dashboard-token.js`.

### Transcript scrollbar and clicks (decided 2026-12-30)

- No side pane: the transcript is one column narrower than the terminal; the last column is its scrollbar as soon as
  the log is longer than the screen. With a pane the scrollbar stands in for the divider, only while scrolled up, so
  at the bottom the screen looks as before. A press beside that column still drags the divider.
- A click opens what `/view` would: panels by their owner id (`Tui.onPanelClick`), messages by invisible marks
  (`Tui.clickText`, OSC 7778) kept in the history lines, so re-wrapping and scroll back keep them without another
  per-line array. `lib/tui/open-message.js` finds the message by its text; a removed one opens as shown.

### What `/review` reviews (decided 2027-01-01, not built)

- the reviewed range runs from the message that started the task to the newest one. That message is a typed prompt,
  or a tool result that delivered the task (a task file read).
- every kind of message in the range can be reviewed: prompts, tool calls and results, replies, reasoning.
- a diff is one part of the report when there is one, not a precondition: work without file changes, or already
  committed, is reviewed too. An approval commits only what is uncommitted.
- diffs of the task's commits go in whole. To make room, the conversation is shortened first (old turns, long tool
  output). A file's diff is never cut.
- if the diffs do not fit: the list of all changed files with line counts, then as many whole per-file diffs as fit,
  the left out ones named. The reviewer asks for those, and cannot approve while any is unread. With `recon=no` the
  diffs go in several messages and the verdict is asked after the last.
- open: how the start is found (proposed: the newest prompt that is not a "continue", `from=` overrides).

### Reports during a run: an explicit `on=` (2027-01-01)

The user's rule: `on=turn` or `on=rounds:N` that was typed or remembered, not the default, asks for reports
whatever `mode=` is; `mode=manual` asks before each one.

- it implies `monitor=on`, unless `monitor=` was said.
- it turns on the check of the planner's own worker run (`allow=` still has to name `interrupt`): every N rounds,
  with `on=turn` only on trouble. Without it the check is every 4 rounds, in `mode=auto` or after "stop asking".
- declining a check leaves that one out; the worker goes on.
- `/monitor ID rounds:N` on an open planner holds from its next worker run.
- checks and reports happen between tool rounds, not inside one long answer.

### Rolling review: `role=reviewer` (built 2027-01-01)

The user's idea: a reviewer is more than a monitor. Lap by lap it gets what changed since the last one (what is
sent is selectable), builds up a picture, and sees that the main model gets its task done.

- ladder: note, nudge, amend, stop, clear and reprompt, take over in the planner role.
- a `role=reviewer` agent is a monitor with verdicts: `monitor=on` and `on=rounds:4` unless said otherwise.
- a lap is a monitor report, numbered: the turns, the check state and the diff of the files its write tools
  touched (against HEAD, whole files up to 8000 characters, the rest named; `replies` without `tools` leaves it
  out). The rules go with each lap until a reply shows they arrived.
- the reviewer starts its answer with `LAP n: ok|note|nudge|stop|clear|takeover`; amending is a nudge. A nudge
  goes out as monitor advice (`act=auto` unless `act=` was chosen, at most 3 in a row).
- a stop, clear or takeover that judged an older lap than the newest only shows.
- without asking: note, nudge, amend, and stop (as `/stop`, the queue stays) when the work is hopeless, wastes
  tokens or is useless. Only with the user's yes: clear, and the takeover as planner.
- a clear is preceded by the reviewer's handoff (done, wrong, what stays in the working tree), which goes with the
  task into the fresh context. The task is the newest prompt that is not "continue" or monitor advice.
- takeover: clear, then the reviewer gets the task and handoff as a planner goal and stops monitoring.
- `lib/planner/rolling.js` holds laps and verdicts, `monitor.js` sends them, `run.js` wires stop, clear and takeover.
- not there: `feed=` is parsed and does nothing; shell writes are not in a lap's diff.

### Reviewing a removal (decided 2026-12-30)

- `v` on "Remove these N messages?" (and "Summarize these") opens all of them in the pager, in full and in order,
  then returns to the question. A horizontal line marks each message boundary; the status line names the message at
  the top of the screen (`msg 70 · tool run_command · 3/24`).
- The pager takes them as `parts` (`{label, text}`), wraps each on its own and so knows where each one starts.

### Scrolling a panel with the wheel (decided 2026-12-09)

A live panel (`livePanel` in repl.js: reasoning, tool, request) shows at most `max` lines and says "N more lines".
The wheel over it now scrolls the lines inside the box:

- `Tui.panelAt(y)` gives the id of the panel under screen row y; `Tui.onPanelScroll(id, fn)` registers `fn(n) -> moved`
  for a panel. `ChatREPL.handleMouse` offers the wheel to the panel first; at the panel's top or bottom (or over no
  panel) it scrolls the transcript as before, so a long panel never traps the wheel.
- A tail panel (streaming reasoning) follows its end until the reader scrolls up; scrolling back to the end follows
  again. A head panel (tool output) starts at its first line. `/view N` still shows all.
- Only panels that are cut at all scroll (`livePanel` registers the handler); the split pane keeps its own wheel
  (x right of the transcript) and Alt-PgUp/PgDn.

### Web inspector (decided 2026-12-09)

The right pane of the web console is a set of tabs, one per detail view of the TUI plus two the TUI lacks.

| tab | content | source |
|---|---|---|
| Overview | context bar, git stat, socket count, project root | `inspect.overview` |
| Diff | the file changes of the session, newest first (TUI `/split diff`) | `inspect.diff` |
| Git | `git diff --stat` and the diff of the root (TUI `/split git`) | `inspect.git` |
| Status | the phase, request, traffic, process (TUI `/split status`) | `inspect.status` |
| Net | sockets with rates (TUI `/split net`) | `net_state` |
| Context | tokens per category, the messages with role and size, last prompt and cached tokens (`/context`) | `inspect.context` |
| AST | the last parsed script as an expandable tree, with the verdict of the harness | `inspect.ast` |

- Wire: `{ type: 'inspect', data: { ...changed keys } }`, built by `lib/agent/inspect.js` (plain text, no ANSI), at most once
  a second, only keys that changed, only while a control client is connected. `ControlSocket.inspect(patch)` merges into
  a snapshot that a client connecting later receives at once. `ast` is sent when shell_parse runs and when the harness
  asks for confirmation (with `blocked`).
- Page: state is per session (`view.insp`); switching the session redraws every tab from that session's state, so nothing of
  the previous one (or of the demo) stays. The demo session fills its own state from the mock.
- History of a session whose name is not the cache key (a branch name): the server looks for the cache directory of the
  project (`<basename of root>-*`, same `root` in its state.json), newest first.

### Gotcha: a boot phase copies a runtime value that is set later (2026-12-17)

`const { control } = runtime;` at the top of a `lib/boot/*.js` phase is a snapshot. `control` is set last, by
`bootRepl` (`startControl`), so every earlier phase kept `null` forever: no session name in the status line, no output or
`ready` event for `phalanx-ctl`, and `/restart` never closed the old socket (the new process then became `name-2`).
Read `runtime.control` where it is used. The same holds for any value a later phase assigns (`tui`, `repl`, `gateway`
before their phase): inside a closure, use `runtime.X`, not a copy taken at boot.

### Gotcha: probe verdicts for media depend on the route (2026-12-18)

A gateway model is served by several providers and the reply `model` names the one that answered. One of them can drop
an `input_audio` part and still answer 200 ("No audio content provided."). `max_tokens` does not choose the route. The
probe stores `route`, `maxTokens` and `dropped`; read `doc/09_MODALITIES.md` "Audio and the route" before trusting a "no".

### Gotcha: std.err is the terminal (2026-12-09)

### Gotcha: bounded-mode refusals are not `read_file` output (2026-12-16)

The refusal lines of a bounded profile (`createBoundedInterceptor`, `lib/agent/loop-control.js`) are tool *nudges* the
interceptor returns before `read_file` ever runs; the tool panel shows the nudge text as the result, so a refused call
reads as `✗ 1 lines, 121 chars` even though the file was never opened and no size limit was hit. The wording says what
is wrong and what to do (e.g. `read_file needs start and end, at most 120 lines per call ... e.g. start=1 end=120`);
do not reintroduce "Read limit reached" for the missing-`start`/`end` case - that phrasing made a model conclude the
file itself was too large and fall back to `cat` in `run_command`. The over-120-line case keeps the real limit message.

`/bounded off` (decided 2026-12-16) lifts every read cap, not only the interceptor: `runToolLoop` offers `unboundedTools(TOOLS)`
(`read_file` takes just `path`, no 120-line text), and `toolLimits(profile, false)` gives `whole: true` and 64 KB. Then
`executeTool` does not force `start`/`end` (that clamp, at most 120 lines, runs only with `limits.bounded`) and
`readFile` skips the 150-line soft cut. `/bounded off` also turns off the loop-waste stop (`isLoopWaste({ bounded })`); the repeat and stall guards stay. Bounded on or auto-with-a-bounded-profile is unchanged. Test: `tests/test-bounded-off.js`.

`console.warn` and `console.error` write to `std.err`, `console.log` to `std.out`. The TUI redirects both `puts` into the
transcript (`Tui.start`); anything that writes to fd 2 by another route (a child process sharing the terminal, `os.write(2,
...)`) still lands on the prompt row. Test: `tests/test-tui-stderr.js`.

### Model profiles and token guards (decided 2026-12-09)

From the triage of the session cache: the costly turns were repeated timeouts (48), a failing command run again (47),
repeated identical calls (36), interrupts after long read-only loops, and tool results of 30-60 KB.

- Already in place: repeated identical calls return the cached result until a write clears it; stale rounds withdraw the
  tools; nudges are capped; old tool results are elided when the window fills.
- New, for every model: the stop gate counts timeouts and exit 126/127 as failures of the tool; a timed-out command's
  result says not to rerun it unchanged; `run_command` keeps head (a third) and tail (two thirds) of a long output.
- New, per family (`lib/agent/model-profiles.js`, `agnes*`, `nemotron-3-ultra*`, matched on the model or, under the
  gateway, `routedVia` of the last request): `readBytes`, `cmdBytes`, `stopGate`, `maxStale`, `maxNudges`, and a
  work-style note appended to the system prompt. A user-set `--max-stale` wins over a profile.
- Limit: the note is added when the session's model name matches; under `auto` only the limits follow the routed model.

### Model Behavior & Triage (2026-12-09)

The tool descriptions, the "Failure recovery" rule of the base prompt, the stop gate, the output limits and the per-family profiles are
driven by what sessions did, not by taste. The evidence, the method (`tools/triage.js` and the 3-task benchmark), the failure modes
and the before/after numbers are in [`12_TRIAGE.md`](12_TRIAGE.md). Change a guard only with new numbers from the same tool.

### Interrupts, in order of force (2026-12-09)

Ctrl-C while a request runs: 1st press aborts the request (and every running sub-agent's connection, streams included), 2nd within
2 s halts the whole loop and empties the prompt queue (`#haltAll`), 3rd within 2 s is the failsafe: the terminal is given back and the
process ends at once with status 1, nothing saved or cleaned (`#forceQuit`). `/exit` and `/quit` never queue: `handleCmd` runs
them before the queue check. Ctrl-D while a request runs ends the process at once too.

### Retries after a failure (decided 2026-12-09)

`chatRound` (repl.js) asks again on another route only when the user did not stop the request. `lib/failover/retry-gate.js`:
`isInterrupt(e)` (the clients' `Error('interrupted')`, or `e.stopped`) is thrown at once, no failover, no wait. Every retry waits
until `MIN_RETRY_MS` (500 ms) have passed since the last failure (`cooldownLeft`), so an instant refusal (429, a dropped
connection) is not followed by a burst of requests; Esc and Ctrl-C end that wait. The status rows are redrawn at most every 66 ms
(`Tui#drawStatus`, merged into one trailing draw) and the activity line likewise (`Tui#setActivity`), so a flood of network events
does not repaint the terminal each time. The spinner frame comes from `Date.now()` (a lagging loop skips frames).

### Delegation: agentic by default, ingest on request (decided 2026-12-09, changed the same day)

A sub-agent keeps its tools (list_directory, read_file, grep; run_command unless `read_only`), also on a small local model: it
can call them. What sank it was the size of one result (a `list_directory` of 1042 lines filled the 4B context), so the loop
cuts what a sub-agent sees: `SUB_LINE_CAPS` (repl.js) = list_directory 100 lines, run_command 50, with the hint "output
truncated to save context. Please narrow your search." (`capLines`, lib/agent/command-output.js; `opts.lineCaps` is set only
for sub-agents). The docs brief and DELEGATE_NOTES tell it to use targeted paths. The primary is told the sub-agent can explore
("Search the repo and summarize ...") and need not find the files itself.

`files` are starting points in the sub-agent's task. With `stateless: true` the harness instead reads them and gives each to the
model as one plain request without tools (`lib/agent/ingest.js`, `ingestRun`): up to 60 files, one from each path in turn (a
survey of fifty directories reads each), a file over 12 KB as head 8 KB and tail 4 KB, answers folded to `path: notes` lines. Use it
for a plain read-and-summarize of known files. The Ollama client's request timeout is 15 minutes (cold start, large context).

### Small-model scenarios (`tools/scenario-bench.js`)

`lib/project/scenarios.js`: recon, shell and edit cases with mechanical checks; design and case files in
`doc/19_LOCAL_SCENARIOS.md`. Test: `tests/test-scenarios.js` (needs `bwrap`).

### Comparing local models (`tools/model-compare.js`)

Which model to give `/brief`, `/compact` and `/handoff` is measured by calling the same functions those commands call,
one model after another, on a chosen project and saved session. The scores (`lib/project/model-score.js`) only count
paths: real vs invented, and written files still named. Whether a text is right is judged by reading the saved outputs.

Only models wholly on the card are compared. `ollama ps` is not proof: it said `100% GPU` for a model with 3.5 GiB of
weights left in system RAM. So a model is skipped when its file is larger than the free VRAM, or when loading it grew
the used VRAM (`nvidia-smi`) by less than its file size.

### Project brief (`/brief`, `lib/project/brief-run.js`)

`parseBrief` (`brief-spec.js`) turns the command into a spec; `runBrief` picks: a container root gets the repository list
(`brief-container.js`, no model), `condense` runs `buildBrief`, `recon` runs `reconProject` (`brief-recon.js`: facts
gathered by the harness, one call without tools), else `exploreProject` and, unless `explore` was asked for by name,
recon when it fails. State files (`isStateFile`) stay out unless the `state` section is asked for.

Explore: a small model calls tools well but stops early, so the harness steers it:

- it lists the root and reads the top 3 documents (`pickDocs`) before the first round;
- the root listing ends with the files the docs refer to (`docRefList`): only those that exist, the ones named by the
  most docs first, at most 50, so a big project cannot fill the model's context with them;
- a final answer before 3 files were read (fewer if there are fewer docs) is refused, at most 2 nudges;
- at most 6 rounds, results cut to 4000 chars; after 2 rounds with nothing new the next one has no tools;
- the brief is the harness-rendered tree plus the model's answer, cut to the size.

The client is injected (`o.client`) so both are tested with scripted fakes (`tests/test-explore.js`, `LIVE=1` for a live
run, and `tests/test-brief-spec.js`). Tab offers file names only where `completeArgs` returns null.
Detailed help texts: `lib/commands/help-detail.js`, colored by `help-color.js`. Argument completion: `lib/tui/complete-args.js` (what), `match-args.js` (matching); a new command needs an entry there (`test-help-complete.js`).

The brief cache (`brief.json` in the root's session dir under the cache dir, `briefFile(root)`) is keyed by the resolved absolute root (`realpath`), never by the
string the user gave: the default root is `.`, which is a different project in every working directory, so a relative key
made all of them share one file (`/brief show` printed another project's brief). Only `lastBrief`, `storeBrief` and
`buildBrief` (`project-brief.js`) touch it, and `/rename` leaves it in place.

## Delegation gotchas

- Background sub-agents share module state with the parent (`subAgentInfo`, the phase line, `writeCount`): the status line
  may name the wrong one for a moment, and a sub-agent's write counts as the parent's. Cosmetic; give them different files.
- `restart_harness` cannot `execve` under QuickJS: it starts a new `qjsm` and waits for the old one, so N restarts leave
  N waiting `qjsm` processes until the session ends. Harmless, but `ps` shows them.
- The primary is not told the candidate models in its system prompt (it would cost tokens on every request and change the
  prompt whenever the ranking does); the result of `spawn_agent` names the model that ran.

## Migrating an entry point (planner -> plan script -> executor)

Full description: `doc/04_MIGRATION-TOOLS.md`.

```sh
bun tools/extract-js.js --migrate-plan repl.js --out=plan.sh [--phase-lines=120] [--smoke=CMD] [--commit] [--comments] [--dry-run]
sh plan.sh            # run, or resume after a failed step
sh plan.sh rollback   # restore the tree from the per-step backups
```

- `extract-js.js --migrate-plan` (planner, `tools/lib/migrate.js`) reads the entry point and emits a self-contained, resumable shell script:
  `.migration-state/state.env` (BASE_COMMIT, STEP_DONE, MADE_COMMITS, TOTAL_STEPS, PLAN_ID = cksum of the script), per-step
  tar backup of `lib/` + entry, smoke test after every step, restore on failure. `--dry-run` prints it and writes nothing.
- Each step is one call of the executor, `move-function.js`: `--step=KIND` for `ensure-expose`, `wrap-arrow`, `wrap-phase`,
  `hoist-main`, `split-top`, `finalize-entry`, `verify` (low-level tools `wrap-arrow.js`, `wrap-phase.js`, `hoist-main.js`,
  `split-top.js`, `lib-imports.js`, `live-reads.js` do the edits), plain `move-function.js ENTRY name:dest --move` for moves.
  A step prints the paths added/modified/deleted, checks that what it wrote parses and that every name it reads resolves; exit 1 otherwise.
- Result: phases of `main()` in `lib/boot/<phase>.js`, top-level state in `lib/<area>/state.js` (reassigned values are `runtime.X`
  assigned by their owner), the entry a thin call chain with an orientation header and its old file comment.
- Self-test: `qjsm tests/test-migrate-plan-script.js` (plan + run + rollback on `tests/fixtures/migrate-sample`).

## Output highlighting

A tool call's text arguments (`content`, `old_string`, `command`, ...) are coloured by their syntax when it is known:
diff, shell, JSON or source, by the `path` or the text itself (`argSyntax`, `lib/look.js`); else grey.
A string argument in double quotes (`command="..."`) is on a dark gray background (`ARG_BG`), the name is not.

An edit (`edit_file`, `insert_above`) is shown by what it changes: its text arguments come last on the line, each
cut to one row, and a line diff follows (`lib/tui/line-diff.js`; unchanged runs collapsed). The click box has the
arguments in full.

One concept for the transcript and for the panes. A line is one of four kinds; the colours are the same in all of
them.

| Kind | Example | Colours |
|---|---|---|
| tool call | `explore: grep {"pattern":"x"} -> 12 chars` | tool name in its own colour, the whole JSON argument in one grey (never tokenized) |
| round statistics | `explore: round 1/6, 4881 chars, tools offered` | numbers and sizes |
| status | `explore: the first answer includes loading the model` | label, the rest dim |
| log | `explore: preloaded lib/a.js  4000 chars` | paths, sizes |

- **Label.** A leading `word:` is in the accent colour.
- **Numbers.** Integers and floats are coloured, digits inside a word never (`qwen3`, `agnes-2.5-flash`, `v1.2`).
- **Model names** (`qwen3:4b-instruct`) are in `MODEL` (theme).
- **Where.** `highlight()` (`lib/look.js`) does numbers, models, paths for any text; `logLine()` adds the label,
  tool names and tool calls for pane and log lines. New panes use `logLine()`, not `dim()`.
- **Old calls.** The bracket of `summarising old result N/M (…)` is dim as a whole: a coloured tool name there
  reads as a call that is running now.

### Sextant spinner (decided 2026-12-30)

The spinner is drawn from a matrix of sextant pixels (a character cell is 2 x 3), not from a list of glyphs.

- `lib/tui/sextant.js` is the generator only: a `SextantMatrix` of any width in cells, turned into text, with an
  optional foreground colour per cell. It knows nothing about spinners.
- `lib/tui/spinner-anim.js` holds the patterns (frame number to matrix) and the colour sweeps (cell, frame to rgb).
  A new pattern or sweep is one entry there.
- Settings `spinner` and `spinnerColor` (`/config set`) pick them, used at once; the default is `auto` in `rainbow`.
  `orbit` is the old one-cell running light.
- `snake` is the game on 5 cells: it heads for the food with a random turn now and then, grows by eating, and is
  cut short when it gets long or trapped. It is a fixed run of frames, so frame `n` is the same every time.
- The snake keeps off its own body: it takes a move beside itself only when there is no other.
- The TUI rule is dim: a coloured spinner switches dim off for itself and back on, and the rule is measured by its
  visible width. Inverse rows (raw view, scrolled back) and the plain (no TUI) spinner are uncoloured: a
  foreground colour would become the background there, and plain output is read by delegates.

### Two-row spinner in the prompt (decided 2026-12-31)

The TUI prompt is `◆ ····· ❯❯`; its slot holds the spinner while one runs, else the model (`promptModel`, in its
strength colour; `idleSlot` of `Tui`). The spinner is at most 5 cells wide and 2 rows high (10 x 6 pixels): in the
rule next to the quip, and in the prompt's slot below it. While it is one cell (`orbit`, `comet`, `auto` before it
is bored) it is in the rule only, and the prompt keeps the model.

- No row above the rule: the transcript keeps its height.
- The slot is as wide as its content (decided 2026-12-31), so the quip and `❯❯` follow a one-cell spinner.
  The typed text moves with it; a change of the slot lays the input out again.
- The plain (no TUI) spinner stays one row high.

### The bored spinner and Life (decided 2026-12-30)

The default pattern `auto` tells a short story by the age of the wait:

| From | Shows | Width |
|---|---|---|
| 0 s | one pixel and its tail circling in one cell | 1 |
| 4 s | bored: the tail crawls out to the right and becomes the snake | 1, growing to 5 |
| 34 s | a 5-cell view into a Game of Life world | 5 |

- Every wait starts at one cell, so a quick answer never shows more.
- `lib/tui/life.js` is the engine and the creatures; it knows nothing about spinners. The world is larger than the
  view, and the camera goes where cells are changing.
- The view starts where the seed has the most live cells; every 40 generations it jumps to another spot where cells
  are changing, so any part of the world gets shown (2026-12-31).
- Only patterns that never end: oscillators, a shuttle and a gun in a world with a dead edge, spaceships on a
  torus. The next one takes over after a while.
- The world is kept across waits, so it goes on where it was; a Life frame is therefore not a function of `n`.
- `/config set spinner snake` or `life` shows that one alone, from the first frame.
