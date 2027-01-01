# Web planner: a planner model steers executor models (design, 2026-12-25)

Status: **design, nothing built.** Input: `web-planner-requirements.txt` (the user's requirements, amendments merged
in) and `~/Desktop/txt/handoff-prompt.txt`.

Marks: **[D]** decided by the user, **[P]** proposed here, **[O]** open (see "Open questions").

## Reply format: structured text (decided 2027-01-01, Y48)

A planner or reviewer reply holds its action as lines in one ```` ```text ```` block, not as JSON: it reads well in
the web chat, and shell commands and code need no escaping. `lib/planner/reply-text.js` turns the block into the
same object the JSON gave; JSON is still read, since primed chats go on sending it.

| Lines | Means |
|---|---|
| `READ: grep regex in dir/`, `READ: file a.js 10-60`, `READ: outline a.js`, `READ: list lib/` | looks, one per line |
| `READ: condense NOTES.md 2000 about the file format` | shortened by the worker |
| `TASK: goal`, then `files:`, `create:`, `anchor:`, `check:`, `notes:` | one task; several `TASK:` are a list |
| `REDO: goal`, same fields | the task, corrected |
| `ACCEPT` | the report is accepted |
| `DONE: what was achieved` | goes on to the following lines |
| `PROBE: goal` (`files:`), `EXPLORE: question` | worker looks, changes nothing |
| `ASK: question`, then `plan: label \| goal`, `handoff: label`, `none: label` | reviewer's follow-up |
| `PLAN: goal`, context lines | reviewer hands over to a planner round |
| `HANDOFF: name`, then `TASK:` blocks | reviewer hands over task files |
| `AGENT: role=reviewer monitor=on` | reviewer reconfigures itself |

- A keyword is upper case at the start of a line; everything after `notes:` (or the first line that is no field)
  belongs to that task up to the next `TASK:`.
- Without a code block the reply must start with a keyword; prose that mentions one runs nothing.
- Edits (`PATCH_FILE:`/`WRITE_FILE:`), the verdict (`VERDICT:`) and `LAP n:` keep their own formats.

## Decided 2026-12-25

- the planner is a sub-agent of the phalanx session, `agent-N` in the status pane, talked to (also by hand) until
  explicitly closed. Manual file/clipboard use has no agent
- another, manually started phalanx session may stand in as an `agent-N`
- the executor is the **primary model** of the session
- read-only recon runs without asking
- commit on a branch when the check passes; never push by itself
- reports to the planner on problems and completion, not every round
- the executor's conversation is saved and cleared before each task; guided mode asks
- the session owns the conversation; phalanx and chat-bridge find the same web chat again when planning resumes,
  using the sites' chat lists (rename, pin)
- a web chat is **never re-seeded**: if it cannot be found and built upon, planning is started over, explicitly
- turns on the web page that phalanx has not seen are read in; guided mode asks first
- every chat-bridge failure is clear and reported to phalanx
- several model endpoints and providers in one session; naming `bridge:SITE` starts the bridge when needed

## Words

The amendments call both the primed and the monitored model "target model"; here they are two roles.

| Word | Meaning |
|---|---|
| planner | gets the handoff, recons, writes task prompts, judges reports. Web chat, ollama or freellm |
| executor | does one task with tools: the primary model of the session (nemotron, agnes, qwen, deepseek) |
| kept agent | a sub-agent with its context that stays alive and is saved until closed, whatever its provider |
| step | one thing the planner wants done: a recon command, a tool call or a task file |
| loop | the state of one planning job in one project |

## The loop [D]

1. **prime** the planner with the handoff
2. **goals**: requirements for a task
3. **recon**: it asks, phalanx runs, results go back, repeated
4. **tasks**: one or more prompts (one file per task, or a multi task plan)
5. **run and report**: the executor works; the planner hears how it goes and advises
6. **learn**: it keeps what steers this executor model and what it cannot do. Repeat from 2.

This is the planner / worker / reviewer loop of `19_TANDEM-TRIAD.md` with the planner and reviewer in one kept
agent. **[P]** Extend `/tandem`; do not build a second loop.

Three of the tandem decisions are touched:

- **one tool caller** (doc/19): the planner never changes the project. Its recon steps are read-only, run by the
  harness, and none runs while the executor is working **[P]**
- **small first message** [D]: the file list is the root's files and a count per directory, of tracked files
  only (untracked ones are one number), at most 4000 characters; the `» Goal` header is its first 80. A long
  first message costs the site's quota and buries the goal; the planner has `list` for the names.
- **calls are keyed `read`** [D]: `{"read": "grep", …}`, and the message says the chat has no tools. A site with
  tools of its own answered `{"tool": "file"}` with "Tool file does not exists". `tool` is still accepted.
- **accept with blocks** [D]: `{"accept": true}` beside WRITE_FILE/PATCH_FILE blocks counts as the patch; a
  task report asks for the accept and the planner's next file comes in the same reply. An unusable reply is
  answered with "nothing of it was done" and both forms, so file blocks are sent again, not dropped.
- **ignored files** [D]: recon lists what git does not ignore. A path the goal names (with a `/` or `@`) is
  readable too, a directory with its files (at most 200), secrets and never-send names excepted. Reason: task
  files often live in an ignored directory.
- **fresh worker per bounded prompt** (decision 4): `/tandem run` does this; `/task run` runs in the primary's own
  conversation, so a loop task saves and clears it first **[D]** (guided asks)
- **reviewer looks at every round** (2026-12-24): not for this planner **[D]**, see "Run and report"

| Already there | Used for |
|---|---|
| `lib/agent/bounded-prompt.js` | task validation (files, stop condition, cap) |
| `lib/agent/watch.js` | every-round checks without a model: repeat, token cap, error streak, write outside the task |
| `lib/agent/critique.js`, `hallucination.js` | the facts of a report |
| `lib/agent/lessons.js` | per executor model lessons |
| `/task run FILE check=CMD`, `/ledger` | run one file, `.done` only when the check passes |
| `BackgroundAgents`, `/agents`, the sub-agents block of the status pane | where `agent-N` lives |
| `--listen`, `--name`, control socket, `phalanx-ctl` | the peer backend |
| chat-bridge `serve` | web chats as an OpenAI endpoint, tool calls emulated |

## Kept agent (the core) [D need, P shape]

Today `spawn_agent` runs a fresh conversation, returns its last text and destroys the client. A kept agent is an
`agent-N` with one of two backends. **Exactly one place owns the conversation**, which answers where the context
lives:

| Backend | Context lives | `agent-N` here holds | Close means |
|---|---|---|---|
| `local` (default) | in this session: its own client and message list, saved to `sessions/<key>/agents/` | everything. A web chat is the site's copy | drop the client; messages kept on disk |
| `peer:NAME` | in the other phalanx session, its own `session.json` | the name and state, **never a copy of the transcript** | detach; that session goes on |

Loop state, gates and lessons always stay with the owning session, whichever the backend.

### What the sub-agent infrastructure lacks

`BackgroundAgents` knows `running` and `done`. A kept agent needs:

- a state `idle` that `running()` and `waitAny()` ignore, else the primary's tool loop waits for it forever
- its replies go to the loop (and the pane), **not** through `deliverBackground()`, which would push planner text
  into the executor's conversation
- `/stop`, `stopAll()` and Esc on the primary do not close it, and do not abort its turn (an aborted web turn loses
  the chat)
- ids and the counter restored after `/restart`; a turn that was in flight comes back as `interrupted`, not repeated
- pinned in the status pane (which shows the newest 5), with backend, model, state, turns
- `/agents open ID` (its conversation), `/agents send ID TEXT`, `/agents close ID`; manual lines and loop messages go
  through one queue, so they never interleave within a turn

`spawn_agent` stays one-shot; `keep: true` makes its agent stay.

### Per agent settings

- own provider and model (designator `[PROVIDER/]MODEL`), no failover, no auto-compact for a web one: options of the
  agent, not of the session
- the system prompt is stored and replayed word for word
- an `x-session-id` of its own (`<session>-agent-N`), else the bridge cannot tell planner from primary
- tools: read-only set only, plus writing task files

**Main new work:** a second client in one process. Sub-agents today use the primary's endpoint, or Ollama, or Gemini
when the primary is Gemini; a chat-bridge planner beside a freellm primary needs its own endpoint and bridge.

### Peer backend

- turns go over the control socket; the reply is taken from the `answer` text events, not from the cleaned terminal
  output `askPeer` returns today (heredocs could be damaged)
- the peer has its own tools and approvals, so it runs `/mode plan` or without tools and answers in the text
  transport: otherwise "the planner changes nothing" is not true
- its approval prompts are answered there, or with `phalanx-ctl reply`
- same machine only (a Unix socket)

### The web chat is bound, never replayed [D need, P shape]

**Today chat-bridge always starts a new chat** after a restart, and may within a run:

- it only compares a request with the histories of open tabs, held in memory; no match means `newChat()`
- the bridge phalanx starts itself ends with every `/restart`
- within a run, any change to an earlier non-tool message (system prompt included) misses (not verified as the cause)
- recorded chats are never reopened; `chats.js` (list, select, rename, delete) is not used by `serve`, which only
  renames. The 18 records on this machine have no id or title, so live naming is not shown to work

So a kept web agent saves **site, chat URL/id, designator and its messages**, and the bridge gets a binding:

1. **bind**: the first reply returns chat id and URL; later requests name it
2. **find**: open the URL (the user may rename chats); else the designator or title in the sidebar (qwen's entries
   have no address)
3. **verify**: the last reply on the page equals the last saved one; then only the new turn is typed
4. **otherwise stop**: a bound request never falls back to `newChat()` and never replays a transcript. After an
   error or abort: reopen, verify, and read a reply that already arrived instead of typing the prompt again

| Found | Then |
|---|---|
| same last reply | continue |
| page has more turns (typed by hand, or a reply after a crash) | read them into the conversation; guided asks [D] |
| logged out, other account, cooldown, sidebar not loaded | pause: unreachable is not gone |
| deleted, full, or does not match | say so and offer **start over** |

**Start over** [D] is explicit: a new chat, a new handoff, new recon. Old recon notes and tasks not yet run are
dropped, since project state and anchors may be stale. Executor lessons stay: they are about the model. On a
successful resume **[P]** the planner is told which files changed since its last turn.

Also: a pinned site (never `auto`), a tab reserved per `x-session-id`.

### Failures the bridge reports [D need, shape: built in chat-bridge]

Final names from `qjs-lws-2` (2026-12-25). OpenAI error body, with `error.code`, `error.phase` (`browser|login|find|verify|send|reply`), `error.prompt_sent`
(true: send the same turn on the same chat again;
the bridge only reads. A refused prompt (not accepted, rate
limit, login) is false and is typed again), `error.param`, `error.retry_after` where known and `error.chat` `{id, url}` or null.

| code | status | means | phalanx does |
|---|---|---|---|
| `browser_unreachable` | 503 | nothing answers on the CDP port (9222) | start the browser if configured, else pause and say how |
| `login_required` (exists) | 401 | login page, or the login failed | pause; you log in |
| `page_changed` | 502 | input or reply element not found | pause; the site entry is outdated |
| `chat_not_found` | 404 | the bound chat is not at its URL or in the loaded sidebar | pause; offer start over |
| `chat_mismatch` | 409 | found, but its last reply differs from the saved one | offer start over |
| `chat_ahead` | 409 | found, with newer turns; `error.turns` is `[{role, content}]` | guided asks, then resend with the chat's last reply as the request's last reply |
| `context_length_exceeded` (exists) | 400 | the chat is full | offer start over |
| `rate_limit_exceeded` (exists) | 429 | quota | pause until the reset |
| `reply_timeout`, `reply_truncated` | 504, 502 | no reply, or a cut off one (`truncated`: bound requests) | read again, never retype |
| `invalid_chat` | 400 | unusable header value, a foreign URL, or the header with `auto` | bug: report it |
| `attachments_not_supported` (exists) | 400 | the site takes no attachments | send text only |
| `bridge_error` | 502 | anything else in the bridge | pause and show the message |

`prompt_not_accepted` (502), `paid_site_blocked` and `payment_page_reached` (402) stay as they are. A failed rename or pin does
not fail the request: it is reported as `x-chat-bridge-warning`. Nothing is swallowed. A request names its chat with
`x-chat-bridge-chat: ID|URL|new`; the answer carries `x-chat-bridge-chat-id` and `-url`. A named chat never falls
back to another one. Requests without the header behave as today, so other clients are unaffected.

- a streamed reply also carries `chat_bridge: {chat: {id, url}, warning}` in its last data chunk: read the address
  there, it may not exist yet when the headers go out
- the new turn is all messages after the last assistant message of the request; verification is against that
  message, not against a copy kept by the bridge
- aborting a bound request does not stop the site
- the header with model `auto` is refused
- a `conv_` id is accepted as the header value

The header also takes a `cb-…` designator.

Built and uncommitted there, not checked here. Live sites as reported:

| Site | bind, continue | user turns read | rename |
|---|---|---|---|
| deepseek, gemini | yes | yes | yes |
| chatgpt, mistral | yes | yes | no |
| qwen | yes | yes | no (sidebar entries have no address) |
| kimi, duck, deepai | untested | | |

Pin is tested on the fake site only. **Before phalanx can use it**: the installed `/usr/local/bin/chat-bridge` is the
old one until reinstalled (or set `CHAT_BRIDGE` to the checkout). `CMakeLists.txt` there now installs `chats.js`.

### Listing the recorded chats [D filter]

`GET /v1/chats?model=SITE` lists the recorded chats of one model (`id`, `model`, `title`, `url`, `created`,
`session`, `conversation`, `renamed`); without the filter, or with `auto*`, all. It knows only what the bridge recorded, not later changes on the site.

**Conversations API [D use, P shape].** The cached records can be served in OpenAI's shape: `conv_…` id,
`metadata` with model, title and URL; create, retrieve, update (rename) and delete under `/v1/conversations`.
That API has no call to list conversations, so listing stays `/v1/chats`. The cache is the bridge's (it owns the
URL and the sidebar); a phalanx session saves the id and its own messages. Items (`/items`) come from turns the
bridge typed or read. Pin is `metadata.pinned` `"true"`/`"false"`; POST refuses items. **[P]** delete drops the cached record only, not the chat on the site. Handed to `qjs-lws-2`,
after the filter.

**Hand-made chats** (added in chat-bridge 2026-12-25, uncommitted there, not checked here):

- `GET /v1/conversations/{id}[/items]` takes `conv_…`, `cb-…` or the site's own chat id (unrecorded: add `?model=`)
- `POST /v1/conversations` with `metadata.url` takes a chat on by its address
- items are read from the page, hand-typed turns included, unless `after` is given; `x-chat-bridge-warning` if
  incomplete or from the cache
- to continue: send the items as messages plus the new turn, with `x-chat-bridge-chat`
- reading is slow (200 s for 54 deepseek turns): phalanx needs a 300 s timeout for it

### Sidebar support per site [D need]

For every site that has it: **list, open, rename, pin**. Pin is new (`chats.js` has none); a pinned chat also stays
in the part of the sidebar that is loaded. `gemini` has no rename entry in the site table although the site has it.
Menus of the live sites are unverified, so `/v1/check` gets a chats stage per site, and the bridge says what failed
instead of swallowing it as today. **[P]** an existing chat can be bound by title or URL; its earlier turns are read
from the page.

Local and freellm planners have no page to lose: their saved messages are the chat, and compaction is allowed.

## Several endpoints in one session [D]

Today a session has one provider: `opts.provider`, one client setup, delegate records filtered by its prefix. New:
a registry of **endpoints**, each with its own URL, key and client options. Primary, standby, explore, delegate and
kept agent each hold *endpoint + model*.

**Names [P]:** `ENDPOINT:` in front of a designator of `15_DESIGNATORS.md`, read as such only for known endpoint
names (`bridge`, `ollama`, `freellm`, `openai`, `gemini`), so `qwen3:4b`, `key:` and `auto:` keep their meaning.

| Command | Does |
|---|---|
| `/model explore bridge:deepseek`, `bridge:*` | probes those sites and rates them |
| `/standby bridge:deepseek` | keeps it as the standby |
| `/delegate add bridge:deepseek` | offers it as a sub-agent |
| kept agent with `bridge:deepseek` | the web planner |

- **start on demand**: use a running bridge, else start one. **[P]** one bridge per browser, shared by all sessions
  and outliving `/restart`: two would fight over tabs and overwrite each other's `chats.json`
- **browser**: started by a configured command with a logged-in profile when none listens on the debug port; a
  running browser is never killed or restarted. To check: recent Chrome versions may refuse the debug port on the
  default profile
- **quota**: every probe is a real web message and may leave a chat behind. `bridge:*` skips metered and logged-out
  sites; a bridge standby relies on `/v1/providers` health, not repeated probes

## Two transports, one step [D both, P shape]

| Transport | When | Planner writes |
|---|---|---|
| text | manual chat, models that fail tool emulation | ```bash blocks, `cat >task-N-slug.txt <<'EOF'` |
| tool calls | models that follow them: native, or chat-bridge emulation (deepseek, qwen, gemini, kimi, mistral) [D: preferred when it works] | `list_directory`, `run_command`, `read_file`, `write_file` |

