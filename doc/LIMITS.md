# Limits and detectors: one table, easy to change

Status 2026-12-17: the table, layers, `/limits`, settings.json and the library side of every row are built; `repl.js` wiring
(help text, session.json, bounded/context/read getters) follows the command-registry move. Tasks: `TODO.md` section V.

## Problem

The loop limits and waste detectors are constants spread over `repl.js`, `lib/agent/loop-control.js`,
`lib/agent/loop-budget.js`, `lib/agent/model-profiles.js` and `lib/agent/tool-requests.js`. Only `maxRounds`,
`--max-stale`, `--token-budget` / `/budget` and `/bounded on|off` can be changed. The rest needs an edit and a
reinstall. `stopLine` has "3 rounds" typed into the loop-waste text, so a changed limit would leave it wrong.

## The measures (defaults of 2026-12-17)

Loop and rounds:

| Name | Default | Where today | Changeable today |
|---|---|---|---|
| maxRounds | 40 | `DEFAULT_MAX_ROUNDS` in repl.js | yes, `--max-rounds`, settings.json |
| continueRounds | 12 | `CONTINUE_ROUNDS`, loop-control.js | no |
| subAgentRounds | 12 | `Math.min(opts.maxRounds, 12)`, repl.js | no |
| directRounds | 15 | `DIRECT_ROUNDS`, direct-edit.js | no |
| roundGrace | 3 | `ROUND_GRACE`, repl.js | no |
| extendStep, hardMaxRounds | 12, 48 | loop-budget.js (the loop does not use `SOFT_MAX_ROUNDS`) | no |
| tokenBudget | 0 (direct: 1,000,000) | `--token-budget`, `/budget` | partly, not in settings.json |

Detectors (what ends or steers a turn):

| Name | Default | Where today | Changeable today |
|---|---|---|---|
| maxStale | 4 (profile 3) | `DEFAULT_MAX_STALE`, `createProgress` | partly, `--max-stale` |
| staleMinNew | 0.2 | `createProgress({minNew})` | no |
| repeatRounds | 2 | `MAX_REPEAT_ROUNDS`, repl.js | no |
| wasteRounds | 3 | `REPEAT_LIMIT`, loop-budget.js | no |
| readStreak | 3 | `createReadStreak({limit})` | no |
| stopGate | 3 (profile 2) | `STOP_GATE_LIMIT`, loop-control.js | no |
| maxNudges | 2 (profile 1) | `MAX_NUDGES`, repl.js | no |
| wasteWarn, wasteRunaway | 3, 15 | `wasteSteps`, repl.js | no |

Reads and output:

| Name | Default | Where today | Changeable today |
|---|---|---|---|
| boundedCallLines, boundedTurnLines | 400, 1500 | `BOUNDED_*`, loop-control.js | only `/bounded` on or off |
| softReadLines, softReadBytes | 150, 8 KB | tool-requests.js | no |
| readBytes, cmdBytes (profile) | 24-32 KB, 10-12 KB | model-profiles.js | no |
| contextBudget, keepResults, compactHint | 24000, 4, 90000 | context-trim.js, loop-control.js | `compactAt` only |

## Design

1. One table, `lib/agent/limits.js`: `LIMITS = { name: { value, group, text } }`. Code reads `limitOf(name)`;
   messages that name a number take it from the same call.
2. Layers, highest first: command line, session (`/limits set`), model profile, settings.json, default. A user value
   beats a profile; the profile stays the per-model default (`model-profiles.js`).
3. Persistence: a `limits` object in `settings.json`, through `lib/config.js` (`SETTINGS`, `setSetting`).
4. Commands: `/limits` (table: value, where it comes from), `/limits set NAME N`, `/limits reset NAME`,
   `/limits off NAME` (0 = detector off), `/limits group bounded off`. `/bounded` stays as the switch of one group.
5. The values are saved in `session.json` so `--resume` keeps them (today `--max-stale` is not).

```
/limits
  name         value  from
  maxRounds       40  default
  readStreak       5  settings
  stopGate         2  profile (agnes)
/limits set readStreak 5
```

## Order

1. Table and layers, loop detectors moved over (tasks V1-V9).
2. `/limits`, settings.json, session.json (V10-V14).
3. Tool-size limits and profile caps (V15-V18).
4. Docs, README, help (V19).

## Rules

- Same defaults, same behaviour: the existing tests pass after each task.
- A message never hard-codes a number; it takes it from the table.
- `repl.js` does not grow: the table and the command live in `lib/`.
