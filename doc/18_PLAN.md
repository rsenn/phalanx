# phalanx: plan of the open work (2026-11-25)

The pending tasks and unimplemented ideas of all markdown documents (`TODO.md`, `doc/16_HEALTH-EXPERIMENTS.md`,
`doc/10_GATEWAY-PROPOSALS.md`, `doc/17_ARCHITECTURE.md`, `README.md`, `BUGS`), split
into coarse tasks. `TODO.md` stays the short list; this file is the working plan: per task the goal, the steps,
where in the code, how to check it, what it depends on, and a size (S = under an hour, M = a session,
L = several sessions). Owner: H = this harness, G = the freellmapi gateway, U = the user, Q = the qjs-modules session.

How to check any change: `for t in tests/test-*.js; do qjsm $t >/dev/null 2>&1 || echo FAIL $t; done`,
`node --expose-internals check-names.cjs repl.js $(find lib -name '*.js')`, and for health work
`qjsm usage-baseline.js --days 1` against the baseline in `doc/16_HEALTH-EXPERIMENTS.md`.
Rules that apply to every task: record a design decision in a doc before building it; every fix has a test and
removes its `BUGS` entry; update `TODO.md` and the affected docs in the same change; stage files by name;
no commit trailers; every change gets an entry in `examples/phalanx/ChangeLog` (GNU style, see the repo `CLAUDE.md`).

Contents

- A. Decisions and housekeeping (U)
- B. Health plan, the rest
- C. Live verification (nothing below ran against a real gateway, terminal or Tor)
- D. Gateway and failover
- E. Proxy and exit address
- F. Exploration and rating
- G. Events, statistics, persistence
- H. Terminal UI
- I. Files, context, compaction
- J. Agents, peers, sessions, providers
- K. Bridge (chat-bridge) parity
- L. Coding quality of the models
- M. Documentation and demo
- N. Open bugs
- Suggested order

---

## A. Decisions and housekeeping (waiting on the user)

| # | Task | Owner | Size |
|---|---|---|---|
| A2 | **Who takes the gateway proposals** (D4 to D8 below, `doc/10_GATEWAY-PROPOSALS.md`)? Options: the user changes freellmapi, a patch is prepared here against `~/Sources/freellmapi`, or the harness keeps working around them. | U | S |
| A3 | **Delete the strace logs** (`strace.log`, `strace.log.copy.txt`, `strace.log.txt`, 110 MB, untracked or ignored). `harness.mp4` (14 MB) is also in the directory: keep or move out. | U | S |
| A4 | **Restart the running sessions** (`auto`, `worker-freellm`, `qjs-modules`) so they use the code of Phases 1 to 3: attempt rows, probe budget, rating reliability, exploration order, Tor host. Without it the 4.2 "after" numbers stay the old code. `phalanx-ctl -s NAME restart` after `smoke.sh` passes. | U / H | S |
| A5 | **Hop line in a terminal.** Look at a real automatic skip once (the line, the colours, a piped run) and say whether the wording is right (`lib/failover/hop-line.js`). | U | S |

## B. Health plan, the rest (`doc/16_HEALTH-EXPERIMENTS.md`)

Phases 1 to 3 and 4.1/4.3 are built. Left:

**B1. Phase 4.2 "after" table (S, needs A4 and a day of traffic).**
Steps: restart sessions (A4); a day later run `qjsm usage-baseline.js --days 1` (and `--days 2` to split); fill the
"after" column of the table in the doc: failed turns (was 131 of 4255 = 3.2 %), failed hops by class (140; 12
harness exceptions should be 0), time to next success (median 17 s, p90 396 s, longest run 9), kilo share
(67 %), gateway retries 1+ (61), plus the rating ties (`ratings.json`: no three-way tie at the `adj` cap) and the
transient verdict share in `exploration.json` (was 160 of 178 = 90 %) and the share of verified models used within
the day (was 24 of 98). Success: the harness-exception row is 0 and no worse numbers elsewhere; if something is
worse, open a BUGS entry with the evidence.

