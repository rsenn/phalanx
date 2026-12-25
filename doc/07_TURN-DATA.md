# Turn data: what is recorded, and how to use it to improve model use

Status 2026-12-17: recording since this date (`~/.cache/phalanx/turns.jsonl`, 90 days). Code: `lib/agent/turn-record.js`
(the row), `lib/agent/tool-loop.js` (`runToolLoop` writes it), `lib/session/persist.js` (`appendTurn`, `readTurns`, `logTurn`),
`lib/session/turn-stats.js` and `tools/turn-stats.js` (the per-model table). The short version of the design is in
`17_ARCHITECTURE.md` "Turn outcomes"; this file is the full reference and the plan for using the data. Task: `TODO.md` F8.

## Why

`usage.jsonl` has one row per request: model, tokens, time, error. For the models that carry traffic 99% of requests succeed,
so it cannot say which model is better. What decides whether phalanx helps on a real task is what happened in the turn: did the
model change the files, did a build or test pass afterwards, how many rounds and tokens did it need, did a harness guard have to
step in, did the user interrupt or undo. `turns.jsonl` records exactly that, one row per tool loop.

## When a row is written

`runToolLoop` writes one row when it ends, however it ends (answer, yield, stop gate, round limit, interrupt, exception). A
failure to write never fails the turn. One row per user turn (a prompt, or `/continue`), and one per sub-agent run (`agent` set).

## The row, field by field

All fields are plain JSON. Times are epoch milliseconds, `ms` fields are durations.

### Identity and time

