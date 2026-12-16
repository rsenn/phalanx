# Plan: every slash command into `lib/commands/` (2026-12-16)

Status: planned, nothing built. Mechanics (the two moves, `--split-branch`, `--lift-ctx`, stage checks) are in `TODO.md`
"Plan: slash commands and the rest of `main` out of repl.js" and `improve-49-extract-commands-from-main.tmp`; this file
holds what they lack: the inventory as of today and where each command goes.

## Inventory (repl.js 9,016 lines, `runLineNow` 6483-8326)

57 command branches, 1,582 lines (the 2026-12-16 morning plan counted 65 / 1,662; re-run `--list-branches` at Stage 1).
Not branches, stay until Stage 6: the preamble (`resetJournal`, 6483-6490) and the turn (about 8230-8326).

| File | Commands (lines in repl.js) | Lines |
|---|---|---|
| `lib/commands/session.js` | `/exit /quit /undo /diff /reset /clear /rename /sessions /restart /last /export /files /compact /handoff /handoff-model` | 148 |
| `lib/commands/view.js` | `/help /redraw /mouse /split /view /theme /verbose /stream /status /mode /queue /events /tools /system /context* /log*` | 237 |
| `lib/commands/gateway.js` | `/proxy /gateway /quota /usage /usage history /budget /triage /route /fallback /standby /provider` | 337 |
| `lib/commands/model/` | `/model` 453 lines, split by subcommand (one file per area: `pick.js`, `skip.js`, `health.js`, `next.js`, ...) | 453 |
| `lib/commands/project.js` | `/cd /env /config /skill /brief /bounded /delegate /agents /each /js /run` | 407 |

`gateway.js` is the biggest after `/model`; split it into `gateway.js` (`/gateway /quota /usage /budget /provider`),
`routing.js` (`/route /fallback /standby`) and `proxy.js` (`/proxy /triage`) if it passes 400 lines in the move.
`lib/commands/ctx.js` holds `makeCtx`; `lib/commands/index.js` the registry (Stage 6).

## Order (cheapest and safest first; each stage ends green and with a report)

0. Prerequisite: the 15 free steps (`migration-free.sh`; its spec `migration-free-spec.json` was deleted on 2026-12-16
   by an agent's `git reset --hard`, regenerate it) and a clean tree, so a bad step is one `git checkout`.
1. `--split-branch` (pure transform + test + flag): branch -> `async function cmdX(prompt)` in `main`.
2. `--lift-ctx` in `tools/move-function.js`.
3. Pilot, the commands with no closures (`/undo /help /redraw /mouse /verbose /uptime /about /env /mode ...`, about
   60 lines). Stop and report what it taught.
4. The 1-3 closure commands in four batches: session, view, gateway, project (about 870 lines).
5. `/model` by subcommand (453 lines, 16 closures), then the other large ones in order of risk:
   `/brief` 123, `/delegate` 87, `/proxy` 74, `/route` 59, `/skill` 55, `/triage` 52.
6. Registry `lib/commands/index.js` (same order as today's chain; a test pins the order), then the turn body to
   `lib/agent/turn.js`, then the closures of `main` that remain.

Expected `repl.js`: about -45 after the pilot, -700 after Stage 4, -2,100 after Stage 5 (about 6,900), 1,000-1,500 after 6.

## Rules for every step

- Layer: `lib/commands/*` import `lib/**` and take everything of `main` from `ctx`; never `repl.js`.
- An earlier branch shadows a later one: keep today's order until the registry pins it.
- Done per step: smoke (`sh smoke.sh repl.js`), the tests that name the command, ChangeLog, install and
  `sv restart phalanxd`, a real session for the commands the step touched. One commit per stage; `git status` clean
  before the next (see BUGS: agents run `git reset --hard`; now refused by `lib/agent/git-guard.js`).
- `HELP_TEXT`, `HELP_SECTIONS`, `lib/tui/keys-help.js` and the README name commands by text: a move changes none.
- Web console: `tests/test-web-commands.js` and `tests/test-command-unify.js` must stay green after every batch; web
  commands go through `runLine`, so they follow the move.

## Decisions for the user (defaults in brackets)

1. `ctx` plain object, or frozen with accessors for reassigned state [plain, accessors only where `main` reassigns].
2. File grouping above [as in the table].
3. Registry loads every module at start, or on first use [eager; `smoke.sh` module count 150 today, check startup time].
4. Who runs it: one session per stage on a local model (agnes/nemotron) with the task file, or this session [local
   models for Stage 3 and 4 batches (mechanical), this session for `--lift-ctx` and `/model`].