**B2. 3.5 Faster switch on "All models exhausted" for a pinned model (M).**
Problem: the cheap 0.3 s failures repeat up to 9 times in a run (longest seen 9 requests, median 13 s to the next
success). Today `autoSkipHook` / `/model skip` already drops every model of a provider the error names
(`exhaustedPlatforms(error)`), so find first which runs still happen: read the `attempt` rows of the new code.
Steps: (1) from `usage.jsonl` list runs with `attempt` >= 2 and their errors; (2) decide per class (exhausted vs
upstream vs timeout) whether the next model can be chosen without a request (availability says it is limited) or
whether the pinned model should be dropped for the whole run after the first "All models exhausted";
(3) write the rule into `17_ARCHITECTURE.md` section 10 first, then change `chatRound` (`repl.js`), keep
`AUTO_SKIPS`; (4) a test on `lib/gateway/skips.js` or a new pure helper (the choice must live in a `lib/` function: `repl.js`
cannot be imported by a test). Success: failure run length and time to the next success in the baseline fall.

**B3. 3.4 Failover headroom (done 2026-12-04 for platforms with a month budget; the kilo case is open).** Built: `lib/gateway/headroom.js`, a term in `score()`, ARCHITECTURE "Headroom". Kilo has no budget or limit in the gateway's tables, so the share of kilo after failures needs a load-share term (open, decide after B1). Original task text:
Prefer a provider with quota left over the biggest one in `pickNext` (standby, takeover, `/model next`, the
auto-skip choice). Steps: define headroom per platform (share of the month's token budget left, requests left in
the day window, whether its keys are cooling) from `availability` and `gateway.state.budget`; add it as a term to
`score()` (state now) or as a tie-break in `pickNext`; test with an availability fixture where kilo has 5 % left and
another provider 80 %; document the term in section 12. Success: the share of kilo after failures (17 of 38 on
2026-11-25) falls and no new failure runs appear.

**B4. 3.11 req/day meter feeds failover and the exit decision (S to M).**
`/gateway quota` shows requests-per-day used/limit (openrouter nemotron-3.5-lightning:free 34/50). Use "n requests
left" (and `rpd` windows) as a pre-emptive signal: lower the rating when under 10 % left, let `autoProxy` /
`autoExit` count a provider as "about to be exhausted". Steps: expose the meter from `Gateway.state.rate` in
`ratingInputs(id)` (`quotaLeft` exists for the month; add the day window); test `score()` and the exhausted
rule. Depends on B3 (shares the headroom definition).

**B5. 3.10 Quota bar question (S, needs G).**
"584M/2.3G budgeted tokens" vs 876M in `/gateway usage`: find out which tokens `budget.totalUsed` counts (only
budgeted platforms? only some models?). Steps: read `~/Sources/freellmapi/server/src/routes` for the budget
endpoint; if kilo has no budget, say so in the bar ("budgeted platforms only") or count all; change `lib/gateway/freellm.js`
`quotaText` accordingly, with a test; remove the question from `10_GATEWAY-PROPOSALS.md`.

**B6. 4.1 leftover: the base `nemotron-3.5-lightning` (S).** Repeat the 400/1500 rerun for the base model when its
routes are usable (the three variants are done). Script: see the session history (a `buildProbe(12000)` loop with
`FREELLMAPI_URL`/`FREELLMAPI_KEY`); the key is in `~/Documents/accounts.txt` line 36 (never print it). Record the result in the
4.1 table.

## C. Live verification (verification debts)

One real session each; the unit tests only cover the helpers. Do these in a live session driven through
`phalanx-ctl -s NAME` (see the safety rule in `doc/16_HEALTH-EXPERIMENTS.md`). Each item ends with a line in
`TODO.md` removed and, if it fails, a BUGS entry.

