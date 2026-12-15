# Migration planner (repl.js -> lib/)

Tools: `tools/extract-js.js` (analysis, TUI, plan), `tools/move-function.js` (the mover), `tools/lib/` (shared code).
Run all of them with `bun`, never `qjsm` (JIT; see `tools/lib/parse.js`).

## Layout of `tools/lib/`

| File | What |
|---|---|
| `ast.js` | walking an AST; names a piece of code binds, reads, writes; `GLOBALS` |
| `words.js` | `tokenize`, `toKebab`, stop words |
| `parse.js` | the meriyah parser; refuses to load under qjsm |
| `lib-index.js` | what the files of a lib tree export and import |
| `script.js` | the shell script of a plan: state file, backups, mover calls, smoke test, rollback |
| `migration-plan.js` | pure planner core: decisions, gating, ordering, mover arguments |

## What the mover can do (every choice the planner offers)

| Choice | Mover |
|---|---|
| function/class to a destination | `NAME:dest.js` |
| closure variable as parameter / module state / copied helper | `--lift-arg`, `--lift-state`, `--lift-helper` |
| top-level variable read-only, as a parameter | `--lift-arg=FN:NAME`; it stays in the source, callers pass it; refused when FN writes it |
| top-level variable to its own destination | state step: `NAME:dest.js` with NAME a `const`/`let`; later steps see an import |
| shared `let` written by other code with `x = e` | exported with `setX()`, writes become `setX(e)` |
| shared `let` written with `++`, `+=`, destructuring | refused (`--force` keeps a diverging copy) |

## Decisions

- One fate per top-level declaration for the whole plan, never per function:
  `arg` (stays in the source, every user takes a parameter) or `move` to a destination.
  A function in the same destination that alone uses a declaration takes it along; otherwise
  an extra state step puts it there before its first user.
- A function may be selected only when every migratable function it calls is in an earlier step
  (or the same step: mutual recursion is one group step). `lib/` never imports the source file, so
  a dependency that is not in the plan is an error, never "stays in repl.js".
- A state step needs what its initializer uses (functions earlier, other declarations decided).
- A declaration lifted to an argument also becomes a parameter of every function that calls a
  function taking it; the call-site edits of the earlier step make this visible to the later step.

## Plan spec (JSON, `--plan-spec=FILE`)

```json
{ "source": "repl.js",
  "steps": [ { "names": ["waitUntil"], "dest": "lib/failover/wait.js" } ],
  "decls": { "cfg": { "mode": "arg" }, "harness": { "mode": "move", "dest": "lib/agent/harness.js" } },
  "closures": { "waitUntil.opts": "state" } }
```

Names, not offsets: `repl.js` changes after every step. `resolve()` returns the ordered steps
(state steps inserted), errors and warnings; `moverArgs()` gives the mover command of a step.

## TUI (extract-js.js --tui)

- "needs" pane: for the function under the cursor, what its migration needs and the decision per item.
- "plan" pane: the ordered steps; keys add (with dependencies), remove (with dependents), move up/down
  within the gating rules, set a declaration's fate, write the spec and the script.
- The plan is kept in `.migration-plan.json` so a quit does not lose it.

## Test

`tests/test-migration-plan.js` (core), `tests/test-move-function.js` (mover), `tests/test-extract-dest.js`.
End to end: a fixture with one dependency lifted to an argument, one state moved elsewhere and one helper;
generate the script from a spec, run it on a copy, compare the program's output.
