# Migration roadmap (repl.js -> lib/)

Where the migration tooling stands and what is still wanted. Tools and how to run them: `doc/MIGRATION-PLANNER.md`.
Rules for the end state: `CLAUDE.md` ("repl.js size & structure"). Open tasks: `TODO.md` (the "migration tooling" entry).
This file replaces the task files `improve-41-local-models-for-move.tmp` and `improve-45-incremental-migration.tmp`
(2026-12-16); nothing from them is only in git history.

Goal: `repl.js` becomes a thin entry/harness (about 1000 lines, at most 50 KB; 2026-12-16: 9012 lines, 451 KB) with the
behaviour unchanged, by an incremental, reviewable, reversible workflow. All tools run with **bun** (meriyah, JIT), tests
with **qjsm**.

## State on 2026-12-16

| Part | State |
|---|---|
| Mover (`tools/move-function.js`): lifts, setters, refusals, undo scripts | done, `tests/test-move-function.js` |
| Planner core, `--plan-spec`, script emitter, TUI panes | done, `test-migration-plan`, `test-planner-e2e`, `test-extract-tui` |
| Local model analysis (Ollama) + AST cross-check, `--apply-jsdoc` | done (improve-41, below) |
| Semantic destination scoring (CodeRankEmbed) | works, but too slow to be on by default (see "Findings") |
| Combined decision record, pin challenges, LLM arbitration, chat-bridge, cache matrix | open (below) |
| Moved so far | `modelGlobRe`, `isModelGlob` (committed, `4eed534`, `5b4d478`); 15 steps vetted and trialled, not applied (below) |

## Findings of the baseline run (2026-12-16)

- The 5 test files above pass; `--plan=25` writes a 114-step script in 2 s; the mover's `--dry` prints a sane plan.
- `extract-js.js repl.js` WITH semantic scoring did not finish in 280 s: it starts one `qjsm` query per function. Use
  `--no-semantic` for quick runs (1 s); semantic only for functions whose destination is unclear.
- A whole-file plan is a bad first try: step 114 is `runToolLoop` (448 lines) with many dependencies that stay.
- The generated script has no dry-run mode (`Usage: $0 [rollback]`), and "rerun says nothing to do" cannot be checked
  without applying. Only the mover has `--dry`. The script checks for a clean tree with `git status --porcelain`, which
  counts untracked files: effectively never clean here.
- The mover does not write the ChangeLog entry or a test; CLAUDE.md requires both for every change.
- A pinned destination is not always the best one: `compactTable` and `formatElapsed` are pinned to new one-function
  files, but `lib/session/usage-stats.js` already holds `formatTable`, `fitTable` and `fmtMs`.

## The free migrations (vetted 2026-12-16)

"Free" = no closure, no top-level dependency, no dependency on another repl.js function. 26 were listed; 15 steps
(21 functions) pass the wiring check: no new import edge into the destination that it does not already have, no
layer problem, no same-name private copy, cohesive with the destination. Spec: `migration-free-spec.json`, script:
`migration-free.sh` (both repo root, untracked; regenerate with
`bun tools/extract-js.js repl.js --no-ollama --no-semantic --plan-spec=migration-free-spec.json --plan-out=migration-free.sh --smoke-test='bash smoke.sh'`).

| Function(s) | Destination | Note |
|---|---|---|
| tightestLimitModel | lib/gateway/headroom.js | |
| providerText | lib/gateway/model-status.js | |
| rollbackTurn | lib/failover/turn-repair.js | |
| retryMs | lib/failover/retry-gate.js | |
| isExhaustedError, isUpstreamFailure | lib/failover/cause-of-status.js | repl.js gains one import line |
| waitUntil, backoff | lib/failover/wait.js (new) | pinned; two cohesive sleepers |
| omitToolsFor | lib/agent/edit-check.js | |
| parentPid | lib/agent/peer.js | |
| fgHex, callText | lib/tui/rawcolor.js | |
| oneLine | lib/tui/abbreviate.js | repl.js gains one import line |
| formatElapsed, compactTable | lib/session/usage-stats.js | OVERRIDES the pins (`tui/quips`, `tui/compact-table`): next to `fmtMs` / `formatTable`; update `tools/dest-map.json` when applied |
| pickClipboardTool | lib/attach/clipboard.js | |
| normalizePath, resolveDir | lib/paths.js | siblings of expandHome / unquote |
| gitIgnoredTopLevel | lib/project/project-brief.js | |
| isQuickJsProject | lib/project/reference-files.js | |

