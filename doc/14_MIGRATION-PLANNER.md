# Migration planner (repl.js -> lib/)

Tools: `tools/extract-js.js` (analysis, TUI, plan), `tools/move-function.js` (the mover), `tools/lib/` (shared code).
Run all of them with `bun`, never `qjsm` (JIT; see `tools/lib/parse.js`).

What is built, what is still wanted, the vetted free migrations and the acceptance status: `doc/history/MIGRATION-ROADMAP.md`.

## Layout of `tools/lib/`

| File | What |
|---|---|
| `ast.js` | walking an AST; names a piece of code binds, reads, writes; `GLOBALS` |
| `words.js` | `tokenize`, `toKebab`, stop words |
| `parse.js` | the meriyah parser; refuses to load under qjsm |
| `lib-index.js` | what the files of a lib tree export and import |
| `script.js` | the shell script of a plan: state file, backups, mover calls, smoke test, rollback |
| `migration-plan.js` | pure planner core: decisions, gating, ordering, mover arguments |
| `branch-split.js` | `splitBranch`, `applyEdits`: a command branch (`if(prompt === "/x") {...}`) of a big arrow function becomes `async function cmdX(prompt)` in the enclosing function; see "Command branches" |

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

Side panes `needs` and `plan` (Tab cycles source -> needs -> plan; Esc goes back).

| Where | Keys |
|---|---|
| source list | Space add / remove the function · Alt-a add it with its unmigrated dependencies · Enter its destination · Alt-w write · Alt-g run (press twice) · Alt-r run just this one now |
| needs | up/down rows · a argument · m move to... (destination popover) · r default · for closure variables a / s / h = argument / state / helper |
| plan | up/down steps · [ ] move a step (refused when a dependency forbids it) · x remove (with the steps that need it) · Enter destination · j jump to it · w write · g run |

The plan is kept in `.migration-plan.json` (spec) and written as `.migration-plan.sh` (script; `sh ... rollback` undoes).
A function whose dependency is not migrated first is refused with the name of what is missing.

## Local model analysis (Ollama)

`--explain` and `--json` ask a local Ollama model (default `qwen2.5-coder:latest`, else any coder
model) for purity, writes and closure captures of each shown function and check the answer
against the AST (the AST wins; disagreements are printed). Automatic when Ollama answers, never
fatal. `--ollama` forces it, `--no-ollama` turns it off, `--ollama-model=NAME`, `--ollama-url=URL`
(else `$OLLAMA_HOST`), `--no-ollama-cache` (answers are cached in `tools/.ollama-cache.json`).
`--apply-jsdoc` writes the generated JSDoc above each shown function: a dry run unless `--yes`,
with `FILE.bak` as the backup. Both write only for items with no comment or a one-line comment (`--include-documented`
lifts that). `--apply-comment` is the one in the project comment style (CLAUDE.md): the model gives a one-line summary,
a type and a few words per parameter and for the return value, the code builds the block (lowercase, 75 columns,
aligned columns; an existing one-liner stays the summary). In a plan script made with `--plan-comments`, `sh SCRIPT comments` shows the comments for the functions the plan
moves and `sh SCRIPT comments --yes` writes them (run it before the plan). It works on declarations that are not exported, so run it
on `repl.js` BEFORE the functions move: the mover carries the leading comment along. Code: `tools/lib/ollama-facts.js` and `tools/lib/comments.js` (pure), `tools/lib/ollama.js` (bun).

## Command branches (`--list-branches`, `--split-branch`)

First move of the plan in `doc/history/COMMANDS-PLAN.md`: a slash command is a branch of `runLineNow`, not a function, so the
mover cannot take it. `bun tools/extract-js.js repl.js --list-branches` lists the branches (line, size, locals of
`runLineNow` that become parameters, or why it is refused). `--split-branch=LINE:NAME,...` shows the same for the
named ones; with `--yes` it writes `repl.js` (old text in `repl.js.bak`). A refused branch (else, falls through, writes
a local of `runLineNow`, `break`/`continue`/`arguments`/`this` that leave it) is left alone. After the split the
function is an ordinary nested function and the mover takes it to `lib/commands/`.

## Test

`tests/test-migration-plan.js` (core), `tests/test-move-function.js` (mover), `tests/test-extract-dest.js`,
`tests/test-ollama-facts.js` (model pick, prompt, cross-check, JSDoc text),
`tests/test-branch-split.js` (clean, falling-through, assigning and reading branches; same output after the split),
`tests/test-planner-e2e.js` (a fixture with a dependency lifted to an argument, a state moved elsewhere and a helper:
spec -> script -> run -> same output), `tests/test-extract-tui.js` (the TUI on a pty).
