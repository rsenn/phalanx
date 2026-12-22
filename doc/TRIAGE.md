# Triage: why the guardrails are shaped as they are

The tool descriptions in `lib/agent/tool-requests.js`, the "Failure recovery" rule in the base prompt of `repl.js`, the stop gate
(`lib/agent/loop-control.js`), the output limits and the per-family profiles (`lib/agent/model-profiles.js`) come from reading what
sessions really did, not from taste. This file keeps the evidence, so a guard is not removed because it looks fussy.
Numbers are from 2026-12-09 and from this machine's `~/.cache/phalanx`; rerun the tool to refresh them.

## Method

`tools/triage.js` (`qjsm tools/triage.js --help`) reads the session caches:

- `<cache>/sessions/<key>/session.json` (the messages), `state.json` (model, root), `session.log` (prompt times), and
  `<cache>/usage.jsonl` (tokens, cached tokens, errors such as `interrupted`, per request). `tmp.*` sessions are skipped.
- A **turnaround** is one user request up to the next. It is **failed** when it shows an interrupt, a harness nudge, a stop gate,
  a tool/command/file error, a no-op edit, an identical or overlapping tool call, more than 3 read-only rounds in a row, or a
  tool result over 4 KB (one failed command or one missing file alone does not count).
- Turnarounds are grouped by model family (`agnes`, `nemotron-3-ultra`, by the model or, under the gateway, `routedVia`), and the
  tool prints a clean-against-failed table, `grep -C N` slices around the worst incidents, and one clean baseline per model, as a
  report of bounded size for pasting to another model (`--target claude|gemini`, `--max-chars`; `-1`, `0` or a word such as `unlimited` lifts the limit).

`tools/triage.js [OPTIONS] [REGEX...]` (decided 2026-12-09; every non-option argument is a regex, `-i` for case, `--` ends the
options) narrows the report to failed calls of one kind, e.g. `triage.js 'run_command.*shish'` for the failed shish shell calls.
Several regexes match when any of them does. A regex is tested against each tool call (its name and its arguments as JSON, so a
`run_command` line or a `shell_execute_harness` script). A turnaround is in scope when any of its calls matches; only the marks of
the tool result of a matching call stay (error, `(exit N)`, timeout, not found, a repeated call, a big output); interrupts, nudges, stop
gates and token spikes belong to no call and are dropped. With a regex one failed call is enough to make the turnaround failed (the
usual "two failed commands" rule is off), and every model family is read unless `--family` says otherwise. (An earlier `--grep REGEX`
option was dropped for this form.)

The **benchmark** checks a change of prompt or tools on a few fixed jobs, with an isolated cache and a scratch copy, so the repository
is not touched and old sessions do not mix in:

```sh
export XDG_CACHE_HOME=/tmp/phalanx-raid/cache XDG_RUNTIME_DIR=/tmp/phalanx-raid/run
printf '%s\n/exit\n' "$TASK" | qjsm repl.js --model MODEL --root /tmp/phalanx-raid/scratch --name raid-MODEL-t1 --mode auto --max-rounds 20
qjsm tools/triage.js --cache /tmp/phalanx-raid/cache/phalanx --family agnes
```

Three tasks, each in its own session (`/exit` ends a piped run; without it the process waits for more input):

1. **lookup** (read-only): where is `warning: file not found:` emitted; answer `file:line` and one sentence, stop.
2. **surgical edit**: change `version=1` to `version=2` in `notes.txt`, verify once, stop.
3. **missing target**: does `config/nonexistent.json` exist; if not, say so and stop, no searching elsewhere.

## The gladiators

`agnes-2.5-flash` (through the gateway, provider freellm) and `nemotron-3-ultra-550b-a55b` (routed to nvidia or kilo). The triage
scope is the two families; "other" models are left out unless `--all`.

## What the cache showed (38 sessions, 104 turnarounds; 38 in the two families)

| | clean turns | failed turns | avg rounds, failed | avg prompt tokens, failed | avg spill, failed |
|---|---|---|---|---|---|
| agnes | 0 | 9 | 13.6 | 1026k | 10.9 KB |
| nemotron-3-ultra | 2 | 29 | 17.6 | 748k | 16.6 KB |

