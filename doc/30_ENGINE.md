# Engine: detachable, resumable, movable sessions (proposed, not built)

Asked 2026-12-31: detach and attach like Claude Code's background sessions, without tmux. phalanx becomes an
engine that runs tasks no matter where; a run can be snapshotted, restarted and moved to another process or
machine. TODO: J19.

## Shape

```
TUI / web / phalanx-ctl       views: attach and detach freely
        |  events and commands
     phalanxd                 starts, lists, moves and routes sessions
        |
  engine  engine  engine      one process per session, no terminal
        |
  session directory           checkpoint: all it takes to continue
```

| Part | Does | Exists today |
|---|---|---|
| engine | runs turns, tools, agents; owns no terminal | the session process, bound to its TUI |
| view | draws events, sends input and answers | web console and `ctl.js` over the control socket |
| `phalanxd` | starts, stops, lists and moves engines | proxies browsers to `--listen` sessions |
| checkpoint | state a new engine continues from | the saved conversation and settings, per turn |

One process per session: `lws.so` cannot be loaded into two runtimes in one process
(`BUGS` `lws-statics-not-multi-runtime`).

## Engine and `phalanxd`

- An engine runs with no terminal and does not exit when stdin closes.
- Engines outlive `phalanxd`: it is restarted after every install, so they get their own session (`setsid`) and are
  found again by their `<pid>.json`.
- An engine gets the environment and runtime directory of whoever asked for the session, not the service's.

## Snapshots

The JavaScript stack cannot be saved, so a snapshot is data taken at safe points of `runToolLoop`: before a model
request and after each tool result. It holds the messages, settings, task, check state and loop counters; the
counters that are locals of `loopBody` move into one object.

| Caught in the middle of | On snapshot or move |
|---|---|
| a model request | abort and send again (costs quota) |
| a tool call | wait for it to finish |
| an approval or question | save it, ask again |
| a background shell, sub-agent or planner run | not movable at first |

A tool call that started and never finished (crash, kill) is **not** run again: its result says it was
interrupted, and the model checks what happened.

## Moving

- **Between processes:** drain, checkpoint, release ownership, the new engine resumes. A lock in the session
  directory stops two engines from running one session.
- `/restart` takes the same path and keeps the running turn.
- **Between machines:** the files do not travel with the conversation. Postponed (J19.4). API keys come from the
  target, never from the snapshot.

## Steps

| Step | Result | Done when |
|---|---|---|
| J19.1 engine mode, `phalanxd` starts and lists | background sessions, used from web and `ctl.js` | a session started by `phalanxd` finishes a task with no terminal and survives a service restart |
| J19.2 checkpoints | a turn resumes in the same or another process | an engine killed between tool calls goes on and repeats no call |
| J19.3 TUI as a client | real detach and attach | a TUI closes mid turn, another attaches and sees the turn and its questions |
| J19.4 other machines | move a session to another host | a session moved with its repository goes on there |

J19.3 is the biggest: agent code calls into the TUI, and the control socket carries plain text and only some
events. The TUI needs everything it draws as structured events.

The session overview (`29_SESSION-OVERVIEW.md`, H18) is the screen to attach from once J19.3 exists; its open
points "attach" and "new background session" are answered here.

## Open

- Running tools on the original machine while only the engine moves, or shipping the repository with its
  uncommitted changes (J19.4).
- Whether every interactive session is an engine by default, or only those started for the background.
- When an idle engine with no view attached ends.
- How views reach a `phalanxd` on another host (authentication, transport).

## Rejected

- **tmux as the terminal host:** not wanted; it detaches a terminal but neither resumes nor moves a run.
- **An own PTY host:** same limit, and needs a new native binding.