| field | meaning |
|---|---|
| `v` | row format version (1) |
| `origin`, `session` | the gateway or endpoint and the session key, the same as in `usage.jsonl`, so rows join on `session` and the time window |
| `at`, `startAt`, `ms` | end time, start time, wall time of the loop (includes waiting for approvals and the user's `ask_user` answers) |
| `sinceLastMs` | time since the previous turn of this session ended; absent for the first turn and for sub-agent rows. A short gap after a turn often means a correction |
| `agent` | the sub-agent id (`agent-3`) when the row is a sub-agent run; absent for the user's turn |
| `build` | the harness build (`fb88019` or `fb88019-dirty`), to compare before and after a change |

### Model

| field | meaning |
|---|---|
| `requested` | the model name the session asked for (`opts.model`, e.g. `auto`) |
| `models` | the routed model ids in the order they served the requests of the turn (`nvidia/nemotron-3-ultra-550b-a55b`); more than one means a failover or retry changed the model mid-turn. Empty for sub-agent rows (their requests are not in the session's stats) |
| `family` | the model profile family (`agnes`, `nemotron-3-ultra`, `qwen3.8`, `laguna-xs`), absent when no profile matched |
| `mode` | `plan`, `auto`, `manual` or `edits` |
| `direct` | true for a `DIRECT EDIT TASK` prompt |

### Task

| field | meaning |
|---|---|
| `task` | the first 200 characters of the request. The only text kept; use it to group similar tasks (leading words, file names, "add a test", "fix") |
| `taskChars` | the length of the whole request |
| `change` | the request asks for a change (`wantsChange`): an edit verb used as an order, not a question or a report-only task |

### Requests of the turn (from the usage records)

| field | meaning |
|---|---|
| `requests` | model requests sent in the turn, retries and failovers included |
| `retries` | those that were a retry of a round (`attempt` > 0) |
| `failedRequests`, `fallbacks` | requests that returned an error; provider fallbacks the gateway made |
| `tokens` | `{prompt, completion, reasoning, cached}` summed over the requests |
| `peakPrompt` | the largest prompt of the turn in tokens: how big the context got |
| `requestMs`, `ttfbMs` | time spent in requests (sum), first token time of the first request |

### Tools (read from the tool messages of the loop)

| field | meaning |
|---|---|
| `rounds` | rounds that made tool calls |
| `calls`, `failed` | tool calls, and those whose result is a failure (`isFailure`: errors, timeouts, exit 126/127, not the model's own command results like `grep` exit 1) |
| `tools` | `{tool name: count}` |
| `seq` | the tool names of each round, comma-joined, first 60 rounds: the shape of the work (`read_file`, `read_file,grep`, `edit_file`, `run_command`) |
| `spawned` | `spawn_agent` calls |

### Edits and checks

| field | meaning |
|---|---|
| `edits` | files changed in the loop (the harness write counter before and after). With sub-agents running at once it can include their writes |
| `editCalls`, `editFailed` | calls of `edit_file`, `write_file`, `insert_above`, `for_each`, `shell_splice`, and those that returned an error |
| `editRounds` | rounds in which something was written (from the loop) |
| `firstEditRound` | the round of the first successful edit; absent when none |
| `runs`, `runFailed`, `firstRunRound`, `lastExit` | `run_command` calls, those with a non-zero exit, the round of the first one, the exit code of the last one (`null` when it had none) |
| `verified` | the last successful edit is followed by a `run_command` that exited 0 (a build or test after the change) |

### The loop's own decisions

| field | meaning |
|---|---|
| `roundKinds` | per round: `newInfo` (a new result or an edit), `repeat` (already seen or stale), `noTool`, `readLimitRedirect` (`classifyRound`, first 60) |
| `nudges`, `jobNudges` | nudges sent ("make the change with a tool", the read-streak hint) and task-file nudges |
| `gate` | the tool that tripped the stop gate (absent when none) |
| `extended`, `grace`, `maxRounds` | times the round cap grew with progress, extra rounds granted to a call written as text, the cap at the end |
| `limits`, `bounded` | the session's `/limits set` overrides and the `/bounded` flag, when set: so a result can be read against the limits it ran with |

### How it ended

| field | meaning |
|---|---|
| `stop` | `ok` (answered), `yield` (`yield_control`), `gate` (stop gate), `round-limit`, `repeat` (same calls again), `stale` (no new information), `waste` (loop waste), `budget` (token budget), `reserve` (request reserve), `no-change` (nudges used up, the model kept answering in prose), `interrupted` (Esc, Ctrl-C, `/stop`), `error` |
| `error` | the first line of the exception, only with `stop: error` |
| `infra` | only on a failed turn (`error`, `interrupted`) that the gateway caused: `hold` (200 committed after >= 10 s without text, then lost), `quota` (429, keys paused), `upstream` (every route failed, empty completion). Absent for a real model error; `turn-stats` counts these apart (`infra` column) |
| `replyChars`, `codeBlocks` | the length of the final reply, and fenced blocks in it |
| `endedInProse` | the last assistant message had no tool call (a plain answer) |

### User signals

`/undo` that restored files writes `{type: "undo", at, files, session, origin}`. These lines have no `models`; every reader
skips rows with `type`. Interrupts are in the rows (`stop: interrupted`). A correction shows as a short `sinceLastMs` before a
turn whose `task` repeats or negates the last one; the text itself is only the 200-character prefix.

## What is not recorded

The system prompt, the messages, tool arguments and results, file contents, the final reply text, and any secret. The prompt
prefix `task` is the only user text; it stays on this machine. Nothing is sent anywhere.

## Known limits of the data

- `change` is a heuristic on the request text, `verified` only sees `run_command` (a test run through another tool is not
  seen), `edits` is a global counter (concurrent sub-agents inflate it).
- Sub-agent rows have no `models`, tokens or requests (their client has its own stats): use them for tools, edits and `stop`.
- A turn that the user continues with `/continue` is a second row. Join on `session` and `sinceLastMs` to see chains.
- The hard tasks go to the strong models, so a raw failure rate ranks them last. Compare models on similar tasks only.

## How to use it

Read it with `qjsm tools/turn-stats.js [--days N] [--since DATE] [--agents] [--json]`; for other cuts read the file
(`readTurns({ sinceMs, session })` in `lib/session/persist.js`) or `jq -s` over it.

### 1. Which model finishes change tasks (the rating, F8)

Per `models.at(-1)` (the model that finished the turn), over `change: true` rows:

- `done` = `stop` is `ok` or `yield` and `edits > 0`; `verified` share; `noEdit` share (the model answered in prose);
- cost of a finished turn: median `rounds`, `firstEditRound`, `tokens.prompt + tokens.completion`, `ms`;
- trouble: `gate`, `interrupted`, `no-change`, `repeat`, `stale` shares, `editFailed / editCalls`.

Compare inside a task group: group by the first two or three words of `task` (`add a test`, `fix the`, `refactor`), or by
`taskChars` buckets, and compare models only where each has at least 8 to 10 turns. A model with a high `done` share and a
low `firstEditRound` on the same group is better for it regardless of how often it was picked.

Use: add a quality term to `score()` in `lib/gateway/rating.js` (a few points for a `done` share above the median, minus for a
high `noEdit` or `gate` share), fitted on the turns of the last 30 days; keep it small next to the reliability and latency terms,
and let `intelligence` stay the prior for models with fewer than 10 turns. Also feed the same shares to `/model` lists and the
auto-routing choice (`likelyModelsNow`).

### 2. Which model for which kind of task (routing and delegation)

The same table per task group says that a model that is weak at refactors can be good at docs. Use: `delegates.js` ranks sub-agent
models per kind from `delegates.json`; seed or replace it from the turn rows of sub-agent runs (`agent` rows: `stop`, `edits`,
`failed`, `tools`) and from the user rows per `task` group; feed the pick for `spawn_agent` without a model.

### 3. Tune the model profiles (`lib/agent/model-profiles.js`)

`stopGate`, `maxStale`, `maxNudges`, `readBytes`, `cmdBytes` and the work-style note were set by hand from triage. Check them
against the data per `family`:

- many `gate` stops at `stopGate: 2` with a later success on the same task by a retry: raise it; `gate` never followed by a
  difference: keep it;
- `nudges > 0` and still `no-change`: the nudge does not work for that family, change the text or stop earlier;
- `stale`/`repeat` stops on tasks that others finish: the guard is too tight for it;
- `peakPrompt` close to the window with `failed` rising: lower `readBytes`/`cmdBytes` or `contextBudget` for that family.

### 4. Tune the limits (`/limits`, `lib/agent/limits.js`)

- `maxRounds`/`hardMaxRounds`/`extendStep`: the distribution of `rounds` of `done` turns, and how many `round-limit` stops
  were followed by a "continue" turn that finished (`sinceLastMs` short, `change` and the same `task`). If most done turns
  end under 12 rounds and `round-limit` rows are almost always failures, lower the cap and save the tokens.
- `readStreak`, `softReadLines`, `boundedCallLines`: `seq` shows the read-before-edit pattern; compare `firstEditRound` between
  `bounded: true` and `false` rows and by `limits` set on the row.
- `contextBudget`, `keepResults`, `compactAt`: `peakPrompt` against `done`, per model.

Every change of a limit is visible in the next rows (`limits`, `bounded`, `build`), so the effect can be measured after.

### 5. Find the time sinks and the failures worth fixing

- `seq` and `roundKinds` of `repeat`, `stale` and `round-limit` turns show the loops (the same `grep`, re-reading a file);
  they become new loop rules, nudges or tool changes (compare `outline`, `read_file` ranges, `for_each`).
- `failed` per tool name (join `tools` with `failed` over rows with `stop: gate`) shows which tool misleads models (`edit_file`
  with a wrong `old_string` is the usual one): improve its error text, or add a check in `lib/agent/edit-check.js`.
- `retries`, `failedRequests`, `fallbacks`, a `models` list with several entries: where failover costs turns.
- `endedInProse` with `change: true` and `edits: 0`: the model described instead of doing; that is what the nudge is for.

### 6. Judge a harness change (before and after)

`build` and the time give two groups; compare `done`, `verified`, `rounds`, tokens per finished turn for the same task groups and
models before and after a change of a prompt note, a guard or a limit. A change that does not move these numbers is not
worth keeping.

### 7. Signals of the user's satisfaction

An `undo` row right after a turn, `interrupted`, and a turn with a short `sinceLastMs` that repeats the task are all negative;
a `yield`, a `verified` change with no follow-up in the next minutes are positive. Use them as a label when fitting, not as a
target to optimise alone.

## Decision rules for the fit (task F8)

1. Wait for at least 300 change turns and, per model considered, 10 per task group.
2. Fit on the first 70% of the time, check on the last 30%; the quality term must predict `done` on the later part better than
   the current rating does (compare by rank correlation of the model order per task group, not by a request-level AUC).
3. Keep the weight of the term bounded (the rating is 0 to 100, `adj` is capped at 25) and log the weights with the build.
4. Re-run monthly; `turns.jsonl` keeps 90 days.

## Reading it

```sh
qjsm tools/turn-stats.js --days 14                  # per model: turns, done, verified, no edit, gate, rounds, tokens
qjsm tools/turn-stats.js --since 2026-12-20 --json  # the same numbers as JSON
jq -c 'select(.change and .stop=="gate") | {task, models, gate, seq}' ~/.cache/phalanx/turns.jsonl
jq -s 'map(select(.type=="undo")) | length' ~/.cache/phalanx/turns.jsonl
```