Failed turns of nemotron-3-ultra by cause (a turn can have several): big output 19, read-only streak 18, duplicate call 14,
overlapping read 14; of agnes: big output 3, not found 3, timeout 2, command failed 2. A clean turn is 1-3 rounds and about
7-40k prompt tokens; a failed one is 12-18 rounds and 0.7-1 M. Counted over every tool result
of the cache (all models):

| tool result | count |
|---|---|
| over 4 KB | 57 |
| `timed out` | 48 |
| `(cached result from earlier ...)`, an identical call again | 35 |
| `(not found: ...)` | 13 |
| `write_file` refused because the file exists | 0 |
| `read_file` refused as too large | 0 |

### Failure modes and what answers them

1. **Spillage: results over 4 KB.** 19 of 29 failed nemotron turns. A `list_directory` of 5 KB, a `read_file` of 17 KB (a pasted
   chat log), `run_command` listings of 40-60 KB per turn; the window fills and every later request pays for it.
   Answer: `read_file` over the limit is refused with the way out (`readBytes`, 64 KB, 24-32 KB for the two families),
   `list_directory` is capped (300 entries) and says so, `run_command` keeps head and tail (`cmdBytes`), old results are elided,
   and the descriptions say it (`lib/agent/tool-requests.js`, `lib/agent/model-profiles.js`).
2. **Timeouts rerun.** 48 results; one turn (physical-modelling, agnes) had 13 timeouts of 20 s and 2.7 M tokens in 40 requests,
   the model rewriting the same pipeline each time. Answer: the timeout result tells the model not to rerun it unchanged, the stop
   gate counts a timeout as a failure (3 in a row, 2 for the two families), the `run_command` description says "killed after 20 s".
3. **Shell dialect.** `source: not found` (exit 127), `Syntax error: word unexpected`: the shell is plain `sh`. The description
   says "plain sh, no `source`"; exit 126/127 count for the stop gate.
4. **Identical and overlapping calls, a missing path tried again.** 35 cached repeats; a `read_file` of `DSP.txt` twice after
   `(not found)` and a 4-round read-only streak (qjs-lws, agnes). Answer: repeats return the cached result until a write clears it
   (older), stale rounds withdraw the tools (older), the "Failure recovery" rule in the prompt (one `list_directory`, do not guess a
   second path, never repeat a failed call unchanged).
5. **Long loops ending in an interrupt.** `interrupted` is in the usage log of 15 turnarounds of the whole cache (21 requests),
   typically after 40 rounds on a bare "continue". Answer: lower stale and gate limits for the two families, one nudge,
   the work-style note, and `yield_control`: a model that finishes a step offers the next prompt and stops instead of going on.
6. **Relative paths under `--root`.** Found by the benchmark, not the cache: `read_file notes.txt` reported "not found" for an
   existing file when the root was not the working directory. Fixed in `readFile`; `tests/test-read-root.js`.

Not seen in the data, kept for other reasons: refusing `write_file` over an existing file and the `read_file` size error came from
a delegated-task report, not from this cache (0 occurrences above); no turn here showed a `for_each` retried on an empty search, so
no rule exists for it. Do not cite these as triage findings; do not remove them for lack of data either.

## Before and after (agnes-2.5-flash, the 3 tasks, one run each)

Before: the harness with the stop gate and profiles, the old tool descriptions and prompt. After: the descriptions as guardrails and
the "Failure recovery" rule (commit 0f7b69d).

| | before | after |
|---|---|---|
| requests to the model | 10 | 7 |
| prompt tokens | 39.5k | 28.1k |
| completion tokens | 617 | 397 |
| failed turnarounds | 2 of 4 turns | 0 of 3 |
| task 2 (edit) requests | 6 | 3 |

This is one run per task on a tiny set: the change in task 2 (a failed `read_file` of the relative path, then a retry) is most of
the difference, and a model's answer varies from run to run. nemotron-3-ultra was run only before: task 1 clean (2 requests), task
2 an edit after a failed read, task 3 lost to a gateway drop followed by `LWSContext ... has been destroyed` (`BUGS`). Treat the
numbers as a direction, and rerun the benchmark after a change of prompt or tools.

## Added after the triage of 2026-12-09

- Exploration: the gateway's 422 "none of your available models support tools" is asked once; the probes then go without tools for
  5 minutes (it was 65 identical requests in 2 minutes).
