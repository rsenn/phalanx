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

## `/gateway api [MODEL] [curl|fetch]`

The provider's own API for a model (default: the one in use), from the
`apiUrl` of the gateway's `/api/keys` rows: URL, headers, a completion query
and the model list call.

- The key is always the variable `$<PLATFORM>_API_KEY`: the gateway reveals a
  key only after the password is typed again, and a panel may be recorded.
- Headers the API does not list are a table in `lib/gateway/api-query.js`.
- Google is shown with its native `generateContent`, the others
  OpenAI-compatible.
- Several providers: the first with an enabled key in full, the rest one line
  each.

## `/model api` and `/model direct`

`/model api [MODEL] [curl|fetch]` is `/gateway api` for the session's own
provider: openai family, gemini, ollama, bridge. On freellm it is
`/gateway api`.

`/model direct [PROVIDER/MODEL]` (default: the model in use) restarts the
session on the provider itself, keeping the conversation:

- google runs as `--provider gemini`, the others as `--provider
  openai:PLATFORM` with `PLATFORM_API_URL` from the gateway.
- The key is the variable if set, else the gateway's `POST
  /api/keys/:id/reveal` with `FREELLMAPI_PASSWORD`. It is never shown or
  logged; it goes to the session's `env.json` (0600) like any provider key.
- `/provider freellm` goes back.

## `/model PROVIDER/MODEL` (step 3, done)

The provider is checked against the gateway's rows (`MODEL is not served by PROVIDER` otherwise) and then dropped: the
session pins the model, the gateway still picks the route. `provider/*`, a model mask with a provider, a provider mask
and `provider#KEY/...` are refused with a pointer to `/model skip` and `/gateway has`. A text that already is a model
name (`nvidia/poolside/laguna-xs-2.1`) is never split.

## Model selector: `[PROVIDERS/]MODELS [+cap -cap]` (2026-12-30)

One text says "which models", with one parser, matcher and generator (`lib/gateway/selector.js`).

```
selector  = [ PROVIDERS "/" ] MODELS { " " FILTER }
PROVIDERS = provider or mask { "," provider or mask }
MODELS    = model or mask { "," model or mask }
FILTER    = "+" CAP | "-" CAP
```

```
/model pin kilo,groq/qwen*,glm* -tools    qwen or glm through kilo or groq, without tool calls
/model scope deepseek*                    restrict the choice to every match
/model next +image                        choose among the models that read images
```

- The provider list is written once, in front, and covers the whole model list. A second prefix (`a,kilo/b`) is an error.
- The text before the first `/` is a provider list only when every item of it is a known provider or a mask over one;
  an exact model name is never split. A key (`kilo#7/`) is refused: the gateway picks the key.
- The filters are at the end and cover every model. No model list reads as `*`.
- A model matches when one model item names it (full id, or without prefix and `:free`), a listed provider serves it,
  and it passes every filter. The gateway still picks the route.
- `list`, `explore` and `next` also take a name without a mask as a part of a name; `explore` splits at spaces too.
- In `pin`, `list` of names and `skip` one item nothing answers to refuses the whole selector; `unskip` and `explore`
  act on what matches. A skip is per model, so under providers it takes only models nobody else serves.
- The last row of `/model next` builds a selector in a dialog (providers, models, has, has not), shows how many models
  answer and runs `next`, `pin`, `scope` or `skip` with it; the command is printed.
- Used by `/model SEL`, `scope`, `next`, `pin`, `skip`, `unskip`, `list` and `explore`. `/model NAME`, roles,
  `/standby`, `/fallback` and `/delegate` take one model.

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

## Capability filters of a selector

| Word | Has it when |
|---|---|
| `tools` | the model list says so, or a probe saw a tool call |
| `img` (`image`), `aud` (`audio`), `vid` (`video`) | reads images, audio, video |
| `imggen`, `vidgen`, `tts`, `stt` | generates, speaks, transcribes |
| `emb`, `dec`, `srch`, `fus` | the dashboard's lists |

Where the tags come from: `doc/09_MODALITIES.md`, "Capability tags and commands".

- `+cap` needs a known capability; `-cap` is its exact opposite, so a model nothing is known about passes `-cap`.
- Words are separated by spaces: `-` is part of model names.
- A pin is stored with its filters, so every automatic switch applies them.
- A pin with `-tools` also lets tool-less models be picked, and no tools are offered to the model while it holds.