Trial in a throwaway worktree of HEAD (a sibling of the repo, because `tools/lib/parse.js` imports meriyah from
`../../../plot-cv`): 15/15 steps, smoke test green after each, 6 min 16 s; `repl.js` 9012 -> 8786 lines, 443233 bytes;
`check-names` still 16 undefined names (same as HEAD); the same 5 tests fail as at HEAD (see below).

Parked, with the reason (each needs a decision, not a mover run):

| Function | Why not |
|---|---|
| totalChars | `lib/agent/context-trim.js` has a private `totalChars` that ignores non-string content; repl.js's counts `JSON.stringify` of it: different behaviour, merging changes counts |
| thinkNote | pinned to `lib/look.js` (presentation catch-all) but it asks the client; wants a home in `lib/clients/` or `lib/agent/model-profiles.js` |
| sessionsCommand | 5 new import edges into `session-browser.js` (control-socket, session-cache x3, ...) |
| sessionName | would make the pure `session-name.js` depend on `agent/control-socket.js` (sockets); inject the live names instead |
| taskDir, subAgentDir | spawn_agent specific; `paths.js` is generic and would gain a `match.js` edge; wants one new `lib/agent/subagent-dir.js` for both |

Pre-existing failing tests (same at HEAD, unrelated): `test-model-profiles`, `test-read-large`, `test-soft-read`,
`test-subagent-dir`, `test-web-commands`.

## Local model analysis (improve-41, DONE 2026-12-16)

Files: `tools/lib/ollama-facts.js` (pure, qjsm-testable: `pickModel`, `analysisPrompt`, `parseAnalysis`, `crossCheck`,
`renderJsdoc`), `tools/lib/ollama.js` (bun: `ollamaUrl`, `installedModels`, `askJson`, cache), wiring in
`tools/extract-js.js` (`analyzeShown`, `printOllama`, `applyJsdocBlocks`), `tests/test-ollama-facts.js`.

- Optional, automatic when Ollama answers, never fatal. Runs only with `--explain`, `--json`, `--apply-jsdoc` or
  `--ollama`. `--no-ollama` turns it off (and `--apply-jsdoc` then errors). `--ollama-model=`, `--ollama-url=` (else
  `$OLLAMA_HOST`), `--no-ollama-cache`.
- Talks to Ollama with `fetch` (`POST /api/chat`, `stream: false`, `format: "json"`), NOT with `lib/clients/ollama-client.js`
  (QuickJS-only, lws; it does not load under bun). Model preference: `qwen2.5-coder:latest`, `qwen3.5:9b`,
  `codegeex4:latest`, any `*coder*`, the first installed.
- The model is only a candidate. AST facts win on writes, bindings and closure names (`crossCheck`: a missed external
  write makes `pure` false, a closure the AST does not see is dropped, each disagreement is reported); the model keeps
  the narrative (summary, purity reasons, wording of the JSDoc).
- Cache: `tools/.ollama-cache.json` (gitignored), key = sha256 of model + the whole prompt, so a changed function or
  model misses by itself.
- `--apply-jsdoc` writes the generated block above each shown declaration (bottom first so offsets hold; an immediate
  `/** */` above is replaced); dry run unless `--yes`; `FILE.bak` is the backup. The JSDoc text starts lowercase, wraps at
  75 columns and is skipped when the model gave no summary (project comment rules).
- Still wanted: a `PROMPT_VERSION` in the cache key (a rewritten prompt must invalidate), `cache: hit|miss` in
  `--explain`; the summaries are wordy ("the function `x` takes ...") and the prompt could ask for one short line.

## Wanted: the combined migration system (improve-45)

The handoff that started this, kept in full so nothing is lost. Deliverable: a coherent, incrementally usable system
across `tools/extract-js.js`, `tools/move-function.js` and `tools/lib/*`.

### Tools in play

| File | Role |
|---|---|
| `tools/extract-js.js` | analysis, candidate discovery, destination scoring, TUI, plan/script emitter |
| `tools/move-function.js` | the mover: cuts a function/class/declaration, lifts closure/state, rewrites imports and call sites, writes undo |
| `tools/lib/ast.js` | AST helpers (walk, spans, locals, identifier usage) |
| `tools/lib/graph.js` | dependency graph: `findCycle`, `topoOrder` |
| `tools/lib/lib-index.js` | lib/ file index: path, banner, exports, imports, tokens |
| `tools/lib/migration-plan.js` | pure planner: model + spec -> `{ steps, errors, warnings, decls }` |
| `tools/lib/parse.js` | meriyah wrapper; refuses to load under qjsm (use bun) |
| `tools/lib/script.js` | shell script prologue/step emitter: state, backups, smoke, rollback |
| `tools/lib/source.js` | leading comments, exported declarations, relative import helpers |
| `tools/lib/words.js` | tokenization / kebab naming helpers |
| `tools/dest-map.json` | reviewed name -> lib path pins (with reasons) |
| `lib/.coderank-index.json` | CodeRankEmbed index (file + per-export vectors) for semantic destination search |