Both become the same **step** `{ kind: recon|call|task, id, command or call, status, result }` and pass the same
approval rules. Phalanx never pipes a reply into a shell.

Parsing the text transport:

- a heredoc without its terminator line is rejected whole and asked for again (cut-off reply, or the reply was read
  before the page finished: the bridge calls a reply done after 2.5 s without change; **[P]** raise `--idle` for
  planners)
- a `write_file` or heredoc from a planner writes **task files and design docs only**, never source
- recon is **one simple command per line**, run without a shell; phalanx adds the `=== name ===` markers. The current
  handoff asks for `set -x`, echo markers and `| xclip`, which run by phalanx would clobber the clipboard, return
  nothing and put nearly every block on "ask". **[P]** the handoff is a base text plus a transport part ("manual",
  "phalanx text", "phalanx tools"). Its first code block is never closed; to fix there

### Task file header [P]

The planner writes free text; `/task run`, the validator and the watch need fields. A task file starts with:

```
id: task-3-slug
files: lib/a.js lib/b.js
create: tests/test-a.js
check: qjsm tests/test-a.js
depends: task-2-slug
```

then a blank line and the text. It maps onto the spec of `bounded-prompt.js`. A file without a valid header goes back
to the planner. The check is a command from the planner, so it is approved like any other.

