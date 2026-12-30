# Selectors: one concept for "which ones" (proposed, not built)

One grammar, one base class, one module per kind of thing selected. Behaviour of the texts typed today does not
change.

```
[SCOPES/]ITEMS [FILTER ...]        items are a union, filters must all hold, scopes narrow the pool
kilo,groq/qwen*,glm* -tools        providers / model names and masks / capabilities
user,tool:run_*/last:20 since:2h   roles     / ids and ranges       / kinds, times, ~text
```

## Files

| File | Holds |
|---|---|
| `lib/selector.js` | `Selector` base class; `words`, `unquoted`, `commaList`, `maskRe`, `textMatcher` |
| `lib/selector/model.js` | `ModelSelector`: today's `lib/gateway/selector.js` without its `runtime` parts |
| `lib/selector/message.js` | `MessageSelector`: today's `lib/session/context-selector.js` |
| `lib/selector/designator.js` | today's `lib/gateway/designator.js` (step 3) |

`lib/filter-words.js` goes away into `lib/selector.js`.

## The base class

```js
const s = MessageSelector.parse('user/last:3 -code', ctx); // a selector, or { error }
s.toString();                      // 'user/last:3 -code'
s.select(messages, { now });       // [4, 9]   positions, ascending
s.matches(one, env);               // true / false, for kinds whose items do not depend on the list
const t = s.withFilter('~disk');   // a new selector; withItem, withScope, without(word) alike
```

The base does the reading (words, scopes before `/`, items, filters at the end), the writing and the composing.
A subclass says only what its words mean:

```js
class MessageSelector extends Selector {
  static scope(word, ctx) {}       // is it a role
  static item(word, ctx) {}        // '3-7' -> { from: 3, to: 7 }, or null
  static filters = [ /* { match, parse, test, format } */ ];
  static empty = 'error';          // ModelSelector: 'all'
  pool(list, env) {}               // the candidates the items pick from
}
```

A selector is immutable: composing returns a new one, so the context pane and the model dialog can build the text
by clicking and every step is a value that can be tested.

## Pure

Nothing under `lib/selector*` imports `runtime`, `tui` or a command, reads a clock or prints. What it must know
comes in as arguments: `ctx` for reading (`providers`, `isModel`), `env` for evaluating (`platformsOf`,
`has(id, cap)`, `partial`, `now`). `selectorContext`, `noTools` and `excludesTools` gather those from `runtime`
and stay in `lib/gateway/selector-context.js`. A test reads the imports and fails on a forbidden one.

## Differences that stay

| | models | messages |
|---|---|---|
| empty text | everything | error: a removal must never take more than was said |
| prefix | read only if all are known providers (`meta-llama/x` is a name) | roles, anything else is an error |
| items | names, masks | ids, ranges, `last:N`, `all` |
| filters | `+cap -cap` | `+kind -kind since: until: ~text` |

## Steps

1. `lib/selector.js` and `message.js`; the old tests pass with only the import changed.
2. `model.js` and `selector-context.js`; `capsOk` takes `has` instead of reading `runtime`.
3. `designator.js`, and the mask helpers of `lib/failover/failover-mask.js`.

## Open

- Step 3: include the designator grammar (recommended, it is the third "which ones" reader) or leave it.
