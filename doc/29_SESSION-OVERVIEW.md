# Session overview: what each session needs (proposed, not built)

Asked 2026-12-31, after the background-session screen of Claude Code: one line per session, grouped by what it
needs from the user.

```
3 need input · 1 working · 4 completed

Needs input
✻ lc-meter          rate limited · resets 14:50
✻ ast-api-plan      say what 'never' means: never copy, never move, or ...
Working
✶ qjs-lws           running cmake --build build/x86_64-linux-gnu
Completed
❯ phalanx           progress recorded in ChangeLog/TODO/doc; pushed 920f32c
• ollama-repl       ended
```

## Rules

- **Where:** `/sessions` groups its rows like this; the columns, filter, sort and keys of the browser stay
  (`17_ARCHITECTURE.md`, "Session browser"). A column sort orders within each group.
- **Line:** marker, name (else key), then one status line cut to the width. The header counts the groups.
- **Groups**, the first that applies:

| Group | When | Status line |
|---|---|---|
| Needs input | an approval or question is open; the turn ended on an error or a rate limit | the question, or the error |
| Working | a turn, task or planner run is under way | the current tool call or activity |
| Completed | anything else, running or not | first line of the last reply; `ended` without one |

- **Source:** a running session writes `state` and `note` to its session directory when they change; the overview
  reads files only. No model is called for a summary.
- **Live:** the open screen re-reads them, so a session moves between groups while watched.
- **Keys:** Enter loads a saved session, as today.

## Open

Attaching and starting background sessions are designed in `30_ENGINE.md` (proposed).

- Enter on a session that runs elsewhere: attach to it through its control socket, or only inspect (recommended
  first).
- The same screen for `-r` without an id and in the web console: later (recommended).
- Starting a new background session from this screen needs a session service; not part of this.
