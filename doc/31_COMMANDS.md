# Commands declared as data

Status: steps 1-3 of "Order" built, of step 4 the names for Tab. TODO **Y32**.

## Rule

Every slash command in `lib/commands/` is declared once, as data. What is said about it elsewhere is generated from
that declaration, not written again.

## Today

| What | Written by hand in |
|---|---|
| dispatch | generated; `lib/commands/index.js` lists the handlers in the order tried |
| parsing and checking | closed commands generated; else each handler, `agent-options.js`, `review-options.js`, `brief-spec.js` |
| `/help` lines | `lib/commands/help-text.js` |
| `/help COMMAND` | `lib/commands/help-detail.js` |
| web slash popup | generated: `web/commands.js` |
| Tab completion | fixed words generated; dynamic lists in `lib/tui/complete-args.js` |
| forms | `lib/form/`, fields from `lib/commands/spec/` |
| usage errors | `usageOf` for the whole command; subcommand ones in the handler |
| manual | `doc/22_MANUAL.md` |

`lib/planner/agent-options.js` (`OPTIONS`) already works this way for `/agent`.

## Proposed shape

- A declaration is plain data (no functions): name, aliases, one-line summary, subcommands, arguments in word order.
- Arguments use the vocabulary of `lib/form.js` (`as`: word, flag, key, rest, tail, quoted; `type`, `values`,
  `default`, `help`); a selector is an argument type.
- Handlers are kept apart, by command name, so the web page can import the declarations.
- Generated: parser, validator, completion, synopsis, `/help` list, usage errors, forms, web popup, dispatch. A
  command's handler gets parsed and checked values, not the line.
- Moved one command at a time; the old text and the generated one are compared before the old one is deleted.

## Decided (2027-01-01)

- `lib/commands/spec/`: plain data, no qjsm imports. `commands.js` has one entry per command (`name`, `summary`,
  `words`, `after`, `syn`); a command with typed options has its own file (`brief.js`, `handoff.js`, `agent.js`,
  `review.js`) that `lib/form/` reads.
- `lib/commands/declared.js`: the generators, pure (`synopsisOf`, `completeDeclared`, `webTable`).
- `words` are the fixed words of the first argument, `after[word]` the lists of the ones following it. A dynamic
  list (models, ids, files) stays code in `complete-args.js`.
- `syn` is written only where the synopsis does not follow from `words`.
- `web/commands.js` is generated and committed: `UPDATE=1 qjsm tests/test-declared.js`. The page needs no change.
- The long help stays in `help-detail.js`: it is prose, not a declaration.
- Dispatch: `takes`, `short`, `also` and `parts` say which lines a command takes (`spec/commands.js` header).
  The handlers and their order stay a table in `lib/commands/index.js`. A new command needs both.
- A usage error for a whole command is `usage: ` and its synopsis. `closed` marks a command whose only
  argument is one word of `words`; `parseDeclared` checks it.
- Tab offers every declared name, including those `/help` does not list.

## Order

1. Declarations, web table, fixed-word completion, form options (first step).
2. Dispatch: names and aliases replace the match functions of `lib/commands/index.js`.
3. Parser, validator and usage errors, one handler at a time.
4. The `/help` list and command names for Tab.

## Open

- The `/help` list: its lines say far more than a name and a synopsis. Moving them into the declarations only
  relocates the text; generating them from `summary` would shorten `/help`. `tests/test-declared.js` holds the
  list and the declarations to the same names.
- Handlers with free arguments (numbers, ids, paths) check them themselves: a declaration has no types for them.
- Grammars that a field list does not cover (`/model`, `/split`).
