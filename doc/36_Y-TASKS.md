# Y tasks: what was solved, what is pending (2027-01-01)

`TODO.md` is the task list; this is the report of the batch "do the remaining Y* tasks" (Y36).

## Done

| Task | What it asked | Solution |
|---|---|---|
| Y4 | remote prompts visible apart | a remote box in the transcript (`PANEL.remote`) |
| Y10 | background shells | Down panel, `/exit` prompt, `/bg` panels, logs kept, jobs carried over `/restart` |
| Y14 | web image upload | Ollama sessions get a model row with its capabilities; `/queue list` is a panel |
| Y15 | selectors | model, view and message selectors on `lib/selector.js` (`doc/25_SELECTORS.md`) |
| Y16 | edit a JS declaration | tool `replace_declaration` (`doc/34_REPLACE-DECLARATION.md`) |
| Y22 | `/report` follow-ups | `by=local`, `by=main`, `session=NAME` (`doc/26_REPORT.md`) |
| Y24-Y26 | web pictures | results, references, edit, mask painter, form, jobs, gallery (`doc/28_IMAGES.md`) |
| Y32 | commands as data | parser, completion, help and web list come from `lib/commands/spec/` (`doc/31_COMMANDS.md`) |
| Y33 | pure data models | `lib/data/` (`doc/32_MESSAGE.md`) |
| Y34 | selector plugins | `register`, `complete` in `lib/selector.js` |
| Y38 | `/apply` | pasted tool calls and shell scripts, asked before they run (`doc/33_APPLY.md`) |

Slices of tasks that stay open:

- Y18: `/context agent-1` and the open agents in the context pane.
- Y20: `/plan-take [FILE]` lists what a pasted planner reply asks for; nothing runs.

## Pending

| Task | Left to do | Waits for |
|---|---|---|
| Y18 web planner | a goal typed in the web chat read live; lessons kept between runs; dialogs for `/limits`, `/delegate`, `/tandem` | dialogs: your decision; the rest: nothing |
| Y20 planner helper | `spawn_agent keep: true`, triggered reports and lessons, `peer:` backend and pin, `/gates` | nothing; live runs need web chats |
| Y21 capability probes | `tools/modality-probe.js` with the saved login, and a slash command | probes spend quota |
| Y27.4 inline image preview | kitty or sixel | picture support in the TUI first |
| Y29 image tool | the chat model makes a picture and judges it | C15, and quota for a live check |
| Y39.1 one parser | `lib/planner/protocol.js` and the chat-bridge still parse with their own code | nothing |
| Y37 UX rework | per-key breakdown, next model, token ledger, quota calendar | your answers, `doc/02_UX-REWORK.md` section 5 |
| Y23.3 picture edit | one live edit and one masked edit | gateway quota, ask first |
| Y1, Y11 audio | audio probe, capability flag per route | quota, gateway change |
| Y13 model sweep | the remaining models | quota |
| Y3 Bun port | 8 steps, `doc/port-to-bun.md` | your decision; left out of this batch |
| Y6 GitHub repo | create and push | your decision; left out of this batch |