## Results out [D]

Answer to the amendments' question: what goes to an OpenAI endpoint is **not NDJSON**. A request is one JSON body,
results are messages with `role: "tool"` and `tool_call_id`, after the assistant message holding `tool_calls`
(arguments as a JSON string). A streamed *reply* is SSE (`data:` lines, `[DONE]`). NDJSON is Ollama's native stream.

Built 2026-12-30: `/export tools [N] [as=text|openai] [-|clip|FILE]` (the positional destination of `/export`; `to=ID`
already means an agent).

| `as=` | Gives |
|---|---|
| `text` (default) | `=== run_command grep -n foo lib/a.js ===` then the output; for a web chat by hand |
| `openai` | the `messages` array: each assistant `tool_calls` message with its results (a result alone is invalid) |

Not built: `as=chat` (what chat-bridge types, the fenced call and `[tool result]` blocks).

Without N it is every call since the last user message. Results are taken as the model got them,
cut ones say so.

## Handoff mode [D]

`/handoff` already has the model write a document for another assistant and offers clipboard or file. A planner
handoff is different: rules first, then this project. Built 2026-12-30: `/handoff for=planner [out=clip|FILE|-]
[GOALS]` = rules + the project's short file list + goals + lessons for the worker model + the first recon request.
No model call, so it also works with no model at all. `key=value`, so free text keeps its meaning; `out=` because
`to=ID` means an agent.

