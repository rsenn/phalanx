# Data models

Pure data models live in `lib/data/`: functions over plain objects that import
nothing of phalanx. The directory is not called `models`, which means LLM
models here.

## Message

`lib/data/message.js`. A message is a plain object, because it is saved as JSON
and copied with `...`; the model is functions, not a class.

| Field | What |
|---|---|
| `role` | `system`, `user`, `assistant` or `tool` |
| `content` | the text |
| `toolCalls` | calls an assistant asks for, `{ id, name, args }` |
| `toolCallId`, `name` | the call a `tool` message answers |

- build with `systemMessage`, `userMessage`, `assistantMessage`,
  `toolResultMessage`
- ask with `isSystem`, `isUser`, `isAssistant`, `isToolResult`,
  `hasToolCalls`, `isToolMessage`, `toolCallIdOf`
- extra fields (`id`, `at`, `attachments`, `reasoning`, ...) go in the last
  argument

The wire formats of the providers (`lib/clients/`) are not messages in this
sense and keep their own literals.

## Model

`lib/data/model.js`, class `Model`: one model as its name says. A class, not
functions, because the gateway extends it.

| Member | `kilo/nvidia/x:free` as a route |
|---|---|
| `provider` | `kilo` |
| `id` | `nvidia/x:free` |
| `bare` | `x` |
| `key` | `x` (`bare` in lower case, for comparing) |
| `free` | `true` |
| `toString()` | `kilo/nvidia/x:free` |

`new Model(id)` takes a model id, which may hold slashes of its own;
`Model.fromRoute(text)` takes `provider/id`. `bareId(id)` is `bare` alone.

`GatewayModel` (`lib/gateway/model.js`) adds what the gateway knows of that id:
`platforms`, `routes`, `caps`, `has(cap)`, `fits({ need, not })`, `rating`,
`degraded`. Nothing of the gateway goes into `Model`.

## Conversation

`lib/data/conversation.js`, class `Conversation`: the message array and `base`,
the number of leading messages that are not turns (system prompt, project scan
or brief). Writers use a method that moves `base` with the array, so it cannot
fall out of step.

| Member | Does |
|---|---|
| `turns` | the messages after `base` |
| `system` | the system message, or null |
| `setSystem(text)` | changes it, adds it, or removes it when `text` is empty |
| `addBase(...messages)` | inserts after the base and counts them into it |
| `dropTurns()` | leaves the base |
| `clear()` | leaves the system message |

The array is edited in place and stays the same object: messages and the array
itself are recognised by identity (turn repair, planner monitor, compaction).
Assigning `messages` is for loading a saved session only.

`Agent` holds one, as `conversation`; `agent.messages` and
`agent.baseMessageCount` read and write through it.

## Open

- not converted yet: the files listed under Y33 in `TODO.md`
- `bare` written out by hand in the files under Y33.1 in `TODO.md`
- whether `lib/session/message-id.js` belongs in `lib/data/`
