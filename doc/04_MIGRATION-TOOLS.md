# Migrating an entry point: planner, plan script, executor

Moves a big entry point (`repl.js`) into `lib/` with a resumable, verified shell script. Used for the repl.js migration
(commit 3123e5a); `qjs-modules/utilities/lib/migrate.js` holds the code. Tools run on bun (meriyah) or node; no phalanx runtime needed.

## Workflow

```sh
bun tools/extract-js.js --migrate-plan ENTRY.js --out=plan.sh [options]   # plan
sh plan.sh                                                                # run; run again to resume
sh plan.sh rollback                                                       # undo from the per-step backups
```

Planner options:

| option | meaning |
|---|---|
| `--dry-run` | print the script, write nothing (also without `--out`) |
| `--main=NAME` | the function to split (default `main`) |
| `--phase-lines=N` | target size of a phase, default 120 |
| `--phase-names=a,b` | names of the phases (default `bootPhaseN`) |
| `--areas=MAP.json` | `{ "name": "lib/<area>/state.js" }` overrides the name-based guess |
| `--wrap-arrows` | also wrap big arrow-function statements of `main()` first |
| `--smoke=CMD` | smoke test after each step (default `sh smoke.sh`) |
| `--commit` | one git commit per step; `--comments` adds the `comments [--yes]` mode |

## Plan script

- State: `.migration-state/state.env` with BASE_COMMIT, STEP_DONE, MADE_COMMITS, TOTAL_STEPS, PLAN_ID. PLAN_ID is the
  cksum of the script, so an edited plan cannot resume old state.
- Per step: a `# ---- step N/M: ... ----` header (source, dest, why, lift, imports touched, `! dep stays in source`),
  tar backup of `lib/` + entry, one executor call, optional commit, smoke test; on failure the backup is restored,
  a commit is reset (`git reset --soft HEAD~1`) and the script stops.
- Ends with `MIGRATION-RESULT: ok N/N` or `failed ...`.

## Steps and executor

`move-function.js --step=KIND ENTRY` runs one step; plain `move-function.js ENTRY name:dest --move` moves.

| step | does | low-level tool |
|---|---|---|
| `ensure-expose` | temporary `expose({})` scaffolding in `main()` | (in migrate.js) |
| `wrap-arrow` | arrow body -> function declaration | `wrap-arrow.js` |
| `wrap-phase` | a range of `main()` statements -> `bootPhaseN()` | `wrap-phase.js` |
| `move` | function -> `lib/boot/<phase>.js`, closure vars lifted to `runtime` | `move-function.js` |
| `hoist-main` | locals shared by phases declared first in `main()` | `hoist-main.js` |
| `split-top` | top-level state -> `lib/<area>/state.js`, readers rewritten | `split-top.js`, `lib-imports.js`, `live-reads.js` |
| `finalize-entry` | drop `expose`, prune imports, orientation header, keep old file comment | (in migrate.js) |
| `verify` | whole-tree check | `verifyProject` |

Every step prints `added/modified/deleted (n): paths`, checks that written files parse and that every name they read
resolves, and exits 1 otherwise. `verify` also checks that every read `runtime.X` is assigned somewhere and that each
`lib/` file imports alone (needs `qjsm`).

## Rules the result keeps

- Reassigned state is exported/imported directly or assigned to `runtime` by its owner; never a dangling `runtime.X` read.
- A `runtime` property assigned elsewhere is read live (`live-reads.js`), not destructured once.
- Cyclic imports between state modules and `lib/tui/session-ui.js` stay valid in startup order and per file.
- Boot phases live in `lib/boot/<phase>.js`; the entry is a thin call chain with an orientation header.

## Limits

Phases are cut by size only; state areas are guessed from names; `--wrap-arrows` is untested on a real entry point.

## Test

`qjsm tests/test-migrate-plan-script.js` plans, runs, resumes and rolls back `tests/fixtures/migrate-sample`.
