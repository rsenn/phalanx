# Selecting and editing the session context (2026-12-30)

Built. Occasion: a prompt reached the `phalanx` session by mistake and there was no way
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
selection = [ ROLES "/" ] ITEMS { " " FILTER }  |  [ ROLES "/" ] FILTER { " " FILTER }
ROLES     = ROLE { "," ROLE }        user, assistant, tool, tool:NAME-or-mask
ITEMS     = ITEM { "," ITEM }        N | N-M | N- | last:N | all
FILTER    = "+" KIND | "-" KIND | "since:10m" | "until:03:00" | "~TEXT"   (quoted when it has spaces)
```

```
user/all since:10m       tool/all +diff       3,5-9 -code       user,assistant/last:6
```

- The items are a union, the filters narrow it. With a filter and no items, all messages: `since:2h` (the last two
  hours), `+diff`.
- A time is `30s 10m 2h 1d` back from now, or a clock time: `20:00`, `8:00pm`, `8pm`.
- `since:Np` is everything from the Nth-last prompt on, `until:Np` everything before it; `since:2p until:1p` is the
  second-last turn. A prompt is what somebody sent, not a note of the harness (which also has the user role).
- `~TEXT` finds a part of the text, any case; with `*` or `?` it is a pattern: `~"disk*full"`.
- `/view msg:SELECTION` and `/copy msg:SELECTION` take all of the above (decided by the user, 2026-12-30).
- "Last N" is `last:N`: a word starting with `-` or `+` is a filter.
- `KIND` is what `lib/content-kind.js` finds: `code diff json markdown files tools reasoning`, or a language (`js ts c
  cpp python shell`). `~TEXT`, not `/text/`: the slash ends the roles.
- `ROLE` also takes `system`. `last:N` counts among the messages of the roles asked for.
- `HH:MM` is the last time the clock showed it (yesterday's when later than now).
- A destructive command never reads an empty or unparsed selection as `all`. Plain `/clear` and `/compact` keep
  today's meaning.
- The pane writes it back with ranges condensed (`2,5-7`), and it parses to the same set.

## The pane (2026-12-31, I8.4)

The message list of `/split context` selects messages and writes the specifier. It runs no command itself.

| what | how |
| --- | --- |
| select one | click its row; a second click takes the selection away. Alt-Up/Down moves |
| a range | Shift-click, Alt-Shift-Up/Down (from where the selection started) |
| mark several apart | Ctrl-click, Alt-S marks the selected ones and they stay while moving on |
| search, time span | `/context find ~text since:10m` (any specifier); `/context find` clears |
| write it | Alt-I, or a click on the `selected` line: `msg:2,5-7` goes into the input line |

- Alt-Up/Down start at the newest message; the pane scrolls with the cursor (the wheel and PgUp scroll it freely).
- With a `find`, only the matches are listed, and ranges run over them.
- The pane only lists the newest messages (`lib/agent/inspect.js`); so does a selection made in it.
- Open: a terminal keeps Shift-click for itself unless told otherwise; the keys always work.

## Editing

- A message gets a stable id (`id`) and a time (`at`), saved with the session. The id is the number shown; nothing
  renumbers after a removal or a compaction, so a later message can sit before an earlier number (a summary).
- Both are stamped at each tool round, at save and before a command reads them (`lib/session/message-id.js`), not at
  each of the many places that add a message: a time is at most one model round late. A session saved before this gets
  ids when loaded and no times.
- A message without a timestamp matches every time filter: it is included (decided by the user, 2026-12-30).
- A removal takes tool calls as pairs, the assistant call with all its results (decided by the user, 2026-12-30), and
  the expanded set is shown before it happens.
- Removed messages are kept, `/undo` puts them back.
- The selection works on any message list, so an agent's too (`/context` for an agent, `TODO.md`).

## Code

- `lib/session/context-selector.js`, a sibling of `lib/gateway/selector.js`; both split words and comma lists with
  `lib/filter-words.js`.
- `lib/session/context-edit.js` removes and puts back; `parseContextArgs` (`lib/tui/context-view.js`) finds the
  selection among the words of `/context`.
- Tab completes a filter after `msg:` and in `/context`: `+`/`-` gives the kinds, `s`/`u` the usual `since:` and
  `until:` times. `signed()` in `lib/filter-words.js` also completes the model selector's `+cap`.

## Commands

- `msg:SELECTION` takes the rest of the line. `/view`, `/copy`, `/clear`, `/compact`, `/export`, `/handoff` and
  `/say ID` need the prefix, because their other arguments are numbers or text too; `/context` takes a selection bare.
- `/undo` puts the newest removal back when nothing was added since, else it restores files as before; `/undo context`
  always means the removal. The last 10 removals are kept in `removed.json` beside the session.
- `/handoff msg:` writes from a copy, so `replace=on` is refused with it.
- Panels and messages have separate numbers. `/view N` and `/copy N` mean panel N; `/view msg:SELECTION` and
  `/copy msg:SELECTION` mean messages, as `/context SELECTION` does (decided by the user, 2026-12-30).
- `/compact SELECTION` replaces only the selected messages with one summary and leaves the rest (agreed with the user,
  2026-12-30). Plain `/compact` and `/compact N` keep today's meaning.
