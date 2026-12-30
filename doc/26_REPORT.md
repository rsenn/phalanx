# `/report`: what happened in the last turns

`/report` writes a report about one or more turns of the session: what was asked, what was done, what the model
said. It always yields something: everything but the optional model-written overview is read from the
conversation in memory and `turns.jsonl`, without a model.

```
/report [N|all] [by=local|main|MODEL] [full] [json] [-|copy|save[=FILE]]
```

| Argument | Meaning |
|---|---|
| `N`, `all` | the last N turns (1), or all the conversation still holds |
| `by=` | who writes the overview: the `/handoff-model` local model, the model in use, or a named gateway model |
| `full` | nothing clipped, every call, the reasoning in full |
| `json` | the data model below instead of markdown |
| `copy`, `save`, `save=FILE` | to the clipboard or a file; without them (or with `-`) it is printed |

## Data model

```
Report
  v, session, madeAt
  range      { shown, total }          turns reported / turns the conversation holds
  earlier    string | null             the summary that replaced compacted turns
  overview   { by, text }              by: 'digest' | 'reply' | a model name
  totals     { turns, calls, failed, written[], commands, ms, requests, tokens, models[] }
  turns[]    Turn
Turn
  n          position in the conversation, 1 first
  kind       'prompt' | 'shell' (a !command) | 'background' (a background shell ended)
  task       the typed request, without what was attached to it
  attached[] files attached to the request
  steps[]    { say, reasoning, calls[] { name, target, ok, exit, result } }    one per model round
  notes[]    what the harness or a reviewer put in mid-turn (nudges, steering)
  reply      the last text, or the summary given to done / yield_control; '' when there is none
  files      { written[], read[] }
  commands[] { cmd, exit }
  stats      { ms, requests, tokens, models[], stop, check } | null           from turns.jsonl
```

## Rules

- A turn starts at a message the user typed (`request` or `typed`); harness messages in between belong to the
  running turn. A conversation with no such mark (an old saved session) starts a turn at every user message that
  does not open with `(` or `[`.
- The overview never costs quota unless `by=` asks. Without it: the last reply when it already reads as a report
  (a heading, or three list items), else a model-less digest of the totals.
- A model that fails or answers nothing leaves the digest, with one line saying why.
- A model sees the rendered report, clipped to 12000 characters (the local model has an 8192 token window), and
  its call is not added to the conversation.
- `stats` is matched to a turn by session and the first 200 characters of the request, newest first; no match
  leaves it null.

## Live pane

While the input line is `/report` or `/report …`, the side pane shows what Enter would do
(`lib/tui/report-pane.js`).

- Order: the synopsis at once; then, one step per tick, the turns found in the conversation, their stats from
  `turns.jsonl`, and the preview. Every keystroke updates the detected and typed values.
- A half-typed last word that begins a known one is left out, not reported as unknown.
- Typing never calls a model, writes a file or copies: with `by=` the preview is the model-less report and the
  pane says who writes the overview on Enter.
- When the line stops being `/report` (run, erased, changed) the pane goes back to the `/split` view, or closes.
  `split.mode` is not touched, so the session does not save it.
- Under 80 columns there is no pane.

## Not done

- A report of a session that is not running (from its saved state).
- `msg:SELECTION` as a range.