| # | What to run and what to look at | Size |
|---|---|---|
| C1 | **Failover chain** (2026-11-24 work): provoke a 429 on a pinned model; check Retry-After skips, the task-type header, the trail soft-skip, `/last` trail, turn repair, the routing-health segment, early skip release, the hop line, the give-up panel after 3 backoffs. | M |
| C2 | **Gateway views**: startup likely-routes list, `/model health` columns, `/gateway usage` key spread, the persisted quota stand-in (restart and look at the first second), the dashboard success path (a valid session, not only a refused token). | M |
| C3 | **Key restriction** `/model key:ID,ID`: the status mark, `/route` refusal, a warning for keys sharing a platform. | S |
| C4 | **Proxy and Tor**: `autoExit` when all keyless providers are exhausted (10 minute gap, the pane, `exploreKeylessAgain`), `/proxy keyless fix` end to end, the proxy policy (keyless and multi-key via proxy, single key direct, enable on exhaustion), the PATCH/DELETE key calls against the live gateway, the `SOCKS`/`DIRECT` chips against real sockets. Tune the 10 minute gap and the "all exhausted" rule from what is seen. | M |
| C5 | **Exploration**: a tier 0/1 sweep (`/model explore nemotron*`), the diagnosis steps, the "provider busy" display (`12k?`), takeover end to end (`considerTakeover`: a better model appears while a request runs; the pause, the handoff, the question), the prompt-cache question for the fixed needles. | M |
| C6 | **Terminal pass** (one sitting, a real terminal, plus tmux): net pane (colours, chips, clipping), split-pane keys F2/Shift-F2/Alt-1..5/Alt-0/Alt-\\ and the Ctrl-X chords (Alt-5 `/split context`), the net pane against the web one (same kinds, route chips and colours, host:port on request lines), the status pane's `local work` section during a brief and its colours, the spinner and quips during `/brief`, the pane divider after heavy output, live panels, tool call panels (`⚙ NAME · running`), the `/model` chooser filter and scrolling pickers, `/brief save`, sync frames and the undo at exit, the reply colour `REPLY`, the reasoning panel with a long text (the `fg` fix), verbose Ctrl-O on and off. | M |
| C7 | **Local models**: Ollama and Gemini `onMeta` token counts (`tests/test-client-usage.js` is mock only) and the record of a failed request for them; `OllamaClient` with `tools` and its streaming `tool_calls`; `/brief` built by the local summarizer. | M |
| C8 | **Agents**: `spawn_agent` with `kind`, the read-only switch (no write tool leaks), sub-client destroyed on failure, a worker waiting for approval, `restart_harness` as a model tool call, the self-edit dialog and SELF_NOTES use, `ask_user` by a live model, the repeat guard `MAX_REPEAT_ROUNDS`, the standby switch-over on a real 429/5xx, `phalanx-ctl monitor` (`waiting` event, two clients, a client that stops reading). | L |
| C9 | **Bridge** (`--provider bridge`): names and the context meter in `/model list`, the standby switch-over, strength "unknown", the "/min" in `x-ratelimit-*` of the status line, the report of the prompt that stopped accepting input after "OpenAI connection failed: dropped" (check `/proc/<pid>/fd/0` of the bridge child if it happens again). | M |

## D. Gateway and failover

Harness side (H) unless marked G.

- **D4. (G) Key spread** (3.6): kilo's three keys carry 87/12/1 %. First check the caveat: two of the three tokens
  belong to one user and Kilo reports no usage per key, so the keys may share one limit; test with a valid Kilo
  token via `usageAnalytics.getBreakdown` (dimension user) before asking for balancing.
- **D5. (G) `blocked` false negatives** (3.7): a model listed usable while its provider is `rate_limited`.
- **D6. (G) Daily resets as resets** (3.8): expose the reset kind and exact end instead of `cooldown` (01:00, 06:55 to
  07:04, 13:35); the harness then drops the `?` in the "back" column for exhausted models.
- **D7. (G) Route check for tool support** (3.9): "1 model lacks tool-calling" counted among the candidates of a
  request with tools; filter before counting routes.
- **D8. (G) Invalid upstream key** (4.1): disable or replace the provider key that fails authentication; the gateway
  could disable a key that fails authentication so it stops counting as an attempted route.

## E. Proxy and exit address

- **E3. Keyless platform without a key row (M).** A platform the gateway lists only as a provider cannot get a proxy:
  the dashboard keeps the sentinel row. Needs the gateway to create the row; until then the pane says so.
