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

## Specifier (proposed, with the `phalanx-y` session)

The model selector's shape, `[ROLES/]ITEMS [+kind -kind]`:

```
selection = [ ROLES "/" ] ITEMS { " " FILTER }
ROLES     = ROLE { "," ROLE }        user, assistant, tool, tool:NAME-or-mask
ITEMS     = ITEM { "," ITEM }        N | N-M | N- | last:N | all
FILTER    = "+" KIND | "-" KIND | "since:10m" | "until:03:00" | "~TEXT"   (quoted when it has spaces)
```

```
user/all since:10m       tool/all +diff       3,5-9 -code       user,assistant/last:6
```

- The items are a union, the filters narrow it.
- "Last N" is `last:N`: a word starting with `-` or `+` is a filter.
- `KIND` is what `lib/content-kind.js` finds. `~TEXT`, not `/text/`: the slash ends the roles.
- A destructive command never reads an empty or unparsed selection as `all`. Plain `/clear` and `/compact` keep
  today's meaning.
- The pane writes it back with ranges condensed (`2,5-7`), and it parses to the same set.

## Editing

- A message gets a stable id and a timestamp where it is added, saved with the session. The id is the number shown;
  nothing renumbers after a removal or a compaction.
- A message without a timestamp matches every time filter: it is included (decided by the user, 2026-12-30).
- A removal takes tool calls as pairs, the assistant call with all its results (decided by the user, 2026-12-30), and
  the expanded set is shown before it happens.
- Removed messages are kept, `/undo` puts them back.
- The selection works on any message list, so an agent's too (`/context` for an agent, `TODO.md`).

## Code

- A sibling of `lib/gateway/selector.js`, `lib/session/context-selector.js`. Shared: splitting body and `+`/`-`
  filters and the comma list (inline in `parseSelector` today), moved to a small module; `tests/test-selector.js`
  guards it.
- `parseContextArgs` and `messageSelection` (`lib/tui/context-view.js`) call the new parser.
- Completion of the filters shares a helper with the model selector's `+cap` completion (not built).

## Open

- Panels and messages have separate numbers. `/view N` and `/copy N` mean panel N; `/context N` shows message N and
  `/context copy N` copies it. Whether `/view` and `/copy` also take `msg:N`.
- What `/compact SELECTION` does.
