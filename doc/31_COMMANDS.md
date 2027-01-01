# Commands declared as data

Status: step 1 of "Order" built. TODO **Y32**.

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
| web slash popup | generated: `web/commands.js` |
| Tab completion | fixed words generated; dynamic lists in `lib/tui/complete-args.js` |
| forms | `lib/form/`, fields from `lib/commands/spec/` |
| usage errors | a `USAGE` string in a command file |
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

## Order

1. Declarations, web table, fixed-word completion, form options (first step).
2. Dispatch: names and aliases replace the match functions of `lib/commands/index.js`.
3. Parser, validator and usage errors, one handler at a time.
4. The `/help` list and command names for Tab.

## Open

- Grammars that a field list does not cover (`/model`, `/split`).