Helpers that may be used, never required: `~/Sources/qjs-ort/examples/coderank-query.js` (semantic queries against the
index); chat-bridge (`../qjs-lws/examples/chat-bridge/`, `chat-bridge serve`, an OpenAI-compatible endpoint) for
web-chat models, reached with `fetch` (the QuickJS clients do not load under bun).

### Destination decision: combine signals, never let one blindly win

1. Pinned map (`tools/dest-map.json`): reviewed default. It may be challenged but never silently overridden: a
   challenger must clear the vetoes and beat the pin on the combined score by a margin, and the challenge is surfaced
   (`--explain`, `--json`, TUI pane); updating the map is an explicit action.
2. Hard vetoes: same-name export elsewhere, layer-rule violation (`doc/ARCHITECTURE.md`), catch-all file
   (look/util/helpers/misc/common) unless clearly appropriate, the `--existing` restriction.
3. Static structural signals: exact export match, import overlap with the destination (rarity-weighted), cohesion
   profile against existing exports (identifiers, regex words, globals, callees), dir/file/export token overlap,
   banner/path words, caller-majority bias (UI/TUI-specific functions only), layer check.
4. Semantic signals: CodeRankEmbed v2 per-export similarity (richer query card: preamble + body + deps + imports +
   caller context) contributing to a combined score; same-name/near-name veto also applied.
5. Local LLM arbitration (Ollama or chat-bridge, auto-detected): used among the top-N allowed candidates when signals
   disagree or confidence is low; returns preferred destination (or a new-file proposal), confidence, rationale, plus
   purity/closure notes. Never bypasses pins or vetoes.
6. New-file fallback: coarsened name (role/action prefixes and suffixes stripped), same-directory broad merge for shared
   stem tokens, catch-all avoidance.

Always record the decision source (`pinned | pinned-with-challenge | static | cohesion | import-overlap | semantic |
ollama | chat-bridge | new-file | fallback`) plus sub-scores and vetoes, shown in `--explain`, `--json`, plan comments
and the TUI side pane. Add a wiring-cost signal (new import edges into the destination, new import lines in repl.js):
the hand vetting above showed it decides cases the other signals miss.

### What a move needs (computed and shown per item)

- Dependencies in repl.js (`topDeps`, closures): must migrate first or be lifted.
- Closure strategy per variable: `arg` (new parameter + call-site edits), `state` (exported `let`/setter, imported
  back), `helper` (function-scoped helper copied to the destination with its own imports and top-deps).
- Shared top-level declarations used by other repl.js code: the fate is explicit: export and import back (plain
  writes), export plus setter (`setX(v)` for external plain writes), or refused (compound writes `++`/`+=`/destructuring)
  unless `--force`. Duplication that silently diverges is forbidden.
- Imports/exports: the destination gets the needed imports, the moved declaration gets `export`, the source keeps or
  updates its import (or re-exports, if repl.js re-exported it).
- Call sites: rewritten when lifting to an argument or wrapping writes with setters.
- Plan-before-apply with the conservative semantics of `move-modules.js`: resolve all edits against the original tree,
  validate, only then write; refuse on missing source / existing destination / duplicate / half-applied; idempotent
  rerun (nothing to do); byte-preserve everything except the intended edits; write only changed files; backups and an
  undo script per step.
- Path mentions in comments/strings/text rewritten only by conservative rules; ambiguous mentions are reported, never guessed.

### Planning workflow (CLI and TUI, automatic and manual, one flow)

1. Discover: automatic candidates/destinations, narrowed by CLI filters (`--grep`, `--parent`, `--kind`, `--min/--max`,
   `--exclude`, explicit names, `--dest-map`, `name:dest`, `--lift-*`) or by TUI selection.
2. Analyze: dependency graph, lift strategies, shared-state fates, destination signals, LLM analysis with AST
   cross-check; cached, invalidated by source mtime/hash, `.coderank-index.json` mtime/version, model name and prompt
   version; outputs say `cache: hit|miss|stale`.
3. Review: destinations with reasons, challenges and vetoes; what moves along, what is lifted, what is refused,
   dependency order. The CLI prints it in detail; the TUI shows needs/plan side panes and lets the user choose closure
   strategies (arg/state/helper), set custom destinations, override lifting per declaration, reorder within the rules.
4. Order: a function may be included only if its repl.js dependencies are already included earlier or explicitly
   lifted/exported by the chosen strategy. The CLI errors; the TUI refuses or offers add-with-dependencies.
