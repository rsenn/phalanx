# Selecting and editing the session context (proposed, 2026-12-30)

Wanted by the user; nothing is built. Occasion: a prompt reached the `phalanx` session by mistake and there was no way
to take it, and what followed from it, out of the context.

## Required

- Split pane, context view: the messages are clickable and selectable.
  - mouse: click selects, and a range and a toggle are possible;
  - keys only: Alt-Up/Down moves, with Shift it selects a range, one more key toggles a message.
- The messages are searchable, and filterable by time span.
- A message specifier, like the model selector (`15_DESIGNATORS.md`), that can also be typed on the command line. The
  pane builds it.
- Every command that works on the context takes it: `/context`, `/export`, `/handoff`, `/copy`, `/say`, `/clear`,
  `/compact` and the others.

## Draft of the specifier (open)

```
selection = PART { "," PART } { " " FILTER }
PART      = N | N-M | N- | ROLE | TOOL-NAME or mask | all
FILTER    = "+" KIND | "-" KIND | "since:10m" | "until:03:00" | "/text/"
```

`KIND` is what `lib/content-kind.js` finds (code, diff, json, markdown, files, tool calls). Today's `/context` numbers
(`1`, `#1`, `1-3`, `1,4`, `all`, `lib/tui/context-view.js`) are the start and stay valid.

## Open

- Messages have no timestamp; a time filter needs one set where a message is added, and saved with the session.
  Messages of older sessions have none: matched by no time filter, or by all?
- Numbers shift after a removal or a compaction. Stable ids?
- A tool result cannot be removed without the assistant call it answers (providers reject the history), so an edit
  takes both.
- What `/clear SELECTION`, `/compact SELECTION` mean, and whether an edit can be undone (`/undo`).
- What `/copy N` means: today N is a panel number, not a message.