- **E4. What an address change lifts (S).** The set (windows, cooldown, exhaustion, IP errors; not credit, tier, key
  state) is a guess. Done: the verdict per kind after each address change (`ipLiftTally`). Open: adjust `ipLimitedPlatforms` /
  `clearCooldowns` to what the verdicts show.
- **E5. `/proxy keyless fix` per model (M).** It tests the strongest limited model per provider only and reports a
  provider as working when its other models stay limited. Test a second model of the provider when the first works;
  turn its steps into `proxy` events (they are printed only).

## F. Exploration and rating

- **F1. Non-OpenAI explorers (M).** Only OpenAI-compatible gateways are explored. Ollama and Gemini could be probed
  with the same tier 0 (ping tool) when selected; low value, do after C7.
- **F3. Queue limited models (M).** `/model explore` skips limited models; queue them until their `until` instead and
  report them as "waiting" (3.1 skips providers within one run; this is the same idea across runs).
- **F4. Use the explored identity for routing (M).** Skip models that ignore a system prompt in auto routing and show
  the identity in `/model list`. Check first whether tier 0/1 still collect identity (they do not ask for it any
  more): either re-add a cheap identity field or drop the idea and delete the stale README wording.
- **F6. Live refresh (S).** Done: a timer (every 2 minutes while idle) and the status segment. Open: make the TCP check connect to the
  model's upstream where the gateway exposes it.
- **F8. Rating tuning (M, needs data).** The weights (55 intelligence, +-25 learned, reliability +-10, latency, probe,
  state) are a first guess: after a week of `usage.jsonl`, fit them (does the rating order predict the success
  share and latency?), and add a term for the gateway's own usage evidence (kilo served 76M tokens of one model).
  Also: a provider rates as the mean of its best three models (check it still makes sense); a route that is not a
  catalog id gets a record of its own name (map provider rows to catalog ids).
- **F9. Better strength source (M).** The gateway's intelligence scores are coarse (many at 74 % or 50 %). Add a
  table by model family (benchmarks) as a tie-break inside a score group; replace the hard-coded
  `MODEL_STRENGTH_PATTERNS` name patterns (unknown models get tier 9).
- **F10. Model list state (M).** Save `/model a,b,c` and the last sweep with the session (`state.json`) and show them
  in `/status`; accept a sweep list split over several pasted lines; put the request-rate window left (req/min
  used/limit) into the `/model next` line.
- **F11. Lists and pickers (M).** `compactTable` tables (`/model list`, limits) still have one flexible column; make
  more pagers selectable (`/gateway limited`, `/gateway models`); numeric and regex column filters; mouse selection;
  run `tests/test-pager-select.js` under a pty in `smoke.sh`.
- **F12. `/gateway` details (M).** The day window's exact reset is unknown (shown `<= 24 h`; needs D6); IP limits are
  a text heuristic; `/model list FILTER` does not exist; `/gateway limited` loses detail and providers on a narrow
  terminal; fusion, `x-freellm-cache`/`compress` and profile management of the gateway are not exposed.

## G. Events, statistics, persistence

- **G1. More events (S each).** Learned cooldown changes (`recordCooldownEvent`), a rating that moved by 10 or more,
  key quota (the monthly request cap of a single key), the persisted-quota stand-in being replaced, the keyless fix
  steps, `/gateway providers` status changes (a provider turning down), the standby used as a sub-agent. The key
  status is compared at every availability load too (`lib/gateway/key-events.js`, done), and the `quota`, `failover` and `proxy` events are kept in `events.jsonl` (done, 30 days).
- **G2. Read the quota history (M).** `quota.jsonl` is written but nothing reads it: a trend for `/gateway forecast`
  and for B4. The status bar shows the preloaded quota as fresh until the first refresh answers: mark it stale.