Rules: `~/.config/phalanx/planner-handoff.md` if present, else built in. No `transport=` yet: the text and tool
transports are what `/agent` primes its own chats with; this document is for the manual one.

## Control levels [D range, P shape]

Not one mode but a gate per step, each `ask` or `auto`:

| Gate | manual | guided (default) | auto |
|---|---|---|---|
| run a read-only recon step | you paste and run | runs [D] | runs [D] |
| any other command | you | ask | refused |
| send results to the planner | you paste | auto after secret scan | auto |
| accept task files | you save | ask, list shown | auto if valid |
| start a task on the primary model | you run `/task run` | ask | auto, one at a time |
| act on advice (nudge, interrupt) | you | ask | auto |
| commit (on a branch, check passed) | you | ask | auto [D] |
| push | you | ask | never [D] |

**manual needs no bridge**: handoff to clipboard, `/plan-take` reads a pasted reply and lists its steps, `/export
tools` gets the answers back. `/gates` shows and sets them. The handoff's "commit and push" line in every task has to
follow the gates, not the planner.

Decided 2027-01-01 (`/plan-take`): `/plan-take [FILE]`, without FILE the clipboard, or the reply pasted after the
command. It only lists: the reply's kind, its steps (calls, tasks, file blocks), a refused command, a block that
would not apply. Nothing runs and nothing is written; `/apply PASTE` is what runs a pasted reply.

