# Selectors: one concept for "which ones" (step 1 of 4 built)

A pure base class, `Selector`, and one subclass per kind of thing selected: models, panels of the view, messages.
Every command that says "which ones" reads its text through one of them. Texts typed today keep their meaning.

```
[SCOPES/]ITEMS [FILTER ...]     items are a union, filters must all hold, scopes narrow the pool
kilo,groq/qwen*,glm* -tools     model:   providers / names and masks / capabilities
2 5 7  |  agent-1  |  msg:3-9   view:    panel numbers, a planner's panels, or messages
user,tool:run_*/last:20 ~disk   message: roles / ids and ranges / kinds, times, text
```

## Files

| File | Class | Holds |
|---|---|---|
| `lib/selector.js` | `Selector` | reading, writing, composing; `words`, `unquoted`, `commaList`, `splitAtFilters`, `maskRe`, `textMatcher`, `signed` |
| `lib/selector/model.js` | `ModelSelector` | the grammar and matching of `lib/gateway/selector.js` |
| `lib/selector/view.js` | `ViewSelector` | which panels: what `/view`, `/copy` and `/say` each read by hand |
| `lib/selector/message.js` | `MessageSelector` | today's `lib/session/context-selector.js` |
| `lib/gateway/selector.js` | `GatewaySelector extends ModelSelector` | what the gateway knows: providers, who serves a model, capabilities |

`lib/session/context-selector.js` goes away; their importers import the new modules.

## Pure

`lib/selector.js` and `lib/selector/*` import only each other: no `runtime`, `tui`, gateway or command, no clock,
no printing. What they must know comes in as arguments, `ctx` for reading and `env` for evaluating. A test reads the
imports and fails on any other.

`GatewaySelector` is the specialization that knows the gateway: it fills `ctx` and `env` from `runtime`, so callers
no longer pass `selectorContext()` around.

## The base class

```js
const s = MessageSelector.parse('user/last:3 -code', ctx); // a selector, or { error }
s.toString();                      // 'user/last:3 -code'
s.select(messages, env);           // [4, 9]   positions, ascending
s.matches(one, env);               // true / false, where an item does not depend on the list
const t = s.withFilter('~disk');   // a new selector; withItem, withScope, without(word) alike
```

The base splits words, scopes before `/`, items and the trailing filters. A subclass only says what its words mean:

```js
class MessageSelector extends Selector {
  static scope(word, ctx) {}       // is it a role
  static item(word, ctx) {}        // '3-7' -> { from: 3, to: 7 }, or null
  static filters = [ /* { match, parse, test, format } */ ];
  static empty = 'error';          // no items and no filters
  static pick(item, pool, list, env) {} // for an item that depends on the list: last:N
}
}
```

A selector is immutable: composing returns a new one, so a pane or a dialog builds the text by clicking and every
step is a value that can be tested.

## Differences that stay

| | model | view | message |
|---|---|---|---|
| empty text | everything | the last panel | error: a removal never takes more than was said |
| scope | providers, only if all are known (`meta-llama/x` is a name) | none | roles, anything else is an error |
| items | names, masks | `N`, `#N`, planner id | ids, ranges, `last:N`, `all` |
| filters | `+cap -cap` | none | `+kind -kind since: until: ~text` |
| `toString` | the text | the text | the text |

`/view` and `/copy` hand `msg:SEL` to a `MessageSelector`; `ViewSelector` keeps it as one item and matches with it.
`ViewSelector#named(panels)` gives the panels in the order named, the last one for no item. `/say` takes a view
selector only if every item is a panel number or a running planner; any other text is the goal.

## Plugins, completion and validation (Y34)

A selector kind takes plugins. A plugin is registered under the scope it
serves and says which items exist:

```js
ModelSelector.register('ollama', { list: () => ['qwen3:8b', ...] });   // null: unknown
ModelSelector.complete('ollama/qw', ctx);     // ['ollama/qwen3:8b']
ModelSelector.parse('ollama/nope', ctx);      // { error }
```

- a registered name is a known scope, without `ctx` naming it
- `complete(word, ctx)`: scopes, then the items of the scope typed, then the
  filters; it is what Tab offers, so a command writes no list of its own
- validation is part of `parse`: an item (name or mask) of a plugin's scope
  must match one of its list. A list of `null` (the server does not answer)
  accepts every item: a selector must not fail because a service is down
- `list` is synchronous, Tab cannot wait
- `ollama` is registered in `selector/model.js` and asks `ollama list`, which
  honours `OLLAMA_HOST`. The purity rule below is therefore: nothing of
  phalanx is imported; `std` is allowed for a plugin

## Users

| Selector | Read by |
|---|---|
| model | `commands/model*.js`, `commands/selector-build.js`, `failover/failover-mask.js`, `agent/tool-loop.js`, `agent/start-control.js`, `failover/standby.js` |
| view | `commands/view.js` (`cmdView`, `cmdCopy`), `planner/command.js` (`run`), `tui/complete-args.js` |
| message | `session/context-edit.js`, `commands/session.js`, `commands/report.js`, `tui/context-view.js`, `tui/context-select.js`, `tui/complete-args.js` |

`lib/tui/views.js` (the Alt-V logs) is not part of this: nothing is selected there.

## Steps

Each step is one commit with the old tests passing.

1. `lib/selector.js`, with `tests/test-selector-base.js` (grammar, composing, pure imports).
2. `selector/message.js`; `tests/test-context-selector.js` changes only its import.
3. `selector/model.js` and `GatewaySelector`; `capsOk` takes `has` instead of reading `runtime`.
4. `selector/view.js`; `cmdView`, `cmdCopy` and the planner's `run` use it. One change of behaviour: `/view 2 5`
   opens both panels, as `/copy 2 5` copies both.

## Open

- The designator (`provider#key/model`, `lib/gateway/designator.js`) is a fourth "which ones" reader: a later
  `selector/designator.js` (recommended) or left as it is.
- Two mask readers differ: `maskRe` ignores case, `modelGlobRe` (`lib/match.js`, used by skips and pins) does not.
  One case-insensitive reader is recommended.