- **G4. Config cleanup (M).** Briefs still live in `~/.config/phalanx/brief-*.json` (`lib/project/project-brief.js
  cachePath`), move to the cache; the restored `/model` pattern does not restore the cycle position; `/rename` after
  start does not move the session files (the key is fixed at startup); old `<model>.json/.log/-diffs` in project
  directories are not migrated; provider debug logs (`lib/logger.js`) still go to the cwd; add unit tests for
  `lib/session/session-cache.js` and the env parser.
- **G6. Local-model panels (M).** `/handoff`, `/compact`, `/handoff-model` summaries and `/each` use local-model calls
  (`lib/failover/handoff.js`) without the verbose panels, and (checked 2026-12-10 for `/brief` only, which now goes through `watchNet` with the `brief` label, so it has its
  net card, the status pane's local work line and the spinner) the other jobs may still bypass `watchNet`: check each
  and label it; `/brief` panels show whole documents (up to the 8k-token window, behind
  `/view N`): add panels and labels, cap the brief panel.

## H. Terminal UI

- **H1. Net pane (M).** Scrolling (a long list is clipped); the elapsed bar counts against a fixed 90 s (use the
  client's first-token and stall timeouts); non-streamed OpenAI replies show no reply tail; a wrapped Ollama `chat()`
  shows it only when the call ends; pair requests to sockets by more than the peer port (two parallel requests to one
  host share the first socket); the exploration's requests show with the label `explore` (filter option); name the
  key (needs the gateway to send more than the ordinal; D-level G ask); a short subject for handoff and `/compact`
  prompts instead of the first line of the user message.
- **H2. Live panels (M).** The transcript and pane repaint changed rows only (done 2026-12-04); the exploration
  panels scroll away as the chat goes on (pin them in the split pane, or a `/events` follow mode); a tool that throws
  leaves its panel on the failure line only when `runToolLoop` catches it (make every path close its panel).
- **H3. Testability of `repl.js` (rest, S).** Done 2026-11-25: `hopStyle` (`lib/failover/hop-line.js`), `makeModelName`,
  `routeFailure`, `soonestReset`, `servedIds`, `exploreOrder` (`lib/tui/transcript-text.js`) and `Tui#inKind` have tests.
  Done 2026-11-26: the `/context` and `/log` helpers and the `/context` argument parsing (`lib/tui/context-view.js`).
  Still only in `repl.js`: the dialog state of `ChatREPL` and the rest of the wiring; move pure parts out as they are touched.
- **H4. Kitty keyboard and focus events (L).** Off today. `ChatREPL#termReadHandler` needs a layer that runs
  `decodeKeys()` and hands `handleKey()` the legacy string of each key (press events only); focus events could pause
  repaints. Needs a kitty terminal.
- **H5. Line editor (L).** The editor is the base REPL of qjs-modules (`lib/repl.js`); `terminal.LineEditor` would
  replace `ChatREPL`'s whole base class (history, `^R`, completion, queue, dialogs). `showColors` is off in chat, so
  the grey suggestion and preview do not show; decide between turning it on and moving to `LineEditor`.
- **H6. Verbose colouring (M).** Per-language highlighting (`markdown.js highlight()` is one generic tokenizer); the
  `/last` panel and the plain `--verbose` lines are not coloured; the unified diff of an edit tool call is not shown
  as a diff in the call panel; panels are kept for the whole session (`HISTORY_MAX`, oldest drop first); Ctrl-O in the
  non-TUI mode shows only new traffic.
- **H7. Small things (S each).** `/context` subcommands for `/log`; a switch for the quips (they now also run during `/brief` and other local-model work, in the TUI and the web); the "thinking:" label;
  a live in-transcript scroll of the latest panel (the pager covers it); an entry in `chat-repl.js` for terminals that
  send other sequences for Alt-PgUp/PgDn; the TUI start pushes the screen into the scrollback (needs a cursor position
  query before the REPL owns stdin); `/js` output and Tab lists come from the base REPL; the status line is clipped,
  not wrapped; Ctrl-C while a stream flows does not cancel it (`abort()` only knows requests waiting for headers);
  the lws connections of control-socket clients and CDP show in `/split status` only while connected.
- **H8. Move widgets to qjs-modules `terminal` (Q, M).** Not asked of that session yet, probably as sibling modules:
  `piped`, `termWidth`, `wrapHanging` (ansi.js), `Pager`, `colorJson`, `MarkdownStream`. The rest of `look.js`
  (`highlight`, `helpPanel`, `note`, `pctCell`) needs a theme design first. The faster `terminal.js` width functions
  live in the qjs-modules repo (tool-registry `PROPOSALS.md`): check the installed `qjsm` has them, then drop the
  `Pager#decorate` workaround note in ARCHITECTURE section 22.

## I. Files, context, compaction

- **I1. File attachment (S each).** The limits are constants in `lib/project/file-refs.js`: add an option and a command, and
  allow a file the user names explicitly up to 100 KB; (a glob inside double-quoted prose no longer attaches, done
  2026-12-04; `/noattach [on|off]` done 2026-12-23; a leading `!` is the shell turn, not a prefix for this); `read_file` resolves relative to the
  harness root: allow an absolute path under an extra root, or let `/cd` follow the job.
- **I3. Compaction accuracy (M).** The trigger is an estimate (chars / 3.5 plus the tool schemas), not the provider's
  token count: use `usage.prompt` of the last answer as ground truth; the summarizer is the local ollama model also
  when the main provider is a gateway (offer a gateway model, with a quota note); a 4B model can drop or garble
  details (strict headings only reduce it); after a handoff `/reset` keeps the base messages but the compacted turns
  are gone from the local history (the session file is saved compacted too); a compaction may summarize a loaded skill
  away (pin skills); a single long turn is cut by the auto compaction (nothing older to summarize: compact the tool
  rounds of the running turn more gently).
- **I4. Takeover (M).** The in-flight request finishes before the pause takes effect (no abort); only the main
  conversation is held (sub-agents run on). Add an abort option for expensive requests, hold sub-agents too.
- **I5. Bridge sites (M).** A handoff-aware prompt budget for duck's 16000 characters; `tools: false` in `/v1/models`
  so the repl switches to `--no-tools` by itself and a failover skips chatgpt, duck and deepai (chat-bridge idea 5).
- **I6. System prompt and context (M, needs live runs).** Re-inject a short tool-use reminder periodically (for
  example on each tool result in `runToolLoop`); `gatherProjectContext()` is shallow and fixed at startup (let the model
  broaden its view cheaply rather than widening the automatic scan); no memory of what was already read (a per-session
  "already shown" set like `SentFiles`); `qjsProjectDirs()`, `referenceFiles()`, `nativeModules()` re-read directories
  on every call (cache per session when it gets slow); `nativeModules()`' guess of which sibling project a `.so` came
  from is not shown to the model (inject it, or expose it as a tool argument); unverified: whether the shorter system
  prompt changes a gateway model, whether the model reads a file before rewriting it, whether it prefers checking over
  guessing in C/QuickJS work (read the binding and `quickjs.h` first).
- **I7. Context breakdown in the Status pane (M, idea 2026-12-10).** A "Context" block in the Status pane (TUI and web), as
  in Claude Code's /context view: `13% used  67.4K / 500K`, a stacked bar, then one row per part with tokens and share:
  system prompt, tool schemas, skills, project brief / base messages, attached files, messages (user, assistant, tool
  results), reasoning, free space, and the compaction buffer (the `compactAt` margin). Counts from the char estimate
  (chars / 3.5), the provider's `usage.prompt` as the total once known (I3). Reuses the `/context` data of
  `lib/tui/context-view.js`; the TUI has its own Alt+5 Context pane, so this block is the compact form of it in Status.
  Rows with children (skills, tools) are collapsed with a count.

## J. Agents, peers, sessions, providers

- **J1. Several conversations in one process (L).** Picked with up/down + Enter. `main()` keeps everything in one
  closure (messages, client, opts, stats, log, store, sentFiles, fileExchange, baseMessageCount, abortRef, the busy
  queue): turn it into an `Agent` class; module-global state becomes per agent (`tool-requests.js` undo journal and
  `writeCount`, `repl.js` failoverHook, approveWrite, ui); the event loop already runs several requests at once; the
  TUI gets an agent list (down on an empty input, or a key), output buffered per agent and replayed on switch, and
  background approvals queued and shown in the status line. Depends on H3.
- **J2. `phalanx-ctl` for agents (M).** `-a NAME` or `@name line` over the socket, events tagged with agent and
  session, and a `ctl multi` mode that holds several sessions open and prints one NDJSON stream (`ready`, `waiting`,
  `output`, per agent) for a controller such as Claude Code. Depends on J1.
- **J3. Non-blocking `spawn_agent`. Built 2026-12-09** (`background: true`, `lib/agent/background-agents.js`, `/agents`). Left: a TUI list
  (up/down + Enter opens one), per-agent phase line instead of the shared one.
- **J4. Claude Code as a provider (L)**, now part of `20_CLAUDE-SESSIONS.md` (2026-12-25). **Spike done 2026-12-09** (claude 2.1.318, haiku, scratch cwd, ~0.008 USD). Findings:
  - One child `claude -p --input-format stream-json --output-format stream-json --verbose` keeps one conversation over several
    JSON user lines on stdin (same `session_id`, turn 2 remembered turn 1); each turn ends with a `{"type":"result"}` line.
  - `--session-id UUID` on the first process and `--resume UUID` on a new one with stream-json works (turn 2 recalled turn 1,
    the cache was read: 1.5k then 9k tokens). So a restart of the child costs no history.
  - `--tools ""` removes the built-in tools; `--strict-mcp-config --mcp-config '{"mcpServers":{}}'` removes the MCP ones (an
    empty `{}` is refused). Without them `init` lists every MCP tool of the account: a pure-model child must pass both.
  - Events seen: `system` (`hook_started`, `hook_response`, `init` with model and tools), `assistant` (content blocks),
    `rate_limit_event`, `result` (`result`, `usage`, `total_cost_usd`). `--include-partial-messages` adds stream deltas (not tried).
  - Not tried: attaching to a session running in another process (the Agent SDK question), `--system-prompt` for phalanx's own
    prompt, phalanx's tool calls as text (`lib/clients/text-tool-calls.js` already parses written calls).
  Next, if wanted: a `ClaudeCodeClient` (pure-model: tools off, phalanx's tools described in the prompt, one long-lived child per
  session, `--session-id` stored in `session.json`). Decision open: pure model, or front-end over Claude's own loop.
- **J5. Peers and delegation, rest.** N restarts leave N waiting `qjsm` processes (no `execve` in
  QuickJS: documented in `doc/17_ARCHITECTURE.md`); a session started before the AF_UNIX fix holds the abstract socket name.
  Built: cancel of a peer task, the notes check (`delegate-check.js`).
- **J6. Skills, rest.** Plugin skills (`~/.claude/plugins`) and `allowed-tools` / `argument-hint` are ignored. Built: `load_skill`.
- **J7. Delegation hygiene. Built 2026-12-09** (`delegate-locks.js`, the brief rule in `DELEGATE_NOTES`).

## K. Bridge (chat-bridge) parity

Plan and rationale: `../quickjs/qjs-lws/examples/chat-bridge/doc/HARNESS.md` and `../quickjs/qjs-lws/examples/chat-bridge/TODO.md` ("Failover plan").

- **K1. Backend interface (L).** `--provider bridge` has none of the gateway functions (limits, `/route`, `/standby`,
  usage meters). Introduce `lib/gateway.js` with a freellmapi and a bridge backend, let chat-bridge serve the metadata
  the backends need; steps 5 and 6 of the bridge docs.
- **K2. Process handling (S).** The browser is not started for you (the bridge prints the command); a repl killed hard
  (not via `/exit` or Ctrl-C) can leave the bridge child running; no `--new-tabs` option.
- **K3. Bridge ratings (S).** Sites show strength "unknown" (no scores): give the bridge a strength table; the standby
  switch-over for a bridge is untested (C9).

## L. Coding quality of the models (assessments of 2026-08 to 2026-10, none verified live)

The local Ollama models are only the summarizers of compaction and handoff, and only the small ones (`gemma4:e4b`, `qwen3.5:9b`, `qwen3:4b-instruct`; decided 2026-12-04); the coding model is always a gateway model. The old L5 (a local `qwen2.5-coder` as target) is dropped.

- **L1. `for_each` choice (done 2026-12-04, live run open).** The first edit of a repeated job without `for_each` is refused once (`lib/agent/edit-check.js`, ARCHITECTURE "Edit checks"). Open: a live run on the slugify and `lib/path.h` tasks; option 2 (harness-side item extraction) only if the nudge is not enough.
- **L2. Verify after edit (done 2026-12-04, live run open).** Pre-write checks instead of an auto-`/undo`: comment-only text, `MAX_INSERT_LINES`, the item name in the anchor (ARCHITECTURE "Edit checks"). Open: tune `MAX_INSERT_LINES` from real item logs; a post-write diff check if a pre-write rule turns out too weak.
- **L3. Thinking and retries (S).** `think: true` for the planning round only and `think: false` for sub-items;
  Gemini `thinkingConfig.thinkingLevel` as a client option (`"low"` works on `gemini-3.8-flash`, `"minimal"` does
  not); a busy Gemini 503 outlasts all 5 retries (retry longer, or skip a busy item); pack several `for_each` items
  per request to save quota.
- **L4. Refactors (M).** A rename across files is untested: needs `grep` then `for_each(files)` and a build/test step
  via `run_command`.
- **L6. Piped input at a prompt (S).** `ask_user` and `[y/N]` at EOF of piped stdin end the session without an answer;
  a PoC run piped as `<prompt>\n/exit\n` hit a 90 s timeout after a `run_command` reached `confirm()`. Re-test piped
  input against `confirm()`/`ask()` before trusting non-interactive tests.
- **L7. Other providers on the task (S).** The comment task was not tried on the other providers; the free
  tiers of Groq, OpenRouter, Mistral, Cerebras and GitHub Models were known only from third-party pages (a
  20-50 requests/day tier cannot run the 25-item `for_each` benchmark) and must be checked at the provider.

## M. Documentation and demo

- **M1. Binding demo re-run (S, needs a model).** The curated context (`reference/quickjs-binding-api.md`,
  `fib.c`, `point.c`) was never tried live: run the zlib prompt against a reachable Ollama or Gemini, record the
  outcome in the README demo section (whether the old never-replies case is fixed; its BUGS entry is gone).
- **M3. Keep docs true (continuous).** `README.md` and `/help` must agree; every new slash command touches the six
  places in ARCHITECTURE section 16; update `TODO.md` in the same change; this file when a task closes.

## N. Open bugs (`BUGS`)

- **N1. `loadavailability-stalls-the-loop` (`lib/gateway/availability.js:availabilityFrom`, `lib/clients/openai-client.js:fetchJSON`):**
  one load blocks the loop for 0.5 to 1.1 s against a fake gateway of the live size (compute 220 to 270 ms, JSON.parse
  of the penalty inspector 140 ms, the rest decoding of 7 responses). Another session works on it (`lib/lag.js` shows
  which section ran how long: restart a session, use `/model skip` and the `/gateway` views, read `/events lag` or
  `~/.cache/phalanx/lag.jsonl`). Done: concurrent loads share one load, a table that answers 429 keeps its
  previous answer and is reported (`av.missing`, `reportMissing`, `tests/test-availability-missing.js`). A load still
  costs 7 requests: the slow tables are already cached for a minute and the rest carry cooldowns, so no further TTL (D3 done, ARCHITECTURE "The timed refresh").

## Suggested order

The ordered list of every pending task, with the reasons for the order, is `TODO.md` (sections 1 to 15). In short:
decisions and housekeeping (A), bugs and enablers (N1, H3), small failover fixes (D), live verification
(C, terminal first), the measured failover work (B, after the restart A4 and a day of data), the gateway wishes (D4 to
D8, after A2), proxy (E, after C4), exploration and rating (F), events and persistence (G), UI (H), files and context (I),
agents and providers (J), bridge (K), coding quality (L, M1).