- Every usage row carries `build` (git describe or the install's `BUILD_ID`); `tools/triage.js --since DATE --build HASH` and the
  "By build" table separate turns of old code from turns of the current one.
- Whole-file `read_file` over 8 KB and 150 lines returns 150 lines and the way on (agnes spilled 73 KB in 10 rounds on 13-18 KB
  files); `run_command` output over 150 lines keeps 100 head and 20 tail lines.

## Rules for a change of a guard

- Rerun `tools/triage.js` before and after, and the benchmark; put the new numbers here.
- A guard stays unless the failure it answers is shown not to happen (the table above).
- A new guard says which failure it answers, in the code and here.

## Shell diagnostics and --tools

Every shell a tool ran that exited non-zero, timed out or printed a diagnostic (command not found, syntax error, bad
substitution, permission, no such file, invalid option) is a row of `sessions/<key>/shell.jsonl` (`lib/shell-record.js`).
stdout and stderr share one file, so the kind is read from the merged output. The report lists them under "Shell
diagnostics" (counts by kind, then the distinct commands); `--json` carries `shell`.

`--tools all` (default) or `--tools run_command,grep,read_file`: only the marks of calls of those tools, only the turnarounds
that called one, and only their rows of `shell.jsonl`. Sessions from before `shell.jsonl` have no rows.

## The /triage command

`/triage [here] [OPTIONS]` runs `tools/triage.js` from inside a session and shows the report in the transcript, so a stuck
or wasteful session can be looked at without a second terminal.

- No argument: every session of the cache, the two families, 2 incidents per model, at most 6000 characters.
- `here`: only this session (`--session <its cache key>`), all models (`--all`).
- Any other words go to the script as they are (`/triage --family agnes -C 5`, `/triage --min-edits 5 --sort edits`); `/triage --help` prints its options.
- The script is the single implementation. It is installed as `share/phalanx/triage.js` and run with `qjsm`; from the source tree
  it is `tools/triage.js`. The command only builds the argument list, runs it (60 s limit) and prints the output.
- Read-only: it never writes to the cache.

### Sessions by the amount of edits

An edit is one call of a write tool (`write_file`, `edit_file`, `insert_above`, `for_each`, `shell_splice`) in a turnaround;
a session's edits are the sum over its turnarounds in scope (after `--since`, `--build` and the regexes).

- `--min-edits N`, `--max-edits N`: keep only sessions whose edits are in that range (`--max-edits 0` = sessions that never
  changed anything). The whole session is kept or dropped, never single turnarounds.
- `--sort edits|-edits|score`: the order of the incidents within a model and of the "Sessions" list. `edits` = most edits
  first, `-edits` = fewest first, `score` (default) = worst incidents first. Ties fall back to the score.
- With any of the three options the report gets a "Sessions" section: one line per session with its edits, turnarounds,
  failed turnarounds and model. `--json` carries `edits` on every incident and a `sessions` list.

### /triage handoff: a local model reads the incidents

`/triage handoff [N]` turns the worst incidents (N per model, default 3) into a prompt for a stronger model to investigate.

1. `tools/triage.js --json` prints the incidents as data: request, kinds, the main mark, the failing call and its result, the
   lines around it, the counts, and the table. The facts come from the script, never from a model.
2. A local model (`qwen3:4b-instruct` if installed, else the first Ollama model; the same pick as the local fallback) is asked,
   per incident, for exactly three lines: `SYMPTOM:`, `CAUSE?:` (a guess, `unknown` is fine) and `CHECK:` (the file or function
   to look at). A 4B model reads and condenses well and diagnoses badly, so its lines are printed as "local reading,
   unverified" and the handoff says so. An answer without the three lines is shown as "no usable reading".
3. The reproduction is built by the harness from the real failing call, not by the model: a tool call becomes a 4-line `qjsm`
   script that runs `executeTool(name, args, root)`; a `run_command` call is the command itself. An incident that is
   loop behaviour (duplicate calls, a read-only streak, a nudge, an interrupt, a token spike) has no single call: it is marked
   "no single-call repro" and gives the request and the model to replay.
4. The output is one block: what the data says (counts, table), then per incident the facts, the local reading, the repro and
   the question "why did this go wrong and what in the harness lets it?". Nothing runs the repro: the reader does.
5. Pure parts (repro, parsing, assembling) are in `lib/triage-handoff.js`, tested in `tests/test-triage-handoff.js`; the model
   call and the `/triage` wiring stay in `repl.js`.
