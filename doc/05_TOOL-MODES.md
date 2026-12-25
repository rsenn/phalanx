# Tool modes: native, emulated, none (decided 2026-12-17)

Every request carries the tool definitions, and the gateway refuses a
pinned model that cannot call tools ("This request needs tool calling,
but none of your available models support tools"). A model that cannot is
still useful: a question, an image or an audio clip needs no tool.

## Modes

| mode       | request                         | reply read as                  |
|------------|---------------------------------|--------------------------------|
| `native`   | `tools: [...]`                  | `tool_calls`                   |
| `emulated` | no `tools`; protocol in the system prompt | `<tool_call>{json}</tool_call>` blocks |
| `none`     | no `tools`; chat-only system prompt | plain answer (`File:` blocks as with `--no-tools`) |

## Setting: `/tools [auto|on|off|emulated|probe]` (opts.tools, default `auto`)

- `on` always native (today's behaviour); `off` always none; `emulated`
  always emulated.
- `auto` picks per model from its grade: `native` -> native, `emulated`
  -> emulated, `none` -> none, unknown -> native (a model the probe has
  not flagged keeps working as before).
- `--no-tools` stays: it is `off` for the session and keeps `NOTOOLS_PROMPT`.
- `/tools` alone lists the tools and says the mode and grade in force.
- Kept in the session state like `noTools` (restart and resume).

## Grade of a model (`~/.cache/phalanx/tool-grades.json`)

`{ MODEL: { grade, at } }`, 30 days. Sources, first wins:
1. a probe verdict (`/tools probe [MODEL]`, also run once, lazily, when
   `auto` meets a model the exploration marked `tools: false` and no grade
   is cached): one request with the emulation prompt asking to list the
   current directory; the reply is read by `extractTextToolCalls`.
   A call found -> `emulated`; none -> `none`.
2. the exploration's `tools` field, or the gateway's "needs tool
   calling" refusal of a native round: `tools: false` with no probe ->
   `emulated` (cheap and harmless: a model that does not follow the
   protocol just answers in prose, as in `none`).
3. nothing known -> unknown.
A native model is never probed for emulation.

## Emulation protocol

The system prompt gets a block (`emulationPrompt(tools)`): each tool as
`name(arg: type, ...) - description`, then "to call a tool answer with
exactly one `<tool_call>{"name": ..., "arguments": {...}}</tool_call>`
and stop; the result comes back in `<tool_response>`". The history is
flattened for the request only: an assistant `toolCalls` becomes its
`<tool_call>` text, a `tool` message becomes a user message
`<tool_response name="...">...</tool_response>`. The stored messages stay
native, so a failover to a native model sees the real shape. Parsing is
the existing `lib/clients/text-tool-calls.js`.

## Routing (keeps real coding work on native models)

- Failover, `/model next` and the auto skip only offer native models
  (`m.tools !== false`), as before; emulated and none models are reached
  only by pinning them with `/model` (a one-line note says the mode, once per model).
- The mode applies to the pinned model of that round; a failover to a
  native model puts tools back on.

## Code

`lib/agent/tool-mode.js` (pure: mode, grade cache, prompt, flattening),
`lib/agent/tool-loop.js` (picks the mode per round), `/tools` in
`lib/commands/view.js`, `tests/test-tool-mode.js`.
