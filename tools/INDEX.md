# tools/

Developer tools, not part of the harness (only `triage.js` is installed, for `/triage`). The header
comment of each file has its usage. The tools that parse JS run with `bun` (fast) or `qjsm`.

## Sessions and models

| Tool | What |
|---|---|
| [triage.js](triage.js) | clean against failed turnarounds per model, with the incidents ([doc](../doc/12_TRIAGE.md)) |
| [apply-reply.js](apply-reply.js) | apply the `WRITE_FILE:`/`PATCH_FILE:` blocks of a chat reply phalanx missed (chat URL or file) |
| [ledger.js](ledger.js) | what became of each task in `turns.jsonl` |
| [spinner-demo.js](spinner-demo.js) | animates every spinner pattern and colour sweep |
| [turn-stats.js](turn-stats.js) | finished turns per model ([doc](../doc/07_TURN-DATA.md)) |
| [rerun-failed-tasks.js](rerun-failed-tasks.js) | which `task-*.txt` are still open, checked against real commits |
| [perf-stalls.js](perf-stalls.js) | `perf` samples of running sessions, keeping the slices with a stall |
| [modality-probe.js](modality-probe.js) | caches which gateway models take images and audio ([doc](../doc/09_MODALITIES.md)) |

## Local models

| Tool | What |
|---|---|
| [scenario-bench.js](scenario-bench.js) | a local model against the cases of a scenario ([doc](../doc/19_LOCAL_SCENARIOS.md)) |
| [model-compare.js](model-compare.js) | recon, explore, compact and handoff, one model after another |
| [delegate-sweep.js](delegate-sweep.js) | probes the local Ollama models, scores them and updates the delegates |
| [multi-modal-sweep.js](multi-modal-sweep.js) | writes `.sweep_summary.md` per subdirectory: README, images, audio |

## Project briefs

| Tool | What |
|---|---|
| [project-brief.js](project-brief.js) | `/brief` as a command, files in and out |
| [brief-bench.js](brief-bench.js) | times the `/brief` modes on project roots |
| [brief-all.sh](brief-all.sh) | a brief of every `~/Desktop/NAME-docs.txt`, in both modes |

## Moving code into lib/

See [04_MIGRATION-TOOLS.md](../doc/04_MIGRATION-TOOLS.md) and [14_MIGRATION-PLANNER.md](../doc/14_MIGRATION-PLANNER.md).

| Tool | What |
|---|---|
| [extract-js.js](extract-js.js) | grades movable functions by cost, plans the migration |
| [move-function.js](move-function.js) | moves functions and their dependencies into `lib/` |
| [split-top.js](split-top.js) | moves top-level declarations into `lib/` state modules |
| [lib-imports.js](lib-imports.js) | after `split-top.js`: imports instead of reads through `runtime` |
| [live-reads.js](live-reads.js) | reads assigned `runtime` properties live, not as a snapshot |
| [hoist-main.js](hoist-main.js) | declares main's exposed locals at the top of main |
| [wrap-arrow.js](wrap-arrow.js) | arrow function in main into a function declaration |
| [wrap-phase.js](wrap-phase.js) | run of statements of main into one async function |
| [command-comments.js](command-comments.js) | command function comments from the `/help` text |
| [rename-raw-palette.js](rename-raw-palette.js) | one-off rename of the raw palette variables |
| [dest-map.json](dest-map.json) | reviewed destination file per function |

## lib/ (shared by the tools)

| File | What |
|---|---|
| [ast.js](lib/ast.js) | walks a meriyah AST: names bound, read and written |
| [branch-split.js](lib/branch-split.js) | a command branch becomes a named function |
| [branches-cli.js](lib/branches-cli.js) | `extract-js.js --list-branches` and `--split-branch` |
| [comments.js](lib/comments.js) | finds and builds the comment above a function |
| [graph.js](lib/graph.js) | cycle search in the dependency graph |
| [lib-index.js](lib/lib-index.js) | what the files of `lib/` export and import |
| [migrate.js](lib/migrate.js) | plans, applies and verifies a migration |
| [migration-plan.js](lib/migration-plan.js) | the migration decisions as pure functions |
| [ollama.js](lib/ollama.js) | Ollama client of the tools, with an answer cache (bun) |
| [ollama-facts.js](lib/ollama-facts.js) | prompt and answer parsing of the function analysis |
| [parse.js](lib/parse.js) | the one place that loads the JS parser |
| [script.js](lib/script.js) | the shell script of a migration: state, backups, rollback |
| [source.js](lib/source.js) | source text helpers of the mover |
| [words.js](lib/words.js) | splits identifiers and file names into words |

## Other

| File | What |
|---|---|
| [scenarios/](scenarios/) | cases of `scenario-bench.js`: commit, edit, log, pick, recon, repair, review, shell |
| [test-import.js](test-import.js) | leftover: two log lines, imports nothing |