5. Confirm and commit: explicit user confirmation of the reviewed plan (never silent), then normal git behaviour
   (`--commit`, clean-tree check, smoke test, rollback on failure).
6. Write plan/script: `migration-plan.sh` (or `.migration-plan.json` + script) reflecting the reviewed choices:
   per-step destination, decision source, lift/shared-state decisions, dependency notes, smoke test, rollback;
   `move-function.js` executes exactly those reviewed steps.

### Caching and backends

- Semantic query cache: invalidated on source change or index mtime/version change.
- LLM analysis/JSDoc cache: invalidated on source change, model change, prompt-version change. `--refresh-*` bypasses.
- Backend auto-detection: Ollama first if reachable (model auto-picked: `qwen2.5-coder:latest`, `qwen3.5:9b`,
  `codegeex4:latest`, general models; the smallest models only for JSDoc), else chat-bridge if reachable (model such as
  `auto:smart` or a site name), else static-only. Never fail or block without a backend; `--no-ollama`,
  `--no-chat-bridge`, `--analysis-backend=...` control it. The tool never starts the browser for chat-bridge.
- Model replies are advisory for destination arbitration and descriptive for purity/JSDoc; the AST stays the source of
  truth on disagreement (disagreements reported).

### Project rules to enforce

New functionality goes to `lib/`, never `repl.js`; no new helpers/constants/closures in `repl.js`; a touched
non-boot function in `repl.js` is migrated or at least not grown. `repl.js` comments are the present-tense LLM map of
`lib/` (area -> module -> responsibility/key exports) and what remains, no "moved from/to" history. AI discoverability:
clear paths and grouped modules, no catch-all files, no one-function-per-file sprawl. Behaviour preservation: smoke and
existing tests pass after each step; shared state exported/imported back or setter-wrapped per the plan. Tools with
meriyah run with bun only. `tools/dest-map.json` is updated deliberately, with reasons. ChangeLog/TODO/BUGS per the
project conventions; commit and push only when the user asks.

### Acceptance checks (status on 2026-12-16)

| Check | Status |
|---|---|
| From a clean tree `bun tools/extract-js.js repl.js`: free first, destinations with combined-signal reasons, pin challenges flagged | free first: yes; combined reasons and pin challenges: partly (decision source not recorded) |
| `--plan` / `--plan-out` writes a dependency-ordered script that passes a dry run; rerun says nothing to do | script is written and ordered; NO dry run, rerun not testable |
| TUI (`--tui`): discovery, manual selection, side-pane review, closure strategy, custom destination, dependency refusal/auto-add, reorder, write-and-run with confirmation and rollback | built; `test-extract-tui` passes; not checked on `repl.js` itself |
| A free function with an explicit destination actually moves: export, source import, call sites, smoke, undo works | yes (modelGlobRe, isModelGlob; the 15-step trial) |
| A closure lifts to arg (call sites updated) or exports state/setter/helper; compound shared writes refused unless `--force` | covered by `test-move-function`; no real repl.js run yet |
| Semantic and LLM caches hit on a second run; touching the source or rebuilding the index invalidates the right entries; `--refresh-*` bypasses | LLM cache hits; semantic cache and invalidation matrix not verified |
| With Ollama stopped and no chat-bridge, everything runs static-only with no errors and unchanged output | Ollama part yes; chat-bridge not built |
| `repl.js` trends down; its header comment maps current lib/ areas; new logic went to lib/ | 9033 -> 9012 lines so far; header map not yet reviewed |
| The 5 named test files + smoke pass | yes |

### Open work, in order

1. Apply the 15 free steps (`migration-free.sh`) in the real tree: needs the user's tree committed (or run in a
   worktree and merge), `tools/dest-map.json` updated for the two overrides, a ChangeLog entry per step or one for the
   batch, then reinstall and restart. Make the script runnable as a dry run, and let its clean-tree check ignore
   untracked files.
2. Wiring-cost signal in the destination scoring; record the decision source and sub-scores in `--explain`/`--json`/plan
   comments/TUI.
3. Pin challenge rules (margin, vetoes first, surfaced, explicit map update).
4. Cache matrix and `cache: hit|miss|stale` (source hash, index version, model, prompt version).
5. Backend layer: Ollama -> chat-bridge -> static with `fetch`; `--no-chat-bridge`, `--analysis-backend=`.
6. LLM arbitration among the top-N candidates (opt-in first; never over pins or vetoes).
7. Next migration tier after the free ones: functions with one closure lifted to an argument; then state/setter cases;
   a compound-write refusal case on purpose; the parked decisions in "The free migrations".
8. Keep `repl.js`'s header map accurate as modules move.
