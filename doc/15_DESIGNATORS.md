# Routing designators: `provider/model` with masks (design, 2026-12-22)

One parser for every place that names a model or a route, instead of one ad-hoc reading per command
(`routeTarget`, `resolveModel`, `parseKeyScope`, `catalogId`, `modelGlobRe`, the `claude:NAME` of `/tandem`).

## Grammar

```
designator = [ PROVIDER [ "#" KEYID ] "/" ] MODEL
PROVIDER, MODEL: literal text with masks  *  (any run)  ?  (one char)
```

| Text | Reads as |
|---|---|
| `qwen3.8-27b` | `*/qwen3.8-27b`: any provider |
| `kilo/qwen3.8-27b` | that model through provider `kilo` |
| `kilo/*` | every model of provider `kilo` |
| `kilo#7/*` | every model key 7 of `kilo` can serve |
| `*/qwen*` , `qwen*` | a mask over models, any provider |
| `*` | everything |
| `nvidia/poolside/laguna-xs-2.1` | model names contain `/` too: see below |

**Provider or part of the model name?** A model name may itself contain `/` (`nvidia/poolside/laguna-xs-2.1`,
`kilo/nvidia/x:free`). The first segment is a provider only when it is `*`, contains a mask, or is in the set of known
providers (the gateway's platform ids). Otherwise the whole text is the model and the provider is `*`. The known set is
passed to the parser; it never guesses from the text alone. `#KEYID` is accepted after a provider only.

Special routes (`auto`, `auto:smart`, `auto:NAME`, `fusion`) and `claude:NAME` are not designators: the parser returns
them as `{ route }` so callers keep their own handling.

## Where a mask makes sense (the context table)

| Context | provider | model |
|---|---|---|
| pin a model (`/model NAME`, `--model`) | exact or `*` | exact, no mask (a pin names one model); `/model qwen*` without a provider still cycles |
| `/model` pattern cycle, `/model skip`, `/model unskip` | any mask | any mask |
| lookup (`/gateway models`, where/has below) | any mask | any mask |
| key scope (`/model key:ID`) | exact | any mask |
| tandem roles (`/tandem worker=…`) | exact or `*` | exact, no mask |

So `kilo/*` is refused for a pin ("name one model"), accepted for a skip or a lookup. The check is one function,
`allowsMask(designator, context)`, returning an error text or null.

## Lookups (pure over the gateway's keys, provider rows and catalog)

- `modelsOf(designator, data)`: which models a provider or key serves: `kilo/*`, `kilo#7/*`, `*/qwen*` (rows that match,
  each with its keys). Honours a key's `modelScope` and disabled rows/keys, as `modelsOfKeys` does today.
- `providersOf(designator, data)`: by which providers and keys a model is served: `qwen3.8-27b` ->
  `[{ provider, modelId, keyIds }]`.

Both return the same row shape: `{ provider, modelId, catalogId, keyIds }`.

## `/model PROVIDER/MODEL` (step 3, done)

The provider is checked against the gateway's rows (`MODEL is not served by PROVIDER` otherwise) and then dropped: the
session pins the model, the gateway still picks the route. `provider/*`, a model mask with a provider, a provider mask
and `provider#KEY/...` are refused with a pointer to `/model skip` and `/gateway has`. A text that already is a model
name (`nvidia/poolside/laguna-xs-2.1`) is never split.

## Comma lists

`/model a,b,c`, `pin`, `skip`, `unskip`, `when` and `explore` take several names, split at commas (`listItems`:
spaces around an item and quotes are dropped). Each item is read as it would be alone. In `/model a,b,c`, `pin` and
`skip` one bad item refuses the whole list and is named, so a typo is not hidden by the items that match. `unskip`,
`when` and `explore` act on what matches. Spaces around a comma are allowed. A pin is stored as the comma string and a model
matches it when it matches any item. Roles and `/standby`, `/fallback`, `/delegate` take one model.

Completion works on the item after the last comma. Gateway ids are bare, so `provider/model` candidates are offered
once a `/` is typed, where a provider is understood: `/model`, `pin`, `skip`, `unskip`.

## `/model skip` and `/model key:` (step 3, done)

A typed skip pattern is the whole-name mask it always was, plus the `provider/model` reading (`skipMatches`). An exact
known name is never split. A skip is stored per model, not per route, so `kilo/*` skips only the models that nobody but
kilo serves and names the ones it left; unskip takes a model when any of its providers matches. `#KEYID` is refused:
the gateway picks the key. A bare `/model skip` and the automatic skips do not parse anything. Masks are `*` and `?`,
matched as `modelGlobRe` does (case matters).

`/model key:ID` stays. `key:PROVIDER#ID`, `key:PROVIDER#ID/MASK` and `key:PROVIDER/MASK` (every key of it) restrict a
key to the models the mask names; `parseKeyScope` reads the syntax, `resolveKeyScope` reads it against the gateway.

`/route MODEL` and the `/tandem` roles take `provider/model` the same way (`resolvePin`, `pinContext`).

## Build order

1. `lib/gateway/designator.js` (pure): `parseDesignator`, `matchesRow`, `allowsMask`, `modelsOf`, `providersOf`; test.
2. Wire the lookups: `/gateway where MODEL` (providers and keys of a model) and `/gateway has PROVIDER[#KEY]` (its models).
3. Move callers one by one: `/model NAME` pin, `/model skip`, key scope, `/route`, `/tandem` roles; each keeps its
   behaviour (same tests) and loses its own parsing.
4. Names in events, status and turn rows use the same `provider/model` text.

## Capability filters: `PATTERN +cap -cap` (2026-12-30)

A model specifier may end in capability words. They narrow what the name part matches.

```
/model pin deepseek* -tools +image    deepseek models without tool calls that read images
/model pin +image                     no name part reads as *
/model skip qwen* -tools, glm*        each comma item has its own filters
```

| Word | Has it when |
|---|---|
| `tools` | the gateway's catalog says so, or a probe saw a tool call |
| `img` (`image`) | `capabilitiesOf` (dashboard or probe) |
| `aud` (`audio`), `vid` (`video`), `emb`, `dec`, `srch`, `fus` | `capabilitiesOf` |

- `+cap` needs a known capability; `-cap` is its exact opposite, so a model nothing is known about passes `-cap`.
- Words are separated by spaces: `-` is part of model names.
- Read by `lib/gateway/capabilities.js`, used by `/model PATTERN`, `/model a,b`, `pin`, `skip`, `unskip`, `list` and
  `explore`.
- A pin is stored with its filters, so every automatic switch applies them.
- A pin whose items all say `-tools` also lets tool-less models be picked, and no tools are offered to the model
  while it holds.