## Run and report [D, P detail]

The planner is not sent every round **[D]**: web quota and context are small. The watch checks each round of the
primary's tool loop without a model, and a report goes out only on a trigger:

- a stop from the watch (repeat, token cap, error streak, write outside the task)
- reasoning past the model's threshold without a call (the handoff names healthy / warning / critical)
- check failed, or an anchor was missed
- task done
- you ask (`/report`)

A report is fixed text, short: task id, model, rounds, tokens, the calls since the last report (one line each), the
trigger, the check output tail. The reply is one line, as the watch already reads it: `NONE`, `NUDGE: x`, `AMEND: x`,
`INTERRUPT: x` (with a new prompt after it), at the end `ACCEPT` or `REDO: x`. No answer within the timeout is `NONE`;
a web planner takes longer than the watch's 30 s, so **[P]** the timeout is per planner and the executor goes on
meanwhile; advice that arrives after the run ended counts for the lesson only.

In manual mode `/report` puts the same text on the clipboard.

## Observer [D need, P shape]

By hand: screenshots of the running terminal go to the deepseek web chat, which reads trend, token use and
rumination from them, often says STOP and gives a short correction.

- **who**: the kept planner, in a second role that never executes. It works on any run, not only loop tasks
- **input**: a snapshot of what you see: status bar, status pane, clock and elapsed time, the last lines of the
  transcript. Text by default; an image only where the site takes attachments (`capabilities.vision`)
