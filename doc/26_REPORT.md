# `/report`: what happened in the last turns

`/report` writes a report about one or more turns of the session: what was asked, what was done, what the model
said. It always yields something: everything but the optional model-written overview is read from the
conversation in memory and `turns.jsonl`, without a model.

```
/report [N|all] [by=local|main|MODEL] [session=NAME] [full] [json] [-|copy|save[=FILE]]
```

| Argument | Meaning |
|---|---|
| `N`, `all` | the last N turns (1), or all the conversation still holds |
| `by=` | who writes the overview: the `/handoff-model` local model, the model in use, or a named gateway model |
| `full` | nothing clipped, every call, the reasoning in full |
| `json` | the data model below instead of markdown |
| `copy`, `save`, `save=FILE` | to the clipboard or a file; without them (or with `-`) it is printed |

## Asking the model for a report

A report is either asked for up front, or collected afterwards without a model (the rest of this document).
`/report ask` sets the first:

```
/report ask [off|main|workers|all|on] [sections=done,changed,checks,open,task,decisions,next]
```

- Default `off`: nothing is added to any prompt. `on` is `all`. `/report ask` alone shows the setting and the
  exact text that would be added. Both values are saved with the session.
- `main`: a typed prompt. `workers`: sub-agents (`spawn_agent`), the `/tandem run` worker and the planner's worker.
- The request is appended to the message the model gets, never to the system prompt (that stays cached) and never
  to `request`, so the report's task is still what was typed (`lib/agent/report-request.js`).
- It asks for a `## Report` section with the chosen `###` parts, at the end of the last reply or of the
  `done` / `yield_control` summary; a turn that only answered a question needs none.
- `/report` takes that section as the overview. A model that left it out changes nothing: the report is collected
  as usual.

## Data model

```
Report
  v, session, madeAt
  range      { shown, total }          turns reported / turns the conversation holds
  earlier    string | null             the summary that replaced compacted turns
  overview   { by, text }              by: 'digest' | 'reply' | a model name
  totals     { turns, calls, failed, written[], commands, ms, requests, tokens, models[] }
  turns[]    Turn
  agents[]   { at, agent, model, goal, ok, replies, summary, files }    planner runs in range
  open[]     string
Turn
  n          position in the conversation, 1 first
  kind       'prompt' | 'shell' (a !command) | 'background' (a background shell ended)
  task       the typed request, without what was attached to it
  attached[] files attached to the request
  steps[]    { say, reasoning, calls[] { name, target, ok, exit, result } }    one per model round
  delegated[] { model, kind, task, ok, secs, report }    sub-agent runs of the turn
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

The same pane is side pane view 7 (`/split report`, Alt-7, Ctrl-X r, part of the F2 cycle): with nothing typed it
shows the report of the last turn (2026-12-31).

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

## During a running turn

A `/report` that calls no model (no `by=`; `ask` and its settings included) runs at once, beside the request, also
when `phalanx-ctl send` delivers it, and the text is the reply to that client. It reports the running turn as far as
it got and says so; `send` ends with that reply (the session says `ran`). With `by=` it waits its turn like a prompt.

## With /delegate, /agent, /handoff and /brief

One record of the work, made without a model, is shared by them.

| Command | What goes where |
|---|---|
| `/delegate`, `spawn_agent` | each sub-agent run of a turn, background ones too, is listed under it: model, kind, task, outcome, and its report |
| `/agent`, `/planner`, `/say` | every planner run is logged to `turns.jsonl` (`type: 'agent-run'`) and listed in the report |
| `/agent say ID report:[N\|all] [TEXT]` | `TEXT` and the report of those turns are the planner's message, as `msg:` sends messages |
| `/handoff` | the writer gets the record as facts; with `local=on` it is a section of the document |
| `/brief report [N\|all]` | the record replaces the `## Recent work` section of the project brief; no model |

- `report.open[]`: the `### Open` lines of the last asked report, sub-agents that failed and planner runs that
  stopped.
- A planner run has no turn: it is listed when it is newer than the first reported turn began; when that time is
  unknown, only with all turns reported.
- The record (`workRecord`) is plain text, at most about 4000 characters: asked, files written, the last result of
  each command, delegated and planner runs, open.

## A saved session

`session=NAME` (a key or name from `/sessions`) reports that session from its
`session.json` and its turn rows. Nothing of it is written; `msg:` is not
allowed, and the preview pane reads it only on Enter.

## Not done

- `msg:SELECTION` as a range.

## A selection

`/report msg:SELECTION` (`24_CONTEXT-SELECTION.md`) reports every turn that holds a selected message, whole: a
turn cut in the middle would list calls without their task. Planner runs are left out, no message stands for them.
