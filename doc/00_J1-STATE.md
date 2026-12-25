# J1: several conversations in one process, the state inventory

Step 1 of J1 (decided 2026-12-09, `TODO.md` item A): which state of `repl.js` belongs to one conversation (an agent) and which is
shared by all. Read from the names, the comments and the use sites; "?" marks a guess to check before it is moved.
Nothing here is built yet.

## Decision (to confirm before step 3)

Two ways to give each agent its own state:

1. A "current agent" pointer that the module-level variables follow, swapped when a request starts. Cheap, but wrong: the event
   loop runs several requests at once and the pointer changes at every `await`.
2. An explicit `ctx` (the agent) passed down: `runToolLoop`, `chatRound`, `spawnAgent`, the tool hooks. A bigger diff, correct.

Chosen: 2. The module-level hooks that `main()` assigns (`failoverHook`, `approveWrite`, ...) become fields of the agent and are
read as `ctx.approveWrite`. Until the last reader is moved, each stays as a module variable that the single agent sets (so every
step keeps the tests green and the program working with one agent).

## Per agent (conversation)

In `main()`: `messages`, `baseMessageCount`, `saved`, `client`, `ctxWindow`, `stats` (usage of this conversation), `log`, `store`,
`sentFiles`, `fileExchange`, `sessionKey`/`cacheKey` and the session files, `stateSig`, `envSig`, `abortRef`, the busy queue of
`repl`, `allowedAlways`, `selfAllowed`, `compacting`, `compactedAt`, `typeahead`, `prevRoot`, `rootsList`, `startRoot`, `opts`
(mode, model, provider, root, name).

Module level: `writeCount` and the undo journal (`tool-requests.js`), `subAgentInfo`, `activeSubClients`, `activePeerHandles`,
`stopRequested`, `usageAttempt`, `ctxWindowNow`, `failoverHook`, `autoSkipHook`, `skipError`, `skipRetryMs`, `approveWrite`,
`approveSelf`, `confirmAst`, `shellUi`, `shellRun`, `shellLeft`, `prefillHook`, `compactHook`, `handoffHook`, `providerHook`,
`providerNoted`, `usageSession`, `usageProvider`, `lastDelegate`, `delegateNotesOn`, `skillNotesOn`, `bgAgents`, `delegateLocks`
(locks stay shared across agents of one project: two agents must not edit the same file), `restarting`, `restartHook`.

## Shared by all agents of the process

Gateway and routing: `gateway`, `gatewayRef`, `availability`, `unavailableModels`, `keyIdsCache`, `lastSweep`, `exploration`,
`ratings`, `keysSort`, `modelCycle`, `modelNamesCache`, `ollamaModelsCache`, `localModelsCache`, `completionOllama`, `exploreLanes`,
the standby (`standby`, `standbyHook`), `takeover` and `takeoverHook` (? one candidate assessment at a time), the proxy and IP
state (`autoProxyBusy`, `autoProxyUnreachable`, `ipSeen`, `exhaustSeen`, `ipLimitedAt`, `ipExploreTimer`), the pace and auto-exit
timers, `delegates` and `delegateCache`, `skippedModels`.

Terminal: `tui`, `control` (one socket per process: J2 tags its events with the agent), `repl` (one input line), `paneAt`,
`paneTimer`, `caps`, `bridgeProc`.

## Needs a split (both)

- `stats`: the gateway quota view is shared, the token counters are per agent.
- `repl`/`ChatREPL`: one terminal, one input; the agent list (down on an empty input) chooses which agent the line goes to and
  which output is shown. Output of the others is buffered per agent and replayed on switch.
- Approvals of a background agent: queued, shown in the status line (`18_PLAN.md` J1).

## Steps

1. This inventory. 2. H3: pure helpers of `main()` into `lib/` with tests (first: `oneLine`, `realRoot`, `aboutRows`). 3. An `Agent`
class with the per-agent fields, one agent; readers moved to `ctx` one at a time, tests and a tmux session green after each.
4. A second agent and the TUI list. 5. J2: `phalanx-ctl -a NAME`, a `multi` mode, events tagged with the agent.
Check each step in a real session before the next; steps 3 to 5 are several sessions.

## Progress

- Step 3 (2026-12-09): `Agent` (`lib/agent/agent.js`) holds `messages`, `baseMessageCount`, `abortRef`, `allowedAlways`,
  `selfAllowed`, `compacting`, `compactedAt`, `sentFiles`, `fileExchange`, `rootsList`, `stats`, `ctxWindow`, `log`, `store`,
  `stateSig`, `envSig`, `prevRoot`; `main()` reads them as `agent.NAME`. Done with an AST codemod (acorn from node, run with
  `--expose-internals`; it refuses a name that any nested scope redeclares). Tests, `smoke.sh` and the name check pass; not yet run in
  a real session. Left: `client` (a nested scope in `repl.js` around the `/model` handlers redeclares it: rename that one first),
  `opts` (many function parameters named `opts`), the module-level hooks and counters, then `ctx` through `runToolLoop`/`chatRound`.
