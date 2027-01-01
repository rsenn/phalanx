# Data models: the conversation message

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

## Open

- not converted yet: the files listed under Y33 in `TODO.md`
- whether `lib/session/message-id.js` belongs in `lib/data/`
