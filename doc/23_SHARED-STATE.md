# Shared state between sessions

Several phalanx processes run at once and use the same `~/.cache/phalanx/`.

## The rule

**What the freellm gateway can be asked is never cached to disk or shared between sessions.** It is asked from the
gateway and kept in the memory of the one process that asked. A copy goes stale, and another session's copy is
indistinguishable from a current answer.

| Never stored | Asked from |
|---|---|
| model catalog | `/v1/models` |
| usage, budget and rate-limit snapshot | `/v1/usage`, dashboard |
| live state of a model (reachable, limited until) | dashboard, TCP connect |
| declared modalities | dashboard `/api/models`, `/api/media` |

## What is shared: phalanx's own observations

`~/.cache/phalanx/facts.jsonl`, one JSON line per fact, appended with `O_APPEND` by every process. Nothing is
rewritten in place, so sessions cannot drop each other's results. Each process remembers how far it has read and
takes up the new lines.

| Line | Written when | Read as |
|---|---|---|
| `{t:'probe', key, entry}` | a probe ends | the newest `entry.at` wins |
| `{t:'result', key, at, ok, ms}` | a request counts for or against a model | added to its rating |
| `{t:'rated', key, at, probe}` | a probe result counts | the rating's probe state |
| `{t:'claim', key, until, pid}` | a probe starts | other processes do not probe that model until then |

- `key` is `ORIGIN|MODEL`; lines are ASCII, so a byte offset is a character offset.
- `exploration.json` and `ratings.json` of earlier versions are read as the starting state and no longer written.
- Every 10 minutes of use a process compacts the log, under a lock directory: only obsolete lines go (a probe
  overridden by a newer one, a claim that ran out or was answered, rating events summed into the model's `rec` line).
  A log with nothing obsolete is left alone. The new file is renamed into place and starts with a `gen` line, by
  which a reader notices and starts over.
- A line appended in the instant between the last read of the old file and the rename is lost.

## Kept as before

- `providers/*.json`: the login token (a credential, not an answer) and the cooldowns phalanx learned from failures.
- `usage.jsonl`, `turns.jsonl`, `events.jsonl`: the harness's own requests and events.
- `quota.jsonl`: a history of the month's use. Open: the gateway reports only the current figure, so the history
  cannot be asked from it; drop it too if the rule is meant to cover it.
- `modalities.json`: probe verdicts only.
- Open: the learned cooldowns are still rewritten whole (BUGS `shared-cache-lost-updates`).
