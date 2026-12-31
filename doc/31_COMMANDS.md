# Commands declared as data

Status: wanted (2027-01-01), nothing built. TODO **Y32**.

## Rule

Every slash command in `lib/commands/` is declared once, as data. What is said about it elsewhere is generated from
that declaration, not written again.

## Today

| What | Written by hand in |
|---|---|
| dispatch | `lib/commands/index.js` (match functions) |
| parsing and checking | each handler by hand; `agent-options.js`, `review-options.js`, `brief-spec.js` |
| `/help` lines | `lib/commands/help-text.js` |
| `/help COMMAND` | `lib/commands/help-detail.js` |
| web slash popup | `web/commands.js` |
| Tab completion | `lib/tui/complete-args.js` |
| forms | `lib/commands/form-line.js` (`FIELDS`, three commands) |
| usage errors | a `USAGE` string in a command file |
| manual | `doc/22_MANUAL.md` |

`lib/planner/agent-options.js` (`OPTIONS`) already works this way for `/agent`.

## Proposed shape

- A declaration is plain data (no functions): name, aliases, one-line summary, subcommands, arguments in word order.
- Arguments use the vocabulary of `form-line.js` (`as`: word, flag, key, rest, tail, quoted; `type`, `values`,
  `default`, `help`); a selector is an argument type.
- Handlers are kept apart, by command name, so the web page can import the declarations.
- Generated: parser, validator, completion, synopsis, `/help` list, usage errors, forms, web popup, dispatch. A
  command's handler gets parsed and checked values, not the line.
- Moved one command at a time; the old text and the generated one are compared before the old one is deleted.

## Open

- Where the long help prose lives: in the declaration, or in a text beside it.
- One declaration file per area, or one per command.
- Grammars that a field list does not cover (`/model`, `/split`).
