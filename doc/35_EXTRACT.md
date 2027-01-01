# Extracting tool calls, files and scripts from text (Y39)

One tolerant parser for text a person pastes or a model writes: `lib/extract/`. It only reads; whoever calls it
decides what runs.

## What it finds

| in the text | part |
|---|---|
| JSON tool calls (all shapes below), fenced, bare or in `<tool_call>` | `call` |
| XML and attribute-form calls (Qwen, DeepSeek) | `call` |
| `File: p`, `WRITE_FILE: p` or a path in the fence line, then a code block | `file` |
| `PATCH_FILE: p` or a ```` ```diff ```` block | `patch`, one per hunk |
| a `sh`/`bash`/`console` block, a `#!` script, an unfenced here-document | `shell` |
| any other code block | `code` |
| the rest | `text` |

JSON shapes: `name`/`tool` with `input`/`arguments`/`args`/`parameters`, OpenAI `tool_calls`, Anthropic `tool_use`,
arrays, JSON lines, and the planner's flat form `{"calls": [{"read": "grep", "pattern": "x", "in": "src/"}]}`:
`read` names the call, the other keys are its arguments (`file` -> `read_file` with `from`/`to` as `start`/`end`,
`list` -> `list_directory`, `in` -> `path`/`dir`). `in` may be the start of a name (`quickjs-`), as for the
planner's reads.

## Tolerance, and its limit

- Broken JSON is repaired: single or smart quotes, bare keys, trailing or missing commas, comments, raw newlines
  and unescaped quotes inside strings, `True`/`False`/`None`.
- Nothing is invented for what is missing: JSON, a code block or a here-document that ends early is marked
  `cut`, and a caller must not run it. A half `write_file` would destroy the file.
- A here-document is read before fences and JSON, so its body is never taken for calls of its own.

## Users

- `/apply` (`33_APPLY.md`): calls, files, patches and scripts in order; a cut part or an unknown tool name
  refuses the whole paste; prose is shown as not run.
- Model replies (`lib/clients/text-tool-calls.js`): the same call shapes and JSON repair, offered tools only.

Open: the planner's and the chat-bridge's own reply parsers still have their own code.