- **trend**: the snapshots go into one chat, so the planner compares them with the earlier ones
- **when**: every few minutes while the executor works, and only if something changed; also on your request.
  This adds a timed send to the triggered reports: "not every round" still holds, but quota is spent without a
  trigger, so the interval is a setting and it can be off
- **answer**: the one line form of "Run and report". `INTERRUPT: x` shows the correction with **send now** or
  **skip**, no editing. Send does what paste and `/queue flush` do. **[P]** the full auto gate sends it itself
- **late advice**: the choice names the age of the snapshot; if the run ended meanwhile, it is not sent

The observer may judge better than the executor's harness can because it does not run the task and gets little
input. Why the web chat beats the same model over freellm or chat-bridge: most likely **harness overhead**
(your assessment, not tested). So **[P]** the observer is sent with no tool definitions and a minimal system
prompt, whatever the provider.

## Learning [D]

- after each task the planner gives at most one lesson; `/task` outcome, rounds and failure class are recorded as now
- lessons are kept by phalanx per executor model (`lessonStore`), not only in the web chat, and go into every new
  handoff. It keeps 10 today: enough to start, **[P]** split into "how to steer" and "cannot do"
- the executor changes only when you change the primary model; lessons are filed under the model that really ran
  (the primary can fail over)
- **[P]** planners get lessons too (cuts replies off, ignores the file format): kept per planner model

## Loop state [P]

`~/.cache/phalanx/loops/<project>/`: `loop.json` (goals, planner session and site, gates, round, counters), `steps.jsonl`,
`reports.jsonl`. `loop.json` names the `agent-N`. Task files stay in the project root as today. One file is the truth, so a `/restart`, crash or a
reboot goes on at the last finished step; a step that was running is asked about, never run twice by itself.

States: `priming → recon → planned → running → judging → done`, plus `paused` with the reason.

## Things not yet asked for, with a default [P]

| Risk | Default |
|---|---|
| a web reply is untrusted text (and may quote a hostile file or page) | recon is parsed to argv and run without a shell, with allowed **flags** per command (`grep rg ls cat head tail wc find git log/status/diff`; not `find -exec/-delete/-fprint*`, `rg --pre`, `git diff --output/--ext-diff`; no `sed`, use `read_file` ranges). `;`, `&`, `&&`, `\|\|`, pipes, redirection, `$()`, backticks, process substitution and line breaks are refused. Else: guided asks, auto refuses with the reason and pauses after 3 refusals |
| secrets leave the machine to a web site | paths deny list (`.env*`, keys, `~/.ssh`, `~/.claude`, `~/.config`), scan output for key shapes, stop and ask on a hit; recon stays inside the project |
| output too large for the chat | cut to head and tail with a note saying what was left out; duck has a known limit (16000 chars), deepseek, qwen and gemini have none recorded: **[P]** 12000 per message until measured |
| files changed between recon and execution | record file hashes at plan time; recheck anchors before start, send misses back instead of running |
| you are using the primary yourself | a loop task starts only when it is idle; its conversation is saved and cleared first [D] |
| another session works in the same tree | one writer per tree (the delegate locks); a dirty file the task names pauses the loop |
| rate limit, login page, captcha | loop pauses with the reset time; never switches planner by itself |
| loop runs away | caps: recon rounds 8, tasks 8, fails in a row 3 (as `/tandem run`), reports per task 5; Esc always stops |
| task depends on an earlier one | tasks run in order; a failed one stops the ones that name it |
| undo | each task starts from a recorded commit or diff snapshot, offered on `REDO` |
| what was sent where | every message to the planner is in `session.log`; `/export` shows it |
| site terms | automated use of web chats may break them, and pages change: the manual path stays first class |
| testing | chat-bridge's fake site plus a scripted planner endpoint; no live quota in tests |

## The /monitor command [D]

`/monitor [MODEL | agent-N] [off] [show|ask|auto] [turn|rounds:N] [replies] [tools]`

Plain words instead of the `monitor=` options. The argument names the agent that monitors; the main model
is the only thing watched, so it is not named.

- MODEL opens a monitoring planner; a model an open agent already uses means that agent.
- No target: the only open agent. No argument at all: who monitors and how.
- A word left out leaves that setting as it is (a new agent: show, turn, replies and tools).
- Naming `replies` and/or `tools` sends only what is named.
- Runs at once, also while a planner works. `/agent monitor` and `monitor=` stay.
- Size caps in characters: `replies=N` (4000), `tools=N` (a call's arguments, 200), `results=N` (800),
  `reasoning=N` (0: not sent). A size changes only that limit; `reasoning=0` drops reasoning again. As
  options: `monitor-reply-max=`, `monitor-args-max=`, `monitor-result-max=`, `monitor-reasoning-max=`.
- Open: `fail` and `stop` triggers, an `edits` channel.

`role=` and `system=` of an agent make its system prompt: the role's text, then the system text. Each is
text (quoted when it has spaces) or `@FILE`; `role=` also takes a preset name (no text of its own) or a
`*.md` path. A file is read from the project root, is refused when `.phalanx-never-send` names it, and is
redacted like any message. The report's own instruction stays. A web chat gets the prompt only with the
first message of a chat. `/monitor` takes both words.

## Build order [P]

Each step is useful alone.

1. `/export tools`, `/handoff for=planner` and the observer snapshot to clipboard (manual loop, no agent, no bridge)
2. take a pasted or received reply: steps, heredoc check, task header, recon rules, `/plan-take`
3. endpoint registry: several providers in a session, `ENDPOINT:MODEL`, bridge on demand
4. kept agent, `local` backend with ollama/freellm: `idle` state, pane, `/agents open|send|close`, save and restore
5. web planner: chat binding in the bridge (reopen, verify, continue or fail, saved history), reserved tab; find out
   why naming records nothing
6. the loop: tasks to the primary, triggered reports, the timed observer, advice, lessons (extends `tandem-loop.js`)
7. pin and bind-existing-chat; `peer:` backend
8. gates to full auto

## Open questions

| # | Question | Recommendation |
|---|---|---|
| 1 | one loop per project, or several (one per goal)? | one, goals queued in it |
| 2 | may the planner write design docs besides task files? | yes, `doc/*.md` only, shown before writing |
| 3 | multi task plan in one file or one file per task? | accept both, split into files on arrival |
| 4 | does the handoff prompt stay your file outside the repo? | yes, path in config; phalanx adds only the transport part and facts |
| 5 | is harness overhead why the web chat judges better (likely, untested)? | give both the same snapshot, the phalanx one in a fresh chat with no tools and a minimal system prompt |
| 6 | observer interval, and what happens to a STOP when you are away? | start with 3 minutes; only show it until full auto |

## Missed replies: read them back from the chat (decided 2026-12-30, K9)

A reply can reach the web chat without reaching phalanx (disconnect, restart, cut answer), and its tool calls are
then never run. chat-bridge journals each chat and serves `GET /v1/conversations/{id}/watch?after=c_N`.

- phalanx keeps `{ conversation: cursor }`; on opening a planner on a chat, the replies after the cursor that no
  user turn follows and that ask for something are the missed ones; the user is asked to resume them
  (`doc/38_AGENT-SYNC.md`). `/agent replay ID [N]` takes the chat's last N by hand.
- a missed reply goes through the planner loop as if it had just arrived: the same parser, confirmations and
  permissions. Manual mode asks, auto runs. Nothing about it is sent to the chat again.
- several are handled in order, their results go to the planner in one message.
- a turn with `complete: false` is never run; the cursor moves past it, and chat-bridge sends a reply that grew
  later again as a new turn (`replaces`). The flag `truncated` marks a cut prompt, not a cut reply.
- the cursor moves only after a turn was handled, so a crash gives it again (at least once).
- an expired cursor (410) is reported; phalanx goes on from the current one and runs nothing by itself.
- cursors are per chat, not per session: `~/.config/phalanx/planner/cursors.json`, with the chat each session
  name last had on a site. A completion's `chat_bridge.turns.cursor` is kept once its reply was handled.
- watch is asked with `scroll=0`, the user looks at the tab; `behind: true` is said. `items`, used for "are the
  rules in the chat", scrolls as it needs: a partial history would send the rules twice.

## The planner's rules are sent to a chat once (decided 2026-12-30, K9)

A planner opened again on a chat (new session, restart, `chat=URL`) must not send its rules a second time.

- the chat's own history says it: a user turn holding the first sentence of the rules, read through chat-bridge
  (`.../items`). No local record, so it holds across sessions and machines.
- found: the next goal or `/agent say` goes alone, as `NEXT GOAL`. Not found, or the history cannot be read: the
  rules and the goal go in one message, as before.

## A cut reply runs nothing (K10.1, decided 2026-12-30)

- cut means `chat_bridge.complete: false` or `finish_reason: "length"` on a completion, `complete: false` on a turn.
- no block of it runs, whole ones included: the planner is told it was cut and to send it again, shorter. The
  fourth unusable reply in a row ends the run, as for one that cannot be read.
- the planner keeps one parser for live and read-back replies; a completion has no `blocks` to take instead.

## Notices and limits of chat-bridge (K10.5, K10.6, decided 2026-12-30)

- `chat_bridge.sent.truncated`: the reply is dropped, the message is cut to `read_chars` and sent once more.
- `chat_bridge.model` and the turn flag `model_switched` are said, nothing else changes.
- `GET /v1/limits?model=SITE` at open: a learned or site `max_chars` sets the message size unless `max-chars=` was
  given (a message may take twice `max-chars`), a `start` value is ignored; `blocked` is said.

## chat-bridge refusals (K10.4, decided 2026-12-30)

| `error.code` | what the planner does |
|---|---|
| `too_fast` | waits `retry_after` seconds (300 at most), up to 5 times |
| `rate_limit_exceeded` with `reset_at` | waits only when the reset is within 300 s, else stops and says when it is |
| `verification_required` | stops and says to solve it in the bridge browser tab |
| `context_length_exceeded` with `max_chars` | cuts the message to it and sends once more; later messages stay under it |
