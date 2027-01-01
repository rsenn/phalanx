# phalanx manual

Every feature, option and command. Short introduction and installation: [README.md](../README.md).

A small Claude-Code-style REPL for chatting with a local [Ollama](https://ollama.com)
model (`--provider ollama`) about the files in your project. By default it
talks to a local freellmapi gateway
(`--provider freellm`, model `auto`). It also
works against Gemini, any OpenAI-compatible endpoint, and - through
`examples/chat-bridge` - the free chat websites (DeepSeek, Mistral, Qwen, ...)
driven in your own browser (`--provider bridge`).

- **Dedicated HTTP client.** `lib/clients/ollama-client.js` talks to Ollama's
  `/api/chat` endpoint directly through the `httpClient` protocol adapter
  (`lib/lws/protocols.js`) - the same building block `fetch()` uses - with
  its own `LWSContext`. Each prompt opens its own fresh connection rather
  than reusing one across turns - see BUGS:
  h1-late-queued-pipeline-never-promoted for why.
- **Token streaming (the default; `--no-stream` turns it off).** Ollama's own HTTP API streams
  newline-delimited JSON when asked (`stream: true`) over that same
  connection - no child process or second connection needed. `chatStream()`
  reads the response body (a real `ReadableStream`) incrementally via
  `getReader()` and prints each token as it arrives.
- **File/glob/directory detection.** Type a path or glob straight into
  your prompt ("fix the bug in `src/foo.js`", "review `*.md`", or
  `src/**.ts` to recurse a whole tree for one extension) and it's read off
  disk and attached automatically (`lib/project/file-refs.js`, `lib/match.js`) -
  no special `@file` syntax needed. A directory reference ending in `/`
  (`src/`) attaches up to `MAX_DIR_FILES` (4) of its source files instead
  of failing to resolve - top-level files first, then newest-first within
  each depth, not just "whatever's newest anywhere in the tree" (which
  tended to pick every result from one deeply-nested subdirectory).
  Attaching is limited, and the limits follow the model's context window (about 8% of it: 8 KB and 2 files at 16k,
  30 KB and 7 files at 128k, 64 KB and 12 files at the top): a glob that matches more files than that allows
  attaches nothing (it is named once, with its count), a bare wildcard (`*`, `**`, `./*`, `src/*`) is not a glob at all, literal paths are attached before a glob's matches and a
  directory's picks, a glob inside double-quoted prose ("all *.js files are wrong") attaches nothing, and the rest is named with size and lines. `/attach PATH` sends an image or audio file with the next prompt; `/model list +img` (or `+aud`) lists the models that take one, `/model caps` shows every capability. `/noattach` turns the attaching off for the session (`/noattach off` resumes); a leading `!` stays the shell turn. See `doc/17_ARCHITECTURE.md`, "Attaching files named in a prompt".
  Referencing one specific file also has its direct local imports/
  `#include`s extracted (`lib/project/imports.js`, a regex-based parser +
  `os.readdir()`-backed resolver) and named - not attached - in a note
  after its content, so the model can `READ:` whichever of them it
  actually turns out to need instead of every reference dragging its
  whole dependency chain along unasked.
- **File exchange tracking.** Every file attached (project -> model) and
  every file the model writes back (model -> project) is recorded for the
  session (`lib/project/file-exchange.js`); `/files` dumps the full history. A
  written file that already existed gets diffed against its previous
  content first, and the diff is saved to `diffs/NNN-name.diff` in the session's cache directory (below) -
  reviewable, and revertible with `patch -R < that-file`.
- **File output.** When you ask the model to create or modify a file, it's
  instructed (via the system prompt in `repl.js`) to reply with a
  `File: path` line followed by a fenced code block. Every such block in
  a reply is parsed out and written into your project tree automatically
  (`lib/project/file-blocks.js`), and printed as `modified: path`. Any OTHER
  fenced code block in a reply - one without a `File:` label - is saved
  too, as `<model>-output-N.ext` (extension guessed from the block's
  language tag, `lib/project/sent-files.js` tracks the numbering across a run so
  it never collides with a previous run's output files) - nothing the
  model writes is silently dropped just because it skipped the
  convention. The system prompt asks it to suggest a real filename for
  every snippet it writes (even a quick example), so the auto-numbered
  fallback is mostly a safety net rather than the common case.
- **Project awareness (native tool calls).** The model has tools
  (`lib/agent/tool-requests.js`: `list_directory`, `read_file`, `grep`, `edit_file`,
  `write_file`, `run_command`, ...) and is told to use them proactively, as soon as it
  is unsure about something, rather than guessing: grep the codebase, test a change
  (including a quick `qjsm -e '<code>'` one-liner to check a JS/C-binding API call
  actually works before writing it into a file), drive `git`. Each round's tool calls are
  run and their results fed back as the next turn automatically (up to `--max-rounds`
  rounds per prompt, `runToolLoop` in `repl.js`) before the final answer is shown. A
  model that writes its calls as text instead (`qwen2.5-coder`) is understood too
  (`lib/clients/text-tool-calls.js`). `run_command` is never run silently in the default mode - you
  are shown the exact command and asked to approve it (`ChatREPL#confirm()`) before it
  executes; a declined command is reported back to the model as declined. `run_command` takes
  `timeout_seconds` (at most 600) and `background: true` (returns a pid and a log file under
  `~/.cache/phalanx/runs/`); a plain `grep -r` gets `timeout 15` and `| head -200` (`lib/agent/grep-guard.js`).
- **Automatic project scan at startup.** Before the first prompt, the
  REPL seeds the conversation with a shallow, top-level-only listing of
  the project root (filtered to `SOURCE_EXT`, `lib/project/file-refs.js`, and
  whatever `.gitignore` already excludes) plus the root `README.md` and
  `CMakeLists.txt` if present (`gatherProjectContext()`, `repl.js`) - the
  same way Claude Code reads project context up front instead of waiting
  to be asked. Deliberately shallow: a full recursive listing plus every
  README\* in the tree used to be seeded here, which ran to tens of KB
  before a single word had been exchanged; a top-level overview is enough
  to know the project's shape; `LIST:`/`READ:` reaches anything deeper.
  `/reset` clears conversation history but keeps this initial scan; `/clear`
  wipes it too, for a session with no scan at all.
- **Session persistence.** The conversation is saved to `session.json` in the session's cache directory
  (`lib/session/session-store.js`) after every turn and after `/reset`/`/clear`. If
  that file already exists at startup, the REPL resumes from it instead of
  running the automatic project scan again - kill and restart the REPL
  (same `--model` and project, or the same `--name`) and the conversation picks up
  where it left off. `/clear` (see above) is the way to discard a resumed
  session and start over.
- **Session identity and settings.** A session is `--name NAME`, else the project (its directory name and a
  hash of its path): the model is not part of it, so `/model` and a restart with another model keep the
  conversation. Two sessions running at once in one project need their own `--name`. Beside the conversation,
  `state.json` keeps the session's name, model, project, title and its settings (`mode`, `stream`, `think`,
  `temperature`, `numCtx`, `maxRounds`, `scan`, `verbose`, `fallbackModel`, the `/cd` root, skipped models), written
  whenever one changes; a plain start puts them back (the command line still wins, then `settings.json`) and says
  which ones. A session also keeps the directory it was started in (`startRoot`), every `/cd` it made (with
  the time) and the directory it is in now: a start without `--root` goes on there, whatever directory you start from,
  and falls back to an earlier directory of the session (then the start one) when the last is gone; `/cd` is a
  `CD: OLD -> NEW` line in `session.log`, and the browser shows `started in` and `moves`. `allowPaid` and the `--no-*`
  switches are never saved. `session.json` is written whole or not at
  all; an unreadable one is kept as `session.json.corrupt`.
- **Interrupting.** Esc while the harness works aborts the step that runs (the request, a wait, a tool) and the loop
  around it decides what comes next: a `/each` batch goes on with the next item. **Esc three times, or Ctrl-C twice, within 2 seconds
  stops the whole turn** (a first Ctrl-C aborts the running step; Ctrl-C never quits while a request runs): the running step is aborted, the prompt queue is cleared, and every loop of the turn ends
  (tool rounds, retries and waits, batch items, sub-agent turns); it says "stopped" and keeps its finished rounds.
- **Environment of a session.** The variables a run reads for its provider (`CEREBRAS_API_KEY` and `CEREBRAS_API_URL`
  for `--provider cerebras`, `OPENAI_*`, `GEMINI_API_KEY`, the `FREELLMAPI_*` ones) are recorded with the session, **values
  included**, in `env.json` of the session's cache directory, readable by you only (mode 0600). Nothing else carries
  them: `state.json` and the browser only have the names, and `session.log`, `/export` and the debug logs never get a
  value. A start from a shell that lacks one of them takes it from the record (the start note names it, masked: a
  variable that is set always wins). `/env` shows the record masked, `/env forget` deletes it. Keep in mind that the
  cache directory then holds your keys in plain text.
- **`/theme` (colour editor).** In the TUI `/theme` opens a full-screen editor for the palette: a list of the colours
  (swatch, name, hex, `*` when changed) and the rgb sliders of the highlighted one. Enter goes to the sliders (Up/Down
  channel, Left/Right 1, Shift 16, Home/End 0/255, Enter back), `r` resets a colour, `R` all, `s` saves
  `~/.config/phalanx/theme.json` (only the colours that differ from the defaults), `u` goes back to the saved
  state, `q` closes. On a terminal of 112 columns or more a sample screen sits right of the list, the cells of the
  highlighted colour underlined: click a cell (or `Tab`/`p`, arrows, Enter) to pick the colour that draws it; the
  wheel scrolls the list, a click on a slider row sets the channel. Every change shows at once in the whole TUI. `/theme list` prints the colours (a panel row with its `[mode]`, a `*` with the defaults when the colour or mode was changed), `/theme reset`
  puts the defaults back and saves. The group `panels` has one row per panel type (thinking, tool, request, error, warn,
  info and the eight net pane cards): `m` cycles it between a box with a border on the terminal background, a borderless
  panel on a background, and both (a box on a background); each side keeps its own colour, and in the last mode `b` switches
  the picker between the border colour and the background colour. Design in `doc/17_ARCHITECTURE.md`, "Theme editor" and "Theme editor: panel styles".
- **`/sessions` (session browser), `--sessions`.** In the TUI `/sessions` opens a full-screen browser: the saved
  sessions as a list that scrolls (the highlighted row has a background; `*` is this session, `●` one that runs in
  another process), and below it the details of the highlighted one (project, model, messages, size, last update,
  saved settings, title, the last prompt and reply). Up/Down j/k, PgUp/PgDn, Home/End move; **Enter or `l` loads** the
  session (this process restarts into it, the way `/restart` does, under the session's key as name; its own model and
  settings come back; the session you leave is already saved); **`i` inspects** it (the whole conversation in the
  pager); `q` goes back. The session that is open and one that another process runs cannot be loaded. `/sessions list`
  and `--sessions` print the list as a table instead. `/sessions prune [DAYS]` (and `--prune-sessions DAYS`) delete
  the ones unused for DAYS (30); running ones stay, nothing is deleted unasked.
- **`-r`, `--resume [ID]`** continues a saved session, by key or name, in the directory it was last in (`--root`
  wins). Without ID a "Resume session" list opens first: typing searches, Ctrl-A switches between this directory
  and all projects, Space previews, Enter resumes, Ctrl-R renames, Ctrl-D deletes, Esc closes. A session that
  runs in another process is refused.
- **QuickJS/qjs-modules awareness.** The system prompt points the model at
  `quickjs.h` (the QuickJS C API) and the qjs-modules JS built-ins
  (`fs`/`console`/`process`/`util`) by name rather than paraphrasing their
  API inline - mentioning either in a prompt attaches the real file
  (`lib/project/reference-files.js`), same as any project file, so the model reads
  the actual source instead of a summary of it. The sibling `qjs-*`
  native-module projects checked out next to this repo (`qjs-modules`,
  `qjs-ffi`, `qjs-net`, ...) are real prior art for how a binding is
  structured - `LIST:`/`READ:` can reach into any of them by directory
  name (e.g. `LIST: qjs-modules`, `READ: qjs-ffi/ffi.c`), not just this
  project.
- **Real line editing + persisted history + Tab-completion.**
  `lib/tui/chat-repl.js` drives the prompt loop through qjs-modules' built-in
  `REPL` (module `'repl'`) instead of a plain `std.in.getline()` loop -
  up/down arrow recalls previous prompts, `^R` reverse-searches them,
  history persists across runs (`~/.<scriptname>_history` by default,
  qjs-modules' convention, not this project's), and Tab completes
  filesystem paths (relative to `--root`) instead of the base REPL's
  default JS-identifier completion. Input is plain bright white, not the
  base REPL's live JS-syntax highlighting (meaningless for a chat prompt).
- **Session log.** Every prompt (with what was attached), reply, tool
  result, and file written is appended, timestamped, to `session.log` in
  the session's cache directory (`lib/session/session-log.js`) - independent of the
  terminal, and across runs (opened in append mode). This is a read-only
  transcript; `session.json` (see "Session persistence" above) is the
  actual resumable conversation state.
- **Thinking indicator.** A small animated spinner, drawn from the Unicode
  sextant characters, shows while waiting on the model (one cell at first;
  after 4 s it gets bored and crawls out as a snake, after 34 s it shows
  Conway's Game of Life; `/config set spinner` picks one pattern instead),
  replaced by the reply the moment the first token (or the whole
  non-streamed reply) arrives; a dim line like "Made it so in 3.2s"
  follows once a turn is fully done. Instead of "Thinking..." the spinner
  tells nerd jokes from Star Trek, Monkey Island, Discworld and the
  Indiana Jones games (`lib/tui/quips.js`), a new one every 4 seconds, picked
  by phase: "Hailing frequencies open" while sending, "Look behind you, a
  three-headed monkey!" while waiting, "Using the rubber chicken on the
  problem" while a tool runs. In the TUI the facts follow the joke. All three clients cap how long it can
  spin: `timeoutSecs` (15 minutes by default - see `DEFAULT_TIMEOUT_SECS`
  in `lib/clients/ollama-client.js`/`lib/clients/gemini-client.js`/`lib/clients/openai-client.js`)
  bounds both the initial wait for a reply to begin and, separately, any
  gap between chunks once a streamed reply is under way - a connection
  that goes silent past that window is force-closed and the turn fails
  with a clear error instead of leaving the spinner running forever.
- **Prompt.** The TUI prompt reads `◆ <provider/model> ❯❯`, the model in its
  strength colour. A spinner wider than one cell takes the model's place,
  two rows high; while it is one cell it stays in the rule above.
- **Spinner looks.** `/config set spinner NAME` picks the pattern: `snake`
  (default, the game on five cells; it avoids running along itself), `orbit`, `comet`, `twin`, `wave`,
  `scanner`, `bars`, `rain`, `sparkle`, `ball`, `helix`, `stripes`.
  `/config set spinnerColor NAME` picks its colour sweep: `rainbow`
  (default), `aurora`, `fire`, `ocean`, `matrix`, `pulse`, `none`. Both are
  used at once. `qjsm tools/spinner-demo.js` in the checkout animates them
  all. Colour shows in the TUI only, not in the raw or scrolled-back rule.

## Using `OllamaClient`/`GeminiClient`/`OpenAIClient` directly

`lib/clients/ollama-client.js`, `lib/clients/gemini-client.js` and `lib/clients/openai-client.js`
are all usable on their own from a `qjsm` REPL, independent of `repl.js`'s
own chat loop - handy for poking at a model manually, or for driving real
API-native tool/function calling, the way `repl.js`'s own tool loop uses it. See
`doc/17_ARCHITECTURE.md` section 8 for the message format; short version:

```js
import { OllamaClient } from './lib/clients/ollama-client.js';
// or: import { GeminiClient } from './lib/clients/gemini-client.js';
// or: import { OpenAIClient } from './lib/clients/openai-client.js';

const client = new OllamaClient({ model: 'qwen2.5-coder' });
const { content } = await client.chat([{ role: 'user', content: 'hi' }]);
console.log(content);
```

`chat()`/`chatStream()` accept a `tools: [{ name, description, parameters
}]` option (`parameters` a JSON Schema object) and return `{ content,
toolCalls? }` - `toolCalls` (`[{ id, name, args }]`) is present whenever the
model asks to call one. Feed the result back as a `{ role: 'tool', name,
content }` message to continue the exchange - same message shapes work
against any of the three clients. Section 8 of `doc/17_ARCHITECTURE.md` describes the call round trip.

For how the program is built (module map, turn lifecycle, failover, model
choice, TUI, persistence), see `doc/17_ARCHITECTURE.md`.

## Requirements

- `--provider freellm` (the default): a freellmapi gateway at
  `FREELLMAPI_URL` (else `http://localhost:3001/v1`), key in
  `FREELLMAPI_KEY`; the model is `auto` unless `--model` says otherwise.
- `--provider ollama`: a running Ollama server with a model pulled
  (`ollama pull MODEL`); without `--model` the first model `ollama list`
  shows is used, there is no built-in default model.
- `--provider gemini`: `GEMINI_API_KEY` exported in the environment (a
  free-tier key from https://aistudio.google.com/apikey works; a free key allows about
  20 generate requests per model per day, `gemini-3.5-flash` shares the bucket of `gemini-3.6-flash`,
  the pro models have limit 0, and the newest flash models answer slowly or with 503 "high demand";
  `GeminiClient` retries 429/5xx with backoff).
- `--provider openai`: `OPENAI_API_KEY` exported in the environment (a
  key from https://platform.openai.com/api-keys), or set `opts.apiKeyEnv`
  to use a different environment variable for other OpenAI-compatible
  providers (Mistral, Together, Groq, local servers, etc.).
- `--provider bridge`: a Chrome/Chromium started with
  `--remote-debugging-port=9222`, logged in to the chat sites you want to
  use; see [Using the chat sites (`--provider bridge`)](#using-the-chat-sites---provider-bridge).
- `lws.so` built (see the repo root's build instructions).

## Run

```sh
qjsm repl.js [--provider ollama|gemini|openai|freellm|bridge] [--model NAME] [--host localhost] [--port 11434] [--root .] [--no-stream] [-x [-x]] [--failsafe] [--no-tui]
        [--num-ctx N] [--think [MODE]] [--temperature T] [--max-rounds N] [--max-stale N] [--shell-ui PORT] [--token-budget N] [--yes]
```

(`qjsm`, not `qjs` - the REPL's service loop needs `os`/`std` available as
globals, which `qjsm` does by default; plain `qjs` needs `--std` for the
same effect.) Once installed (see the repo root's `CMakeLists.txt`), it's
just `phalanx [...]` from `bin/`; the library is in `<prefix>/lib/phalanx/`, `BUILD_ID`, `web/` and
`triage.js` in `<prefix>/share/phalanx/`.

`--root` is the project directory file references and writes are resolved
against - defaults to the current directory.

`--model list` prints the chat-capable models the API key can use (name,
token limits, display name) and exits with `--provider gemini`; with
`--provider ollama` it prints the output of `ollama list`; with
`--provider openai` and `--provider bridge` it lists the endpoint's
`/v1/models`.

`--num-ctx` (default 16384) is the context window asked of Ollama - its own
default is 4096 tokens, which the project scan plus a couple of attached
files already fills, and it then truncates silently (empty reply,
`done_reason: "length"`; the client now reports that as an error).
`--think [MODE]` (ollama only) sets the `think` field: `detect`
(default: true when `/api/show` lists the "thinking" capability, else
false; re-checked after `/model`), on, off, `auto` (field omitted, the
model's own default applies) or low|medium|high. A model that cannot
think rejects `on`. The reasoning text is not
shown, only the answer.
`--temperature` (default 0.2) keeps edits repeatable. `--max-rounds`
(default 40) caps tool-calling rounds per prompt. `--shell-ui PORT` serves a 3-pane page on `http://127.0.0.1:PORT/` for `shell_execute_harness` (reasoning, AST with the blocked commands marked, the run and its output; display only, you still answer y/n in the terminal). `--max-stale N`
(default 4, 0 = off) stops the loop earlier when N rounds in a row bring
nothing new (no file written, under 20% of the result lines unseen in this
prompt): the tools are withdrawn and the model answers from what it has.
`--token-budget N`
caps the prompt+completion tokens one run spends (default 1000000 for a
provider reached directly: cerebras, gemini, `openai:NAME`; 0 = no limit,
the default for ollama and the freellm gateway): the tool loop stops
before the request that would start over it, also for a `continue`, and
`/budget` shows or changes it. On a direct provider `--num-ctx` is also the
size the history is kept under (old tool results are elided, auto-compaction
at `--compact-at` percent of it). `--yes` runs `run_command` without asking.

## Using the chat sites (`--provider bridge`)

```sh
qjsm repl.js --provider bridge [--model deepseek] [--cdp-host 127.0.0.1] [--cdp-port 9222]
```

Uses the running `examples/chat-bridge` (an OpenAI-compatible endpoint that
types your prompts into the chat websites open in the browser), or starts it
on a free port, and talks to it with the OpenAI client. All phalanx share
that one bridge and it stays up after they exit; it needs `lsof` and `pgrep`.
The install also writes a runit service for it, disabled; to enable it, stop a
running bridge and `sudo ln -s /var/service/chat-bridge /etc/service/`. Without `--model` the models (one per site) are used in turn, so load
spreads over the free tiers. The browser is not started for you. Details,
the site table and per-site quirks: `../quickjs/qjs-lws/examples/chat-bridge/README.md`,
`../quickjs/qjs-lws/examples/chat-bridge/PROVIDERS.md`.

- **Automatic failover.** On `auto` / `auto:AXIS` the bridge routes by
  itself (next site, transcript replayed, see `../quickjs/qjs-lws/examples/chat-bridge/README.md`). For
  a site pinned by name: when it hits its message limit, asks you to
  log in, or does not take the prompt, the turn is retried on the next
  available site (one line says so; never `auto`). The conversation is compacted first
  (`lib/failover/handoff.js`): system prompt and project scan kept, the last
  `--handoff-turns N` (3) user turns kept with big tool results clipped,
  older turns summarized by a small local model (`--handoff-model`,
  default `qwen3:4b-instruct`, needs a running ollama; without it a plain
  digest is used). `--no-handoff` replays everything, `--no-failover`
  stays on the chosen model. Failover only applies when the endpoint is a
  chat-bridge (`gateway.isBridge`). When `auto` itself ran out of sites, the
  round runs `/model skip` by itself instead (see `/model skip`).
- **No tools, files as text (`--no-tools`).** For sites that ignore tool
  calls: the files named in the prompt are attached as text and the model
  answers with whole `File: path` blocks, which are written to disk. deepai,
  duck and chatgpt fixed the small slugify task this way. With
  `--provider bridge` the system prompt is a short one and the project scan
  is skipped (`--scan` brings it back), because some sites cap a message
  (duck.ai: 16000 characters).
- **Billing guard.** Pay-as-you-go sites (openrouter) are skipped unless
  `--allow-paid` is given.
- Tool calls are emulated in text by the bridge; DeepSeek, Mistral, Qwen,
  Gemini and Kimi passed a small coding task, ChatGPT, duck.ai and DeepAI
  answer chat but do not use the tools (see PROVIDERS.md).

## Free models through freellmapi (`--provider freellm`)

[freellmapi](https://github.com/tashfeenahmed/freellmapi) is an
OpenAI-compatible router over the free tiers of many providers. It picks a
model per request and falls over to the next one on a 429 or 5xx.

```sh
export FREELLMAPI_KEY=freellmapi-...   # FREELLMAPI_URL too when it is not on localhost:3001
qjsm repl.js --provider freellm [--model auto|auto:fast|auto:smart|<model id>]
```

`--provider freellm` is the OpenAI client with these defaults:
- base URL: `FREELLMAPI_URL`, else `http://localhost:3001/v1` (not `OPENAI_API_URL`, which
  may name another OpenAI-compatible service);
- key: `FREELLMAPI_KEY`, else `OPENAI_API_KEY`;
- model: `auto`.

`--provider openai` finds a gateway too: at startup the REPL asks
`/v1/usage`, and a freellmapi answers it. If no `--model` was given, the
model then becomes `auto`.

Each request records what the gateway says about it. The line under every
reply names the model that actually served it:

```
Engaged at warp 9 in 3.2s - auto:fast -> kilo/nvidia/nemotron-3.5-lightning:free, 2.3k+539 tok, 503 reasoning, 2.1k cached, 3.2s
```

| Command | Shows |
|---|---|
| `/quota` | The rate limits the endpoint reported with its newest answer (`x-ratelimit-*` headers). In the TUI a coloured panel: per window (`◔` minute, `◑` hour, `●` day) and kind a meter of what is left, green, amber from 60 % used, red from 85 % (the border follows the worst), with the figures; a `?` marks a figure above its limit. Elsewhere a table. Nothing is shown before the first answer. |
| `/last [N]` | Everything about the last request, or request #N of `/requests`: requested model, served model, routed platform/model (`X-Routed-Via`), upstream provider, request id (`X-Request-ID` = `execution_id`), HTTP status, finish reason, prompt/completion/reasoning/cached tokens, cost, time to headers / first token / end, failed hops before it (`X-Fallback-Attempts`, `-Trail`, `-Detail`), compression, cache, rate limit left |
| `/requests [N]` | The last N (10) requests of the session, one line each |
| `/usage` | Session totals, then a table per routed model and per platform, then today's tokens by task outcome |
| `/triage [here\|handoff [N]] [OPTIONS]` | Clean against failed turnarounds of the session cache, per model, with the incidents; `min-edits=N`, `max-edits=N`, `sort=edits\|-edits\|score` filter and order the sessions by their edits (`tools/triage.js`, [doc/12_TRIAGE.md](12_TRIAGE.md)); `here` = this session only; `handoff` = the N worst incidents per model, read by a local model, with reproductions, as a prompt to investigate them |
| `/budget [N\|off]` | Tokens this run has spent against its budget (`--token-budget`); `N` sets the limit, `off` removes it |
| `/goal [TEXT]` | Works toward TEXT turn after turn until a reply ends with `GOAL MET` (checked with tools first); also ends on Esc or `/stop`, a failed turn, the same reply 3 times or 100 turns; alone it shows how the last goal ended |
| `/task [run FILE check=CMD\|check]` | A job the harness judges: CMD runs after the turn, a failure goes back twice, FILE becomes FILE.done only when CMD exits 0; alone it shows the current task and its check state |
| `/ledger [here] [DAYS]` | What became of the tasks of the last DAYS (7): checked, check failed, not checked, no change, answered. Also `qjsm tools/ledger.js` |
| `/limits [set NAME N\|off NAME\|reset NAME\|save NAME [N]\|unsave NAME\|group detectors\|bounded on\|off]` | The loop limits and detectors with where each value comes from; `0` switches a detector off; `save` keeps a value in `settings.json` |
| `/gateway usage` | The gateway's month across all clients: requests and tokens per platform and key, with caps |
| `/gateway providers` | Health of every upstream platform (healthy, rate limited, cooldown end, invalid key), the heaviest used first, with the month's recorded tokens (share of all, meter) and requests |
| `/gateway forecast` | Request quotas the providers reported, low balance, reset time |
| `/gateway quota [FILTER]` | Per-model quota windows (requests/min, requests/day, tokens/min used vs limit) and monthly token budget, the models used today first (needs a dashboard session, see below) |
| `/gateway api [MODEL] [curl\|fetch]` | The provider's own API for a model (default: the one in use): URL, headers, a completion query and the model list call, with the key as `$PROVIDER_API_KEY` (needs a dashboard session) |
| `/model api [MODEL] [curl\|fetch]` | The same for the session's own provider (openai family, gemini, ollama, bridge); on freellm it is `/gateway api` |
| `/model image [ID\|off]` | The model `/image` uses in this session (ids: `/gateway media image`); the chat model stays. |
| `/model direct [PROVIDER/MODEL]` | Restarts on the provider itself, conversation kept (default: the model in use). The key is `PLATFORM_API_KEY`, else revealed by the gateway with `FREELLMAPI_PASSWORD`; `/provider freellm` goes back |
| `/gateway models [FILTER]` | Models a request can use right now, with context window |
| `/gateway media [image\|video\|tts\|stt] [FILTER] [all]` | Models that make images, video or speech, or transcribe it (not chat models); usable ones, `all` adds the rest. |
| `/status` | Also the last route and the session's token totals |

Per-model quotas live only in freellmapi's dashboard API. Give phalanx
a dashboard session to see them, in `/gateway quota` and in the status
line:
- `FREELLMAPI_DASHBOARD_TOKEN`: a session token, valid for 30 days;
- or `FREELLMAPI_EMAIL` + `FREELLMAPI_PASSWORD`, which log in at startup.
- or nothing: at startup phalanx asks the browser on `--cdp-host`/
  `--cdp-port` (127.0.0.1:9222) for the token of a logged-in dashboard
  tab. The dashboard keeps it in localStorage. `/gateway login` also
  opens a dashboard tab in the background when none is open, and so does
  startup with `--provider freellm` when such a browser is running. Other
  browsers running here with a debugging port are asked too (found with
  `pgrep -af remote-debugging-port`, headless ones left out). The browser
  must run with a debugging port, for example:

  ```sh
  brave-browser --remote-debugging-port=9222 --remote-allow-origins='*' \
    --user-data-dir="$HOME/.config/BraveSoftware/Brave-debug" http://localhost:3001
  ```

  Recent Chromium builds ignore the port on the default profile, hence the
  separate `--user-data-dir`. Log in to the dashboard once in that
  profile.

Without a session, the quota shown is the gateway's month total
(`/v1/usage`) and its per-minute rate limit.

Streams ask for a final usage chunk (`stream_options.include_usage`), so
streamed replies have token counts too. `/last` lists every `x-*`
response header and the raw `usage` object, so nothing the gateway
reports is lost. Other OpenAI-compatible servers
also get these records, with whatever they report (usually `model` and
`usage`). Failed requests are recorded with their error. The dashboard's
per-request attempt ladder (`/api/analytics/requests/:id`) needs a
dashboard login, so it is not queried.

## Terminal interface (TUI)

On a terminal a model's reply starts with a small beach scene in the
theme gradient, `≋≈☼` (waves rising into the sun), instead of the old
`provider>` prefix; piped output (scripts, `phalanx-ctl`) keeps
`provider> `. Status notes of newer features start with a teal `≋`
(`waveNote()` in `lib/look.js`).

On a terminal, phalanx keeps its input and three status rows at the
bottom of the screen, in its own teal-to-amber look (`lib/tui/tui.js` for
the layout, `lib/look.js` for the style, both on qjs-modules' `terminal`
widgets):

```
 ▄▀▀▀▄ █     █     ▄▀▀▀▄ ...           ╭─ about ─────────────────────────╮
 █   █ █     █     █▀▀▀█ ...           │ version   qjs-lws fb78c9f ...   │
                                       │ model     freellm/auto          │
● session initialized                  ╰─────────────────────────────────╯
Tips for getting started: ...
> read a.txt and list its content
● read_file a.txt
  ⎿ 2 lines, 4 chars
freellm> The content of a.txt is:
• bye
── 🬀 Consulting the Librarian (ook)… · waiting for the model 3s ── (gradient)
auto> _
────────────────────────────────────────────────────────── (gradient)
 edits  ~/src/x        dots-3-note-preview:free via AtlasCloud     ctx ██······ 21% 44k/205k
last 1.4k+66 · session 2 req 3.0k tok · req/min ██·· 3/10 · gateway ██▋· 65% of 641M · Shift-Tab mode
```

- At startup: the name in block letters, an about panel (version = git
  commit, model, endpoint, gateway, mode, root, session name, log), and
  tips. `/about` shows it again.
- The rule above the input shows the spinner and the elapsed time while
  a turn or a command waits for a model or reads its reply. Exploration and standby probes run without it.
- After a `cmake --install` that changed the code, `⟳ /restart` stands in the last status row instead of `/help`, and
  the next command you type asks whether to restart first. A click on `/restart` or `/help` there runs it.
- The last status row starts with a lamp saying `idle`, `thinking`, `tool-call` or `responding`; its background
  swells three times when it changes.
- The status rows:
  - the mode as a badge and the project directory;
  - the model that actually answered, as the provider reported it, with
    its upstream host and the model name sent;
  - a context meter against that model's window (dashboard model table
    or `/v1/models`, `--num-ctx` for ollama);
  - last and session tokens, the per-model quota as small meters
    (requests/min, requests/day, tokens/min, month budget; needs a
    dashboard session), the gateway's month budget and rate limit,
    fallbacks;
  - `verbose` and `remote:NAME` while those are on.
- Printed text that looks like markdown (command output too) is rendered,
  tables in box lines.
- Replies are rendered markdown, line by line as they stream: headings,
  lists, quotes, tables, inline code, and code blocks in a frame with
  strings, numbers, comments and keywords colored. The plain text of a
  reply (paragraphs, list items, table rows) is a soft light grey, `REPLY`
  in `lib/palette.js`, never the terminal's own foreground (often bright
  white) and never bold; bold is for `**emphasis**` and headings only.
- A tool call is one line (`● read_file a.txt`) with its result below
  (`⎿ 31 lines, 231 chars`). A file change shows as a panel with the
  file's line numbers, - lines red and + lines green.
- The output of every `/command` is a panel titled with the command line,
  red when it reports an error. `/help` is a sectioned panel. Pipes and
  `phalanx-ctl` clients get the plain text as before.
- Panels are at most half the screen high. The full text of every panel
  is kept (the model's replies and summaries too): `/view N` or `/view #N` opens panel N (the last one without N), `/view N M...` opens several panels together, `/view agent-1` all of that planner's blocks, in a
  full-screen pager on the terminal's alternate screen. Keys: arrows and
  j/k, PgUp/PgDn and space, Home/End and g/G, the mouse wheel; q (or Esc
  Esc) goes back. Output that arrives meanwhile waits and appears after it.
- The transcript scrolls back: PgUp/PgDn and the mouse wheel. The TUI
  keeps the last 10000 lines itself, because the terminal (and tmux) do
  not keep lines that scroll out of the transcript area. While scrolled
  back the rule says how far, new output is kept but not shown, and any
  other key returns to the end. The wheel needs mouse reports, which are
  on by default: select text with Shift-drag then, or turn them off with
  `/mouse off`.
- Approvals are dialogs. The change (or command) is shown in a yellow
  panel, then a choice in the input rows: ↑/↓ and Enter, a digit, y for
  the first and n (or Esc Esc, Ctrl-C) for the last, v shows the whole
  change in the pager:

  ```
  ? Apply this change?
    ● Yes, allow once
    ○ Yes, allow edit_file for the rest of this session
    ○ No
  ```

  "for the rest of this session" stops asking for that tool (or for every
  command). A line sent over the control socket answers a dialog the same
  way (a number, y or n).
- A slash command sent by `phalanx-ctl` or the web console is answered to
  that client only; the main panel shows just the line it sent. Prompts,
  `!` lines, `/restart` and commands that start model work show as typed
  ones do.
- Shift-Tab (or Alt-Tab, if the window manager passes it on) cycles the
  mode: plan, auto, manual, edits. `/mode NAME` and `--mode NAME` set it.

  | mode | file changes | run_command | tools |
  |---|---|---|---|
  | plan | refused | refused | read-only: list, read, grep, ask. The prompt asks for a plan |
  | auto | run | run | all (same as `--yes`) |
  | manual | asks first, with a diff | asks first | all |
  | edits (default) | run | asks first | all |

- The rule above the input says what is happening: sending the request
  (its size), waiting for the model, waiting for the first token,
  receiving or streaming the reply (chunks, rate, bytes), receiving a tool
  call, running a tool, waiting for you.
- `/split [diff|git|status|net|quota|context|report|proxy|off]` (Alt-1 to Alt-8) opens a pane right of the transcript
  (80 columns at least): `diff` this session's file changes, newest first,
  as numbered diffs; `git` the project's `git diff`, refreshed after each
  turn; `status` the live state - the phase, the current request (route,
  bytes out and in, chunks, time to headers and first token, proxied),
  the TCP sockets of the process's lws contexts with the traffic over each (kernel TCP_INFO through lws.so, no `ss`), memory
  and descriptors, the running sub-agents at the top (id, model, time, task), plus a `local work` section while a brief, compaction or exploration runs (no bar), refreshed every second while a request runs, every 3 s otherwise; `quota` (Alt-5) the gateway's month budget and a meter per model and limit window; `context` (Alt-6) where the window goes and the messages in it. `/split` alone toggles.
- `/proxy` opens the proxy pane (`/split proxy`, Alt-8) on the socks proxy the gateway sends upstream requests
  through (here the anon service): its settings, bypassed platforms,
  per-key proxies, the latency it adds and the time to first byte per
  platform in this session, the tables in box lines. Without room for a pane,
  or typed by a remote client, it prints them. `/proxy probe` measures it (curl to an LLM
  host, direct and through the proxy, median of 3), `/proxy exit` asks
  for a new exit (NEWNYM on Tor's control port, over a TCP connection of
  its own: `TORHOST`, `CTRLPORT` 9051 and `CTRLPASS` as the script's
  defaults; no script is run), shows the exit address
  before and after in a pane (old and new address in warning colors, the
  models limited per IP address that could work again) and measures again;
  afterwards the unverified models of the keyless providers are explored in
  the background. When every keyless provider is exhausted the exit changes by
  itself, at most every 10 minutes (off with `--no-auto-proxy` or
  `/proxy auto off`). The status rows show the measured
  overhead (`proxy +430ms`), `/last` whether a request was proxied.
  `/proxy keyless` lists the keyless providers (Kilo, OVH, ...: their quotas
  are counted per IP address) whose models are limited now by a window, a
  cooldown, exhaustion or an IP error - the ones another address could
  help. `/proxy keyless apply` asks, then gives their keys a proxy of their
  own in the gateway, `socks5h://127.0.0.1:9050` (the anonymizing proxy, or
  the gateway's own socks URL), and optionally clears their cooldowns so
  they are tried at once; `/proxy exit` then gets the proxy a new exit
  address, `/proxy keyless clear` takes the keys off it again.
  `/proxy keyless fix` does the whole round after one question: it probes
  the external address direct and through the proxy (a list of "what is my
  IP" hosts tried in turn, as the shell function `inet_extip` does, the
  first public address wins), puts the keys on the proxy, sends NEWNYM to
  the control port (on the host of the proxy URL, `TORHOST` overrides it; port 9051), probes again until the address
  really differs (and says so if it does not), clears the cooldowns and
  sends one small request per provider to see whether its model answers
  through the new address; providers that still fail get a second address.
  `/proxy off` and `/proxy on` set the own route of the session's model
  (direct or through the proxy, on every provider that serves it; after an
  auto route, the model that answered last). It wins over the global switch
  and holds for every session that uses the model; `/proxy inherit` drops it.
  `/proxy global off` and `/proxy global on` switch the global proxy of the gateway
  (dashboard setting `enabled`, the URL stays saved, effective for the next
  request; needs a dashboard session, also works through `phalanx-ctl`).
- `/gateway limits [FILTER]` and `/gateway limited [FILTER]` (dashboard
  session needed) say what the gateway limits: per provider row the
  requests and tokens used of each period (minute, day, month budget) and
  what stops it now - a minute or day window, the monthly budget or a key
  cap, a cooldown (exact end), a key without credits or outside the model's
  scope, and cooldowns whose errors point at the IP or region (marked
  `IP limit?`: `/proxy exit` or `/proxy global off` may lift them). The gateway
  only says a model is exhausted; the end is worked out from the key
  cooldowns, the windows (a minute window frees within 60 s, a day window
  within 24 h, shown `<=`) and the budget (start of the next UTC month). A
  key scope never ends by waiting. `/model list` is one line per model (it fits the window: below 72 columns the strength column goes, below 56 the provider too) and shows the real providers
  behind each model id and moves the limited models to a second table with
  their return time; models the gateway has no key for (or that are disabled) are hidden, `/model list all` appends them; they get no number, a glob skips them and
  `/model NAME` refuses them with the reason.
- `/standby` (`--standby` starts it on, freellmapi gateway only) keeps a
  second model warm: the one the gateway would use after the current one
  (its routing scores, best first, only models that are enabled, keyed and
  not limited, see `/gateway limited`). It is probed in the background after
  turns, at most every 10 minutes, with one small pinned request that offers
  a `ping` tool, so it shows whether the model answers, how fast and whether
  it can call tools (a model that fails its probe is set aside for 10
  minutes and the next one is tried). `/standby switch` takes it over at
  once, `/standby MODEL` pins a choice, `/standby auto` unpins, `probe`
  refreshes now. When the current model fails with a limit or an outage
  (429, 5xx, dead connection) the turn is retried on the standby by itself,
  with a note. `spawn_agent` with `model: "standby"` runs a sub-agent on it.
  The status line shows `standby MODEL ✓ 3.1s`. The probes use the
  gateway's free quota, so it is off unless asked for.
- Global configuration lives in `~/.config/phalanx/` (`$XDG_CONFIG_HOME`
  honoured): `settings.json` holds defaults for command-line options
  (provider, model, mode, compactAt, standby, ...; a command-line option
  wins), `delegates.json` what the sub-agent models did. `/config` shows
  saved and current values, `/config get KEY` one of them, `/config set KEY VALUE` (`quips off`: the spinner and the line after a
  reply say the plain phase) and `/config unset KEY`
  write the file (used by the next start).
  `env` holds `KEY=VALUE` lines (`FREELLMAPI_URL`, `FREELLMAPI_KEY`, ...)
  put in the environment at startup, a variable already set wins;
  `system.md` replaces the built-in system prompt.
- Every session keeps its files under
  `~/.cache/phalanx/sessions/KEY/` (`$XDG_CACHE_HOME` honoured), none
  in the current directory: `session.json`, `session.log`, `diffs/`,
  `history` (input lines) and `state.json` (the last `/model PATTERN` and the model the last
  `/model` command picked: the next start of the session goes on with it unless `--model` is given).
  KEY is the `--name`, else the model plus a hash of the project root.
  Output files `<model>-output-N.ext` stay in the project.
- **Wide side pane.** Nothing in the side pane is abbreviated. A view with a
  line wider than the pane shows a scrollbar at its bottom: drag it, or use
  Alt-←/→.
- **Pinned connection.** Pick a card with Alt-↑/↓ and press Alt-Enter, or
  click it: it stays at the top, the others are hidden, and below it runs the
  traffic recorded for its server port since the last response began, received
  light blue, sent yellow-orange (theme keys `NET_RAW_IN`, `NET_RAW_OUT`),
  one row per line, cut at the pane's width; Alt-←/→ scroll it sideways,
  16 columns at a time, up to the end of the longest line. It is the HTTP of the model
  clients, as in the Ctrl-W raw view; connections to the same port share it.
  The view follows the newest line unless you scroll up (wheel, Alt-↑/↓).
  Alt-Enter goes back, and so does a second click on the card.
- **Network pane (`/split net`).** A column on the right, no line art: every
  TCP connection of the process is a rectangle on a background colour by its
  type (model, sub-agent, standby, exploration, compaction, CDP, http, tcp;
  a legend line names the ones shown), separated by blank rows on the
  black ground. A connection whose model has a strength colour (a score, or a
  known name) has that colour, darkened, as background instead. A chip in front of each title says how the connection leaves:
  violet `SOCKS` (the connection to the proxy itself, or a request the gateway
  sends through it for that platform), green `DIRECT`, amber `SOCKS/DIRECT` (a
  gateway connection without a request: some platforms are proxied, some not). Content is cut off with `…`, never wrapped, so a
  rectangle's height does not change with the width of what flows. Each shows
  local models included: state, bytes up and
  down with rates, round trip, and for the request on it the phase, a
  progress bar, the route and a peek at what was sent and what flows back.
  Finished requests stay a minute. `lib/tui/net-pane.js`, `lib/tui/net-activity.js`.
- **Key restriction (`/model key:ID,key:ID`).** Lists the models reachable
  through those gateway keys (a key serves the models of its platform inside
  its model scope; the ids are in `/gateway keys`) and restricts the model
  selection to them: the model list, `/model NAME`, the next model after a
  skip, the standby, the takeover and the exploration. The model in use
  moves to the strongest usable one of them, `/route` that would leave the
  set is refused, the status line shows `⚿ keys 3,7`. `key:PROVIDER#ID/MASK` takes only the matching models of a key,
  `key:PROVIDER/MASK` of every key of that provider. `/model key:off`
  lifts it. The gateway has no way to name a key per request and picks it
  itself, so the restriction holds for a key only where it is the only
  enabled key of its platform; the others are named in a warning.
- **What is kept (`~/.cache/phalanx/`).** Beside the session
  directories: `facts.jsonl` (probe results,
  rating events and probe claims, shared by all running sessions; compacted every 10 minutes), `usage.jsonl` (a line per request:
  model, route, tokens, time, error, the retry number in its round; 90 days; `qjsm usage-baseline.js
  [--days N] [--since DATE] [--retries [N]]` sums it up into failure rates, failure runs and time to recovery; `--retries` lists the turns that needed N or more tries of a round; a sub-agent row carries its delegate `kind`), `turns.jsonl` (a line per tool loop: the outcome of a turn - edits, verified by a run, nudges, stop reason, tokens, the first words of the task; 90 days; `qjsm tools/turn-stats.js [--days N]` shows it per model), `providers/<provider>.json`
  (by URL: the dashboard token read from the browser and the cooldowns
  learned from failures; the model catalog, quota and limits are always asked
  from the gateway),
  `quota.jsonl` (the month's use per platform every 15 minutes; 180 days).
  `/usage history [DAYS]` sums up the earlier sessions from `usage.jsonl`.
  `lib/session/persist.js`.
- **Hop line.** An automatic skip (the gateway ran out of models, a route failed upstream) is one line,
  `⇄ SPENT reason[: N models of providers][, back TIME] → NEXT rating R`, model names in their strength colour.
- **Failover and choice (`/model next`, `/model skip`).** A model that
  failed or ran dry hands over in one order everywhere: the warm standby
  while it is usable, else the best rated usable model. `/model next` lists
  the models most likely to work now (the warm standby, then the best rated
  ones that passed the exploration lately or answered in this session, with
  rating, verification age, tools and context) and switches to the one you
  choose. `/model skip` typed by you offers the same choice after skipping;
  a round that skips by itself does not ask. With `/verbose` on, each
  exploration worker has a live panel showing the model it asks, every
  request and answer, and the verdict.
- **Background reports.** In the TUI the `/gateway` views (`usage`,
  `providers`, `keys`, `forecast`, `quota`, `limits`, `limited`, `models`)
  do not block: a panel saying `loading …` appears at once, the prompt stays
  free (also while the model works), and the panel fills with the table
  and the time it took.
- **Startup list.** After the banner, a freellmapi gateway is not
  described by its providers; the harness shows the routes it is likely to
  use: the eight best rated usable models with rating, route (provider),
  the exploration's cached verdict (latency, tools), context and monthly
  token budget. The best ones never probed are probed in the background
  (at most six, two at a time) and the panel fills in as the answers come.
  `/gateway providers` is still the way to see the providers.
- **Automatic proxy routing (`/proxy auto [on|off]`, `--no-auto-proxy`).**
  The keys that profit from another exit address go through the socks proxy
  (`socks5h://127.0.0.1:9050`, or the gateway's own socks URL) by
  themselves: every enabled keyless key (its quotas count per IP address) and
  the keys of a provider that has several keys only while one of its models is
  limited per IP address (they go direct again 30 minutes after the limit is gone);
  a provider's only key goes direct. A provider that is exhausted or limited per IP
  address gets its keys on the proxy at once. A key with a proxy already, or
  whose provider the gateway proxies globally, is left alone. It runs a few seconds
  after startup, when a provider turns out to be limited or exhausted, and every
  5 minutes, only when something answers on the proxy address. The exit address
  changes by itself only when every keyless provider is exhausted (see `/proxy exit`
  above); `/proxy keyless clear` takes the keys off the proxy again and turns the
  routing off. Each step is a `proxy` event.
- **Probe column.** `✔` verified (latency, `T` = calls tools), `⚠ busy` the
  provider was rate limited or down when the model was asked (says nothing
  about the model: no rating penalty, asked again after 10 minutes), `✗` it
  really failed its probe (asked again
  after an hour and left out of the startup list), `◌` being probed, `⏸`
  limited now, `·` not probed. `/model health` shows the reason.
- **`/model likely [N]`** draws the startup list of likely routes again (N
  rows, default 8) and probes up to 6 of those not tried yet (freellmapi only).
- **The `/model next` picker** lists every candidate, best rated first, not only
  the well rated ones; each line says what is left of the model (a limit that is on
  and when it ends, cooling, or the share of its monthly token budget left in
  green / amber / red). A long list scrolls: arrows, PgUp/PgDn, Home/End, with the
  number of hidden options above and below. `Tab` or `Insert` (`Space` while
  nothing is typed) marks rows: Enter then makes the marked models the model list,
  as `/model a,b,c` does; one mark switches to that model. `Ctrl-T` pins the marked
  models, or the row under the cursor, as `/model pin a,b` does. Marking is in the
  terminal only; a web or control client picks one row.
- **Keys for the split pane.** `F2` shows the next view (off, diff, git, status, net,
  off ...), `Shift-F2` the one before, `Alt-1`..`Alt-4` pick diff, git, status or net,
  `Alt-0` turns it off, `Alt-\` toggles it. Where the terminal does not pass those,
  `Ctrl-X` followed by `d`, `g`, `s`, `n`, `o` (off) or `Tab` (next) does the same.
  They run at once, also while a request is running, and leave the typed line alone;
  `/split next` and `/split prev` are the same as commands.
- **Selecting in full-screen lists.** `/model health` is a list whose rows can be
  marked: up/down move the cursor, shift+up/down (or `J`/`K`) mark a range from where
  it started (moving back shrinks it), space toggles the row, `a` marks all, `c`
  clears, PgUp/PgDn/Home/End move. Enter uses the marked models (or the row under the
  cursor) as the model list (`/model a,b,c`), `e` explores them again (`/model explore`
  with their exact ids). Left/right focus a column header (shown inverse): typing
  filters the rows on that column (a case-insensitive part of the cell; filters on
  several columns must all match, the table is laid out again for the rows left),
  Backspace deletes, Ctrl-U clears, down/Enter/Tab go back to the rows, Esc Esc
  clears all filters and then closes. Marks stay on rows that are filtered out.
  Other full-screen views scroll as before.
- **Model selector.** `[providers/]models [+cap -cap]` says "which models", as
  in `/model pin kilo,groq/qwen*,glm* -tools`. The providers go once, in front,
  and cover the whole list; the filters (`tools img aud vid emb dec srch fus`)
  go at the end. `/model SEL`, `scope`, `next`, `pin`, `skip`, `unskip`, `list`
  and `explore` take it, and the last row of `/model next` builds one in a
  dialog. Rules: `doc/15_DESIGNATORS.md`.
- **`/model a,b,c`** (two or more model names) restricts `/model next`, the
  `/model skip` chooser, the standby, the takeover and the failover to those
  models and switches to the best rated of them (or stays on the current one if
  it is in the list). `/model scope` shows the list, `/model scope off` lifts it;
  the status bar shows `📋 N models` while it is set. The finished `/model explore`
  sweep lists its usable models (tier 0 and tier 1 passed), best rated first, one
  per line, and `/model sweep` applies them as the list: a long `/model a,b,c`
  line does not survive wrapping and copying from the terminal.
- **`/model explore [tier=0] [workers=N] PATTERN..`** (`tier=0`: no context probe, 2 requests per model; `workers=N`: N models at once, 1 to 8) sweeps the READY models that match (a glob
  anchored at both ends, `nemotron*`, `*nemotron*`, or a part of the name,
  `nemotron`) through both exploration tiers again, whatever is cached, two at a
  time in the background, then shows the ranking best rated first. The ratings are
  updated as each result comes in, so the models show up in `/model next` and the
  `/model skip` chooser by their new rating. Models that are limited or without a
  key are skipped and counted; `/events explore` follows the sweep.
- **Two-tier exploration.** Tier 0 is one tiny request with a `ping` tool on
  offer (answers? calls tools? how fast): no identity question, no system-prompt
  word. Tier 1 runs for the 30 best rated models only: a fixed synthetic compacted
  conversation (`lib/gateway/probe-context.js`: system prompt, a summary with tool-result
  filler, the harness's tool schemas, three facts at about 10/50/90% depth) sized
  to a quarter of the model's context window, 1.5k to 12k tokens, and the model
  must report the facts with one tool call. Nothing of your project is sent. The
  result (`deep`: tokens, facts recalled, tool call, time, tok/s, finish) shows in
  the Says column of `/model health` and as `12k` / `12k✗` (`12k?`: not tested, the provider was busy) in the Probe cell, and
  moves the rating (+4..+6 for a clean pass, -3..-6 for lost facts or a refused
  prompt). A tier 1 failure by a provider hiccup is asked again after 10 minutes,
  a real one after 6 hours; passed tiers are never repeated.
- **Diagnosis of failed probes.** When the exploration's probe of a model
  fails, the worker looks into it right there (`lib/agent/diagnose.js`): what the
  error says (rate limited, upstream error, timeout, model gone, key
  refused, empty answer), the gateway's own
  picture of the model (limited by which window, back when), its providers
  (status, usable keys, cooling keys) and, when it looks like a hiccup, one
  more try after the short wait the error asks for. A model that answers on
  the second try is probed again at once and counts as usable. The cause
  goes to the Says column of `/model health` (`✗ gone`, `✗ no key`, `⚠ busy`
  ...), to the `explore` events and to the live worker panel; a model that is
  gone is asked again after a day, a busy one when the gateway says it is back.
  A model whose probe failed is not listed in the startup picks.
- **Events (`/events [KIND|WORD] [N]`).** What happens in the background is
  reported as short typed events (`lib/events.js`): `explore` (a batch
  started, each model's verdict, the batch finished), `gateway` (models that
  became limited with the reason and when they are back, models usable
  again, models that left or joined the catalog, the gateway not answering
  or answering again), `quota` (a platform's monthly token budget crossing
  80%, 95%, 100%), `key` (a provider key that turned unhealthy or healthy,
  seen when `/gateway keys` is looked at), `failover` (skips with the reason,
  switches to the standby or the best rated model, provider fallback),
  `standby` (warm, probe failed, none left), `takeover`, `rating` (a model
  whose requests fail), `proxy` and `lag` (the loop was blocked, a synchronous section ran long: `lib/lag.js`, `lag.jsonl` in the cache directory). In the verbose view (Ctrl+O) each one
  is a single line, also the ones that happened before it was switched on;
  `/events` lists the last ones with a count per kind.
- **Model rating.** Every gateway model has a score 0-100 for how good a
  pick it is to use next, shared by all sessions and
  adjusted as the harness learns: what the model is (the gateway's
  intelligence score, else a tier guessed from the name), its context
  window, real requests (answered, failed, how fast; limits such as 429
  do not count against it), the async exploration (passed its prompts,
  calls tools), and its state now (limited, cooling, quota nearly used up).
  Reliability is the share of requests that worked, weighted by how many there were
  (steep near 100 %: 7 % failures count as nothing, 20 % as -10). What was learned fades
  with a half-life of a week. The best rating
  wins when the standby or the takeover picks a model, and the lists sort by
  it, best first: `/model list`, `/model health` (`Rate` column),
  `/gateway models`, `/gateway limited` and `/gateway providers` (a
  provider rates as the mean of its best three models; `sort:use` brings
  back the heaviest-used order). `lib/gateway/rating.js`.
- **Key order (`/gateway keys sort:NAME`).** `use` (default: tokens, then
  requests this month, heaviest first), `requests`, `quota` (share of the
  platform quota used), `ok` (longest without a healthy answer first),
  `status` (unhealthy and cooling first), `provider`, `id`. The choice is
  kept for the session.
- **Provider keys (`/gateway keys [all|FILTER]`).** The providers the
  gateway has keys for and their keys, as the dashboard's Keys page lists
  them: provider, label, the *masked* key, status, enabled, requests and
  tokens used this month (with a meter where a cap is set), when the key
  last worked, cooldowns and the last error. Needs a dashboard session
  (`/gateway login`); `all` adds the providers without a key. Real keys
  are never read: the gateway's reveal and export endpoints are not used.
- **Async exploration.** `/model health` starts a background exploration
  (`lib/gateway/exploration.js`, on the REPL's own event loop, two models at a
  time) of every READY gateway model, best first: the models that served a request in the
  last day, then the rating. Each model gets the two probes described below; a provider
  that just rate-limited is not probed again in the same run (its other models are skipped
  and tried the next time). The answers are shared by all sessions,
  for all gateways, and appear in the
  Probe and Says columns the next time `/model health` runs. A model that
  passed is never prompted again (a failed one is asked again after an
  hour): from then on `/model health` only checks, without prompting, that
  the gateway answers a TCP connect, whether the usage and quota it reports
  limit the model, and which requests of the session it served.
  While it runs the status line shows `⌕ done/total`; each model that
  responds is logged, and takes the standby slot when that is empty. The
  results also add a probe column to `/model list` and to `/gateway models`,
  `quota`, `limits` and `limited`, and an explored count to `/gateway
  providers`. A model that looks better than the running one (stronger tier,
  or the same tier and twice as fast) is offered as a **takeover**: the
  running model and its sub-agents pause at their next step, the candidate gets a compacted
  handoff of the task and says what it would do next, and you are asked
  whether to switch (the context is kept). `--no-takeover` only logs it. `--done-tool` offers the model a `done` tool that ends the turn with a summary.
- Delegation: unless `--no-delegate` or `/delegate off`, the primary model's
  system prompt says it may hand documentation, build-system wiring,
  summaries and simple repetitive jobs to weaker sub-agents
  (`spawn_agent`, with `kind` docs|build|summary|repetitive). With no model
  named the harness chooses: candidates are discovered (the gateway's
  enabled, usable, tool-capable models that are reliable and fast but not the
  strongest, or the installed Ollama models no stronger than the primary),
  plus the ones set by hand (`/delegate add MODEL [KIND..]`, `pin KIND MODEL`,
  `ban`), ranked by a memory in `delegates.json`: per model and kind the runs
  that finished and answered, those that failed or came back empty, the
  mean time and your votes (`/delegate good|bad` rates the last run). One
  lucky run does not win (a prior), an untried model gets tried now and then,
  and a model that fails three times in a row for a kind is left out of it
  for a day. `/delegate` shows the ranking per kind and the memory,
  `/delegate models` lists the local Ollama models (`/delegate add
  ollama/NAME` adds one, also on a gateway session).
  A model of another provider than the session's takes its name in front
  and uses that provider's own endpoint and API key variable: `gemini:NAME`,
  `freellm:NAME`, `openai:NAME`, `groq:NAME` (also `cerebras`, `mistral`,
  `together`, `openrouter`), `ollama:NAME`, or `bridge:SITE` for a web chat
  through chat-bridge (its tools are emulated). This holds for the `model` of
  `spawn_agent`, `/delegate add|pin` and `/agent`.
  `/delegate add bridge:SITE chat=URL|"TITLE"|new` binds the delegate to a web
  chat: its tasks are written there (`new`: a chat per task). One chat per
  site; `add` without `chat=` unbinds.
  `background: true` starts the sub-agent without waiting: its result comes
  back as a message (`/agents` lists them, `/agents show agent-N` prints one's task and result; it runs at once, even while the model works), two sub-agents never write the
  same file, and the notes of a docs or summary run are checked for cited
  files that do not exist.

  **Background shells.** `run_command` with `background: true` returns a shell id (`bg-3`) at once; the job goes through the
  same approval and shell contract as any command (it waits in `pending-approval` until you say yes) and its output goes
  to a log file under the session scratchpad. When it ends, the next turn starts with a message holding its id, command,
  state, exit code, time, log path and last lines, even if you typed nothing: the model reads the log with `read_file`
  for more. Several that end during a long turn arrive as one message, each exactly once. `wait_background` (tool;
  `/bg wait`) blocks on chosen jobs or on all of them, returning what ended and what still runs at the timeout. Commands
  that run in the foreground are listed too (`fg`) and can be stopped. `/bg` lists (`logs ID [N]`, `stop ID|all`,
  `wait [ID...] [S]`, `prune`; the list and `logs` also show as a panel in the web page). A `/restart` takes the
  running background jobs along, their exit code unknown if someone else reaped them; foreground jobs keep a log
  for `/bg logs`; Down at an empty prompt opens the panel while a job runs (Enter shows one job's command and output, `x`
  stops it, Esc closes); the status line shows `❯_ N bg`. `/exit` or Ctrl-C ×3 with jobs running asks: 1 stop them and
  exit (default), 2 leave the background ones running and exit, 3 stay. A piped run waits for its shells before it ends.
  The system prompt also names the skills; the
  model loads one with `load_skill` (the same text as `/skill NAME`).
- Delegation to another instance: `phalanx --worker --provider gemini
  --root .` starts a worker (it listens like `--listen`, is named
  `worker-PROVIDER`, never delegates itself). A session on the same project
  root finds workers through the control sockets (the protocol of
  `phalanx-ctl`) and counts them among the delegates, tried first: the
  task goes in as one input line after a `/reset` (so every task starts
  clean), what the worker prints until it is idle again is the answer (spinner,
  echo and timing lines removed), a read-only task runs with `/mode plan`.
  A worker that is busy or waits for an approval at its own terminal is
  reported to the primary, not counted against it. Any other live session
  can be named by hand: `spawn_agent` with `model: "peer:NAME"` or
  `/delegate add peer:NAME` (no `/reset` then: it keeps its conversation).
  `/delegate` lists the workers it found. Workers run their own provider,
  model, tools and approvals, so a Gemini or a local Ollama instance can do
  the documentation while the primary stays on the gateway.
- Tab completes the arguments of the commands too:
  `/mode pl` -> plan, subcommands and fixed words of `/proxy`, `/split`,
  `/gateway`, `/brief` and the rest, `/help` (command and subcommand names),
  `/skill`, `/config set` (names and values), and model names wherever a
  command takes one: `/model` (comma lists too), `/fallback`, `/route`,
  `/standby`, `/delegate`, `/tandem worker=`, `/tandem run GOAL`, `/triad worker=`, `/gateway
  where`. A typed part matches inside a name (`/model qwe` -> `kilo/qwen3`).
  The model names are the ones that can be chosen now: the gateway's ready
  ones (limited and unavailable models are left out), the host's or the
  endpoint's list. File names are completed only where a command takes a
  path (`/cd`, `/run`, `/brief from`, ...).
- Tab completion of a `/command` shows what Tab would add, dark grey after
  the cursor (`/gat` -> `/gat`**`eway`**): the part all matching commands
  share, nothing when they differ at once (`/mo`: mode, model, mouse). The
  same hint shows for an argument (`/mode pl` -> `an`).
- `/skill` lists the skills found in `~/.config/phalanx/skills/` (its
  own; a directory with a `SKILL.md`, or a plain `NAME.md`) and
  `~/.claude/skills/` (the Claude Code ones, symlinks followed; the first
  directory wins on a name clash) and the skills of installed Claude Code plugins
  (`~/.claude/plugins/cache/*/*/<newest>/skills`, named `plugin:skill`, listed after the others; a skill's
  `argument-hint` and `allowed-tools` are shown in the loaded message, not enforced). `/skill NAME` puts the skill's text (the
  front matter dropped, cut at 30000 characters) into the conversation as a
  message that names its file, so the model follows it and can read the
  files next to it; `/skill NAME request...` then answers the request as a
  normal prompt. A name may be abbreviated when it is unique, Tab completes
  it. `/skill loaded` and `/skill off [NAME]` show and unload (loading again
  replaces the old copy). A loaded skill is part of the conversation: it
  survives `/restart` and is summarized by a compaction like any message.
- While the model works, a line you type is queued behind it - except the
  commands that only flip a flag, show something or open a planner, which act at once and
  print beside the running reply: `/agent ...`, `/planner`, `/verbose`, `/proxy` (show, on, off),
  `/mode`, `/help`, `/status`, `/usage`, `/last`, `/requests`, `/tools`,
  `/about`, `/uptime`, `/gateway` (the reports), `/standby` (show, off), `/delegate`
  (show, on, off), `/config` (every form), `/skill` (list, loaded), `/rename`. Their
  output goes straight into the transcript, not into a panel (a panel
  captures stdout and would swallow the streamed reply). Anything that
  changes the conversation (`/model`, `/clear`, `/compact`, a prompt, ...)
  still waits its turn, and piped input keeps its order.
- Ctrl-O (or `/verbose`, `--verbose`) shows everything the model gets and (in the TUI, for the past of the session too: the panels are always kept, hidden, and a toggle redraws the transcript, the compact tool lines going away while it is on)
  says, each in its own panel (the reasoning panel shows always, not only here): the messages new since the last request
  (system prompt, project scan, prompts, tool results, roles colored),
  every tool call with its arguments and its full result,
  and every response with all gateway headers.
- You can type while the model works. The text stays in the input, and
  Enter queues it behind the running prompt.
- The input grows to several rows for a long line.
- Esc or Ctrl-C cancels the running request (the status line says `Esc cancels`; a lone Esc with nothing running is ignored). A terminal sends a lone Esc as one byte and arrows and Alt-keys as one whole sequence, which is how the two are told apart; a sequence split by a slow link right after its ESC byte would count as an Esc press. On an empty line, pressing it
  twice quits.
- Ctrl-L clears the transcript. Resizing the window redraws the bottom
  rows.
- `ask_user` answers are typed in the input, and the answer is echoed
  into the transcript.

The TUI is on only when stdin and stdout are both terminals. A pipe gets
the plain line mode described below; there approvals are a numbered
question answered with a number, y or n. `--no-tui` keeps the old
scrolling output on a terminal. Tab-completion lists and `/js` output are
written by the base REPL and do not go through the transcript.

The TUI needs a qjsm with the split `terminal` modules (`terminal`, `terminal/style`,
`terminal/widgets`, `terminal/screen`, ...: qjs-modules 59882b5e or later); the `qjsm` installed
from `~/Sources/quickjs/qjs-modules` has them.

### Keyboard shortcuts

`/keys` (alias `/shortcuts`) prints this table in the REPL; `/keys split` shows only the sections whose title
contains the word. The table is generated from `lib/tui/keys-help.js`, so it cannot differ from what `/keys` says.

<!-- keys:begin -->
#### Input line

| Keys | What it does |
| --- | --- |
| `Enter` | send the line; while a request runs, queue it behind it |
| `Alt-Enter`, `Ctrl-J` | new line without sending (the input grows to several rows) |
| `←`, `→`, `Ctrl-B`, `Ctrl-F` | move by a character |
| `Ctrl-←`, `Ctrl-→`, `Alt-B`, `Alt-F` | move by a word |
| `Home, Ctrl-A / End, Ctrl-E` | start / end of the line |
| `↑`, `↓`, `Ctrl-P`, `Ctrl-N` | earlier / later line of the history |
| `Ctrl-R / Ctrl-S` | search the history backward / forward |
| `Tab` | complete a command or a file name; on an empty line, take the dark grey suggested prompt |
| `Shift-↑/↓`, `Space`, `Insert` | in the panel box of /copy and /say: select a range, add or remove one; Enter takes all marked |
| `Backspace, Ctrl-H / Delete` | delete the character before / after the cursor |
| `Ctrl-K / Alt-K` | delete to the end / to the start of the line |
| `Alt-D` | delete the next word |
| `Ctrl-U` | delete the whole line |
| `Ctrl-Y` | insert what was deleted last |
| `Ctrl-T / Alt-T` | swap two characters / two words |
| `Alt-U / Alt-L` | upper / lower case the word |
| `Ctrl-Q` | insert the next key as it is |
| `Ctrl-V` | attach the clipboard image (wl-paste or xclip); pasting the path of an image or audio file attaches the file: `[Image #1]` / `[Audio #1]` goes into the line and is sent with the prompt; delete the label to drop it |
| `Ctrl-D` | delete the character under the cursor; on an empty line quit (force quit at once while a request runs) |

#### Running a request

| Keys | What it does |
| --- | --- |
| `Esc`, `Ctrl-C` | cancel the running request; Esc ×3 or Ctrl-C ×2 within 2 s (or `/stop`) stops the whole loop; queued prompts stay until the next prompt, `/queue next` or `/queue clear` (a lone Esc with nothing running is ignored) |
| `Down` | on an empty prompt while a shell job runs, open the shell jobs panel (`/bg`): ↑/↓ select, Enter details, ← back, `x` stops, Esc/Space close |
| `Esc Esc` | on an empty line, quit |
| `Ctrl-X Ctrl-S` | send the typed prompt now: it goes ahead of the queue and cancels the running request; on an empty line it sends the whole queue |
| `Shift-Tab`, `Alt-Tab` | cycle the mode: plan, auto, manual, edits |
| `Ctrl-O` | show or hide everything the model gets and says (verbose) |
| `Alt-R` | fold or open the reasoning panels (one line: size and what is in it) |
| `Alt-A` | fold or open the planner and sub-agent panels |

#### Screen

| Keys | What it does |
| --- | --- |
| `PgUp`, `PgDn` | scroll the transcript back and forth by a page |
| `Ctrl-PgUp`, `Ctrl-PgDn` | the same by half a page |
| `Alt-PgUp`, `Alt-PgDn` | a page of the pane while it is open (Alt-↑/↓ one line, Alt-Home/End its top / bottom, see Split pane), else to the top of the history / back to the end |
| `Wheel` | scroll what is under the pointer (transcript, pane, panel) by 3 lines; Ctrl: 1 line, Alt: a page |
| `Mouse wheel` | scroll the transcript (Shift-drag selects text; /mouse off gives the terminal its selection back) |
| `Click` | a tool line of the compact view opens into a box with the call and its result, again closes it; a panel, prompt or reply opens in the pager, like /view; the transcript scrollbar is dragged or pressed |
| `Right click, Alt-M, Ctrl-X then m` | open the context menu: what applies to the block or pane under the pointer first, then the actions of this table that apply now (arrows and Enter, the underlined letter or a click choose, Esc closes) |
| `Ctrl-X then M` | open the input-event popover (lower right): buttons held, last cell, modifiers and last key on top, then every key and mouse report; keys still work, the mouse does not; Esc closes, `c` clears, Ctrl-X M again closes |
| `Ctrl-W` | raw view on or off: what went over HTTP (headers, JSON, XML, binary as hex) in place of the transcript |
| `Alt-W / Alt-C` | in the raw view: line wrapping off or on (off: one row per line, cut) / colours off or on |
| `Alt-V` | the main pane shows the next view: conversation, status (gateway and exploration messages), agents (sub-agent output) |
| `Alt-H` | in the raw view: also show the other requests (model lists, gateway admin API) or only the chat |
| `Ctrl-L` | clear the transcript |

#### Commands with a screen of their own

| Keys | What it does |
| --- | --- |
| `/theme` | edit the colours full-screen (see Theme editor below) |
| `/sessions` | browse the saved sessions (see Session browser below) |
| `/keys [WORD]` | this table; a word shows only the sections whose title contains it |

#### Split pane

| Keys | What it does |
| --- | --- |
| `F2 / Shift-F2` | next / previous view (off, diff, git, status, net, quota, context, report, proxy) |
| `Alt-1 to Alt-8` | diff, git, status, net, quota, context, report, proxy |
| `Alt-E`, `Alt-O` | changes and git view: the full diffs / a diffstat, one row per file (the bar at its bottom shows them) |
| `Alt-G` | git view: git log; changes view: the ChangeLog of the project, if it has one |
| `Click on pane 5 to 8` | quota, context, report, proxy: open in the pager at the same line; a message row still picks |
| `Click on a change` | changes view: the transcript goes to its tool call (in the stat view, the last one of that file) |
| `Alt-0 / Alt-\` | turn the pane off / on or off |
| `Alt-Shift-↑`, `Alt-Shift-↓` | in the context view: a range of messages; Alt-↑, Alt-↓ pick one (click, Shift-click and Ctrl-click do the same) |
| `Alt-S`, `Alt-I` | in the context view: mark the picked messages so they stay picked / write msg:2,5-7 into the input line |
| `Ctrl-X then PgUp, PgDn` | scroll the pane by a page (the wheel over the pane does the same) |
| `Alt-↑`, `Alt-↓` | scroll the pane one line up / down; in the net view pick the connection above / below (framed), up from the first picks none |
| `Alt-Enter` | net view: pin the picked connection, its raw traffic below (received light blue, sent yellow-orange); again: back. A click on a connection pins it, a second click lets it go |
| `Alt-Home`, `Alt-End` | top / bottom of the pane |
| `Drag the divider` | resize the split: a marker follows the pointer, the panes are drawn again when the button is released (/split %30 sets it as a share) |
| `Alt-←`, `Alt-→` | side pane: scroll sideways, 16 columns at a time (or drag its scrollbar) |
| `Alt-Shift-←`, `Alt-Shift-→` | move the divider 8 columns left (pane wider) or right (pane narrower) |
| `Ctrl-X then [N] <, >` | move the divider N columns (default 2) left or right, e.g. Ctrl-X 10 < (where the terminal sends no drag reports) |
| `Ctrl-X then d g s n q c r p o Tab` | diff, git, status, net, quota, context, report, proxy, off, next view (where the terminal does not pass the keys above) |
| `Ctrl-X then f` | edit the typed /brief, /handoff or /agent line as a form under it (↑↓ enter it too): ↑↓ field, ←→ and space change, Enter run, Esc close and clear the line, Ctrl-X back to the line (the bare command opens the same form as a dialog) |
| `Ctrl-X y` | copy all model replies, reasoning and tool calls currently visible in the scrollback to the clipboard (tool results are not copied) |

#### Questions (approvals, /model next ...)

| Keys | What it does |
| --- | --- |
| `↑`, `↓`, `Enter` | choose and confirm |
| `Tab`, `Insert`, `Space` | in the /model next list: mark rows (Space only while nothing is typed); Enter takes all marked as the model list |
| `Ctrl-T` | in the /model next list: pin the marked models, or the one under the cursor |
| `PgUp`, `PgDn` | move a page in a long list |
| `1 .. 9` | the option with that number |
| `y / n, Esc Esc, Ctrl-C` | the first / the last option |
| `v` | show the whole change, or the messages to be removed, in the pager |
| `typing` | in a list of models: filter the rows (Esc Esc clears the filter first) |

#### Full-screen views (/view, /model health, ...)

| Keys | What it does |
| --- | --- |
| `↑`, `↓`, `j`, `k` | one line |
| `PgUp`, `PgDn`, `b`, `Space` | one page |
| `Home`, `End`, `g`, `G` | start, end |
| `Mouse wheel` | 3 lines |
| `y / s` | texts without rows (/view, ...): copy it all to the clipboard / save it as TIME-TITLE.txt in the current directory |
| `h` | texts without rows: syntax highlighting on or off (JSON, diffs, code blocks, source files) |
| `q`, `Esc Esc`, `Ctrl-C` | back |
| `Shift-↑↓/PgUp/PgDn/Home/End`, `J`, `K` | lists with rows: mark a range from where it started (also in a filter) |
| `Space`, `a`, `Ctrl-A`, `c` | lists with rows: mark the row, mark all visible rows, clear the marks |
| `Click`, `Shift/Ctrl-click`, `drag` | lists with rows: cursor to the row, extend the range, toggle the row, mark a range |
| `Enter`, `e`, `+` | /model health: use the marked models, explore them again, add a key for the NO_KEY ones (Enter does it for them too) |
| `←`, `→`, `f`, `/` | lists with rows: focus a column header; typing filters the rows on that column |
| `click on a column header` | focus the filter of that column |

#### Session browser (/sessions)

| Keys | What it does |
| --- | --- |
| `↑`, `↓`, `j`, `k`, `PgUp`, `PgDn`, `Home`, `End` | move |
| `Enter`, `l` | load the session |
| `i` | inspect it (the whole conversation in the pager, in colour) |
| `d`, `r` | delete it (asks: y deletes), rename it; not the open session nor a running one |
| `Mouse` | wheel moves, click selects a row, click on the selected row loads it, click on a column header focuses it |
| `←`, `→`, `f`, `/` | focus a column header: typing filters the rows on that column, Tab sorts by it (ascending, descending, off), ←→ change the column, ↓ or Enter back to the rows |
| `Esc Esc` | in the rows: clear the filters first, then close |
| `q`, `Ctrl-C` | back |

#### Theme editor (/theme)

| Keys | What it does |
| --- | --- |
| `↑`, `↓`, `j`, `k`, `PgUp`, `PgDn`, `Home`, `End` | choose a colour in the list |
| `Enter`, `→`, `l` | edit the colour with the sliders (↑ ↓ channel, ← → 1, Shift 16, Home / End 0 / 255, Enter back) |
| `Tab`, `p` | with the sample screen beside the list (112 columns or more): move a cell cursor in it; arrows move, Enter picks the colour of the cell, Esc back |
| `Mouse` | click a sample cell or a list row to select its colour, click a slider to set it, wheel scrolls the list |
| `m` | on a panel row (group panels): border (a box on the terminal background) or fill (no border, a background); each mode keeps its colour |
| `r`, `R` | reset this colour, reset all |
| `s`, `u` | save to theme.json, go back to the saved colours |
| `q` | close (asks once when there are unsaved changes) |
<!-- keys:end -->

### Colours in verbose mode

Ctrl-O (`/verbose`) shows the raw content in colour (`lib/tui/rawcolor.js`, in
the theme palette). The colouring only adds colour: with the escape
sequences removed the text is exactly what was sent or received
(`tests/test-rawcolor.js`, run by `smoke.sh`).

JSON has island pastels of its own: keys lagoon, strings coral, numbers mango, `true`/`false`/`null` hibiscus
(`JSON_KEY`, `JSON_STRING`, `JSON_NUMBER`, `JSON_LITERAL` in `/theme`, group `raw`).

In the raw view Alt-W turns line wrapping off and on and Alt-C the colours.
It shows only the chat requests and their answers; Alt-H also shows the other
requests, such as model lists and the gateway's admin API.

The main pane shows the conversation. Alt-V switches it to the status view
(gateway, exploration and probe messages), then the agents view (what
sub-agents do), then back.

Ctrl-W (TUI) puts the raw view in place of the transcript and back: request and status lines with their headers
(keys, tokens and cookies redacted), JSON with a line per array record, wrapped
after commas (with Ctrl-O verbose on: indented over several lines), XML, binary as hex. It holds the last 1 MB of the
model clients' traffic; a long body keeps its head and tail. Scroll with PgUp/PgDn or the wheel.

- **request panel**: the system prompt dim, every other message by what its
  lines are: a JSON document (keys teal, strings lime, numbers amber,
  `true`/`false`/`null` violet), fenced code highlighted, `File: path`
  headers, diff lines (`+` green, `-` red, `@@` violet), grep lines
  (`path:line:`), error lines red, and the `[handoff]`/`[compacted]` notes
  violet. The calls of the assistant show their arguments as coloured JSON.
- **tool call panel**: the arguments as `key: value`; a text with line
  breaks (an edit's old and new text, a file being written) is a block of
  highlighted lines under its key, not one line of `\n` escapes.
- **tool result panel**: the same colouring, a file read by `read_file`
  highlighted as code.
- **response panel** (gateway): keys dim, the status by class (2xx green,
  4xx amber, 5xx red), routes teal, numbers with their units amber, the
  `x-*` headers violet.
- **reasoning**: dim italic.
- On a terminal without the TUI (`--no-tui`) tool results are coloured the
  same way; piped output stays plain.

### Screenshot and recording

Both capture what is on the terminal, both run while the model works, and neither overwrites a file that is there.
`FILE` may start with `~`, may be quoted, and completes with Tab.

**`/screenshot [FILE]`** takes the screen as it is: transcript (at the scrolled position), right-hand pane, the line
above the input, input and status rows. The result is plain Unicode text: no colours, no escape sequences, no
trailing blanks. Without `FILE` it goes to the clipboard (wl-copy, xclip, xsel or pbcopy). The line that ran the
command may be part of the picture; scrollbars and a box drawn over the screen (the context menu) are not.

```
/screenshot
/screenshot ~/shots/failing-run.txt
phalanx-ctl -s SESSION send '/screenshot /tmp/now.txt'   # look at a session from outside
```

**`/record [FILE]`** records the terminal as an [asciicast v2](https://docs.asciinema.org/manual/asciicast/v2/) file,
colours and timing included; without `FILE` it is `TIME.cast` in the working directory. The status bar shows
`● rec` while it runs. `/record off` ends it, so do exit and `/restart` (the restarted harness does not go on
recording). Each write goes to the file at once: a killed process leaves a cast that plays up to there.

```
/record demo.cast
/record off
asciinema play demo.cast
```

Everything shown goes into the cast, keys and file contents on screen included: look before you share it. Output a
foreground child process writes past the harness is not recorded.

### Images

**`/image [options] PROMPT`** makes a picture through the OpenAI Images API (`/v1/images/generations` and
`/v1/images/edits`), saves it and shows it. The options come first; everything after them is the prompt, as typed.

| option | what it does |
|---|---|
| `-p FILE` | the prompt from a file (text after the options is added to it) |
| `-r FILE` | a reference image for style, repeatable; an attached picture (Ctrl-V, `send --attach`) counts as one |
| `-e FILE`, `-e last` | edit that picture, or the last one made in this session; `-e [image #1]` edits an attached one |
| `-m MASK.png` | with `-e`: edit only the region the mask's see-through pixels mark |
| `-s WxH`, `-n 1..4` | size and number of pictures (`--size`, `--count`); gateway and other servers, not `gemini-image` |
| `-o FILE` | where to save; without it `PROMPTFILE.png` or `image.png` here, or beside the edited picture |
| `--model freellm/ID` | a gateway picture model, from a session on any provider |
| `--model NAME` | default `/model image`, else `$PHALANX_IMAGE_MODEL`, else `gemini-image` |
| `--open` | open the picture in the desktop's viewer as well |

```
/image -p doc/cockpit-prompts/01_cockpit_dash.txt -r art/style.png -o art/dash.png
/image -e last make the needle red
/image -e art/dash.png -m art/dials-mask.png chrome dials
```

- No file is ever overwritten: `dash.png`, then `dash-2.png`, `dash-3.png`. The extension follows the content.
- `gemini-image` is served by chat-bridge, which is found or started; any other model is asked of the session's
  provider (an OpenAI compatible one). `PHALANX_IMAGE_URL` (with `PHALANX_IMAGE_KEY`) overrides both.
- A request is sent once, never repeated by the harness: the quota is small. With the TUI on, it runs beside the
  session.
- The bridge marks a mask region only in the chat that made the picture: the file must be one it returned,
  unchanged. It picks the size itself.
- The preview needs `timg`; control clients get the path only.
- After a picture the harness says who drew it (the gateway's route, else the model asked) and how many pictures
  that model made today. `/image history [N]` lists the last N (20) with model, prompt, inputs and files; it is kept
  in `~/.cache/phalanx/images.jsonl`, over all sessions. A failed request is listed with its error and time; the
  error also goes to `session.log`.
- `phalanx-ctl` and the web app get at most 10 pictures a day per session (`PHALANX_IMAGE_LIMIT`); lines typed at
  the terminal are not limited.
- A source picture or `-m` is refused before sending when the gateway's list says the model takes none
  (`/gateway media image`, column `edit`).
- Bare `/model image` in the TUI offers the gateway's image models; Tab completes their ids after `--model`.
- The web app shows each picture with Download, Edit, Reference, Mask and Retry, and has a picture panel (🎨) with
  a gallery (`doc/28_IMAGES.md`).
- `/image jobs` lists the requests that run, `/image cancel JOB` closes one. Cancelling does not give quota back:
  the bridge may still finish, `/image list` then shows the picture. A restart waits for the jobs:
  `/restart force` drops them.
- `phalanx-ctl send "/image ..."` returns when the picture is there, prints `job 1 done: PATH ID:N` and exits 1
  when it failed. Give it `-t` enough time; paths in the line are those of the session, so give absolute ones.
- When the session's model is `gemini-image` itself, the picture a reply links to is saved as `image.png` (numbered).

#### Stored images

chat-bridge keeps every image it made, with its versions. An image is named by its Gemini chat id, a version by
`ID:N`; without `:N` the newest one is meant, and `last` is the one made or fetched last.

| command | what it does |
|---|---|
| `/image list [TEXT]` | the images, TEXT searched in all their prompts; `since=DATE`, `until=DATE`, `chat=ID` |
| `/image info ID` | versions (parent, size, region, references) and unfinished operations |
| `/image ops [STATUS]` | failed and unfinished operations with their exact prompt; STATUS `pending`, `sent`, `done`, `failed` |
| `/image link ID[:N]` | the chat's URL (Gemini's own editor) and the file's URL on the bridge |
| `/image get ID[:N]` | download to `ID-vN.ext`, or `-o FILE`; `composite`, `refs` (its references too), `open` |
| `/image refine ID[:N] PROMPT` | edit it; `region=X,Y,W,H` or `-m MASK.png`, `composite=on`, `-r FILE`, `-p FILE`, `-o FILE` |

```
/image list gauge
/image refine 9556c86b0b8f5f3c region=0,0,0.25,0.25 composite=on clean steel corner plate
/image get last composite
```

- Only `refine` spends quota. The rest reads.
- `region=` is in fractions of the picture. A region or mask works on the newest version only; a whole edit of an
  older one starts a new chat, so a new ID.
- The model may repaint outside the region. `composite=on` puts just the region back onto the parent, so every other
  pixel stays identical, and says how much the model had changed.
- A prompt that begins with one of these words goes after `--`: `/image -- list of fruit, as a poster`.

## Coding work

Tools the model has: `list_directory`, `read_file` (optional line range, or
`ranges` for several slices in one call), `grep` (`context` lines around a
match), `insert_above`, `edit_file`, `write_file` (all confined to the
project root; `/undo` restores what the last prompt changed, `/diff` shows
`git diff`), `for_each`, `run_command`, `ask_user`. The result of an edit shows
the changed lines (numbered, 3 around), so no read-back is needed; a range
already in the conversation is answered with a line, not the text again.

A prompt that starts with `DIRECT EDIT TASK` runs with only the edit tools
(`list_directory`, `read_file`, `grep`, `insert_above`, `edit_file`,
`write_file`, `run_command`) and at most 15 rounds: for a bounded job whose
edits you spelled out, with less schema in every request.

`/cd DIR` changes the project directory the model works in mid-session
(`~`, `~user`, quotes, and `-` for the previous directory; Tab completes
directories, also below `~/` and absolute paths) -
file references and writes are resolved against it (a file outside it is attached only when named `@/path` or
`@~/path` and under a directory of `/config set attachRoots ~/notes:/srv/specs`), `run_command` runs with
it as its working directory, and the project scan (if any) is redone on the
next prompt. It's the in-session equivalent of `--root`:

```
qjsm repl.js --root /path/to/project
# ... later, in the REPL:
/cd ../other-project
```

Repetitive jobs ("a comment above every function in lib/path.h, from
lib/path/<name>.c") work best split up: `for_each` (or `/each` by hand)
runs the same task once per item, each in its own short conversation.
By hand:

```
/each grep -o 'path_[a-z_]*(' lib/path.h | tr -d '(' | sort -u :: In lib/path.h add a 1-2 line comment directly above the declaration of {}, saying what it does. Infer that from lib/path/{}.c (read it first). Change nothing else.
```

`--failsafe` strips out all of the REPL's own scaffolding: no system
prompt, no automatic project scan, no file-ref attachment, no
tool-calling loop, no "File:" auto-write. Each turn is just the
message you typed, sent to the model as-is (conversation history is still
kept across turns) - useful when you want a plain chat against the model
itself, or when the scaffolding is what you're trying to rule out.

`--no-system` drops only the built-in system prompt: tools, the project scan
and file attachment stay. Meant for a controller (Claude Code over
`--listen`) that brings its own: `phalanx-ctl send '/system file
PROMPT.md'` sets it, `send /clear` empties the whole context to try again from
scratch. A resumed session's saved system prompt is dropped too.

Three separate logs, not one - each answers a different question:

- `session.log` - the conversation transcript (prompts/replies/tool
  calls/files written), always on.
- `-x`/`--debug` (or the `DEBUG` env var set to any non-empty value - not
  a numeric "level", `DEBUG=1` and `DEBUG=anything` behave identically)
  logs every raw request/response - and, with `--stream`, every
  individual streamed chunk - to `~/.cache/phalanx/logs/DATE-TIME-NAME-PROVIDER.log` (e.g.
  `2026-11-25-041500-idempotent-quokka-openai.log`; append mode, `inspect()`-formatted, full
  depth) instead of the terminal.
- `TRAFFIC=<path>` (an env var, not a flag) additionally logs native
  socket-level RX/TX traffic for the underlying HTTP connection itself
  (connect/write/read/close), not the request/response bodies, to that
  file - for when the connection rather than the model traffic is what's
  under suspicion. Setting `DEBUG` also prints lws's own error/warning
  lines straight to the terminal, independent of `TRAFFIC`.

## Driving it from a script, LLM or agent (piped mode)

When stdout is not a tty, the underlying qjs-modules `REPL` runs in line
mode (needs a `repl` module with "Piped mode", qjs-modules `doc/js/repl.md`),
and phalanx follows it: no escape sequences or colors, no spinner, no
raw tty mode. A controller writes one command or prompt per line and reads
the output up to the next `<model>> ` prompt, which is printed exactly once
each time the REPL is ready for input:

```sh
printf 'what does lib/run-command.js do?\n/status\n' | qjsm repl.js > out.txt
```

- lines run strictly in order; EOF on stdin ends the session only after
  the last line (including a running model request) has finished
- the model's `run_command` approval (`[y/N]`) and `ask_user` (`(answer)>`)
  questions read their answer from the next input line, so a controller
  sees the question, then sends `y`/`n` or the answer text
- `/exit`, Ctrl-D equivalents and `SIGINT` all end the session; the
  session log and saved session are written on the way out

## Sharing a running session (`--listen`)

`phalanx --listen [PATH]` opens a unix socket (default
`$XDG_RUNTIME_DIR/o<pid>.s`, short on purpose (a Unix socket path holds 107 bytes at most), a `--listen PATH` longer than that is refused with a message; plus `$XDG_RUNTIME_DIR/phalanx/<pid>.json`, directory mode 0700, describing the session) so another process - Claude Code, a
script - can type into the session you are using on the terminal and read what
it prints. It is the same conversation, not a new one: the terminal shows the
remote line (in the TUI as a ruby-bordered `⇄ remote` box, theme entry
`PANEL.remote`, shortened unless verbose; piped, in full, as `[remote]> ...`),
then the usual output:
attachments, spinner, the model's reply, tool calls. Anything the REPL adds to
the conversation behind the scenes is shown too: `(nudge: ...)` when it sends
the model back to work (only for an order such as `add a test`, never for a
question such as `how do I add a test?`), `(added to the prompt: ...)` for the
for_each hint.

```sh
phalanx --listen --name alpha       # in a terminal (--name: default is the model name)
phalanx-ctl list                    # name, pid, model, root, socket, state (idle, busy, no answer = wedged)
phalanx-ctl -s alpha kill           # SIGTERM, SIGKILL after 2 s, control files removed (a wedged session)
phalanx-ctl send 'summarize lib/tui/chat-repl.js'   # prints the reply, exits when idle
phalanx-ctl -s alpha send /diff     # -s: session name, pid, model fragment or socket path
phalanx-ctl watch                   # follow the session's output
phalanx-ctl monitor                 # what the model does now: reasoning, answer, tool calls and results, as they happen (--json: raw 'activity' events)
phalanx-ctl steer 'use b, not a'    # like Ctrl-X Ctrl-S: goes ahead of the queue, cancels the running request, waits like send
phalanx-ctl asks                    # the approvals and questions the session waits on: id, kind, title, options
phalanx-ctl reply P1-3 0            # answer one by id: a number picks that option (first = 0), other text answers an ask_user question
phalanx-ctl -s alpha restart        # /restart: smoke test, new process, same conversation; waits until the session is back (exit 1 when refused)
phalanx-ctl -s alpha ping '{"job":7}'  # out-of-band ping (JSON or text): shown in the TUI and Web UI, never sent to the model, not queued; the Web UI's `/ping PAYLOAD` does the same
```
A `send` to a busy session is queued behind the running turn (`list` shows `busy, N queued`). `ctl` says so on
stderr and waits until the session reads the prompt, then prints the reply as usual. What the running turn prints
meanwhile is left out, and a question it asks is shown but does not end the wait. While a question is open, a sent
line that starts with `/` is a command, not its answer: answer with `reply`. A prompt dropped from the queue
(`/queue drop`, `/stop`, Up into the input line) ends `ctl` with status 1. `steer` and `restart` wait the same way.


A session started without `--listen` can open its socket later with
`/remote-control [PATH]` (alias `/listen`, like Claude Code's), and close it with
`/remote-control off`. `/rename [NAME]` renames the session (without NAME a funny one is made up, as one is at start when no `--name` is given) for
`phalanx-ctl -s NAME`. The status line shows `remote: NAME` while the
socket is open.

Several sessions can listen at once (each has its own socket); `--name` tells
them apart, a duplicate name gets `-2`, `-3`, ... With no matching session
`phalanx-ctl` waits for one to appear (a note on stderr says so, `-t SECS`
bounds the wait, default 600) - it never starts one itself.

`send` exits 0 when every submitted line has been handled, 3 when the session
waits for the user at the terminal, 124 on timeout (`-t SECS`, default 600;
the session keeps working). The wire format (plain input lines, one JSON event
per line out: `hello`, `accepted`, `output`, `waiting`, `ready`, and for approvals `ask_open`, `ask_resolved`; a client
answers one with an `ask_reply` JSON line, from `phalanx-ctl reply` or the web page) is documented
at the top of `lib/agent/control-socket.js`; `--json` makes `phalanx-ctl` print
the raw events.

- The model's `run_command` approval (`[y/N]`) and `ask_user` questions are
  never answerable over the socket: a remote line sent meanwhile is queued
  behind them, and `send` reports exit status 3. Only the terminal user
  approves commands.
- Access is by file permissions only (same user): do not point `--listen` at a
  world-accessible path.
- A remote line sent while you are typing discards your half-typed line.

## Web console (`phalanxd`)

`phalanxd` is a web page for the `--listen` sessions of one user: browser <-> websocket <-> the sessions' unix sockets.
It is `web/server.js` run by qjsm (no Bun needed), as a runit service. Loopback only: `127.0.0.1:8099`.

```sh
cmake -S . -B build && cmake --install build   # puts the service in /var/service/phalanxd and the web files in share/phalanx/web
sudo ln -s /var/service/phalanxd /etc/service/phalanxd   # enable it (runsvdir watches /etc/service)
sv status phalanxd                              # state
sv restart phalanxd                             # by hand; `cmake --install` already restarts a running one
```

- Options of the install (`cmake -D`): `PHALANXD_SERVICE_DIR` (empty: web files only, no service), `PHALANXD_USER`
  (default roman; the sessions' sockets are his), `PHALANXD_HOST`, `PHALANXD_PORT`.
- By hand, without the service: `qjsm web/server.js -H 127.0.0.1 -p 8099` (`--help` lists the options).
- The log is `/var/service/phalanxd/log/main` (svlogd). In `ps` the process shows as `qjsm .../web/server.js`.
- Installable app (PWA): `manifest.webmanifest`, `sw.js` and the icons make the page installable (Chrome/Edge: install icon
  in the address bar; Android: "Add to Home screen"). Browsers allow it only on `localhost` or over HTTPS: behind nginx
  (`location ^~ /phalanx/` with the websocket upgrade headers) all URLs are relative, so it works under that prefix.
  Offline it shows the cached shell (no sessions).
- Login: the page asks for a token once, then keeps a year-long cookie (`HttpOnly`, `SameSite=Strict`, `Secure` behind
  https), shared with the installed app. The token is `~/.config/phalanx/web-token`, made at the first start;
  `qjsm web/server.js --show-token` prints it. Delete the file and `sv restart phalanxd` to log every browser out.
  `--no-auth` turns the login off (development).
- Design: `doc/17_ARCHITECTURE.md`, "phalanxd service", "Web console login".

### Command forms

`/brief`, `/handoff`, `/agent`, `/monitor` and `/review` have a form in the terminal and on the web page; both write the command line, and
typing in the line updates the form.
A form starts from the values last used in the same session.

`/config set dialogs false` turns them off, at once. In place of the form, the command's help shows in a pane under the
typed line (`/agent`, `/planner`, `/review`, `/brief`, `/handoff`, `/config`; Esc closes it), and `?` prints it. Tab
completes their arguments and option values. A bare `/brief` or `/handoff` runs, a bare `/agent` or `/review` prints
its usage.

- web: type the command and a blank, or send it bare; `Send` runs the line shown
- terminal: a bare command opens the form (Enter runs, Esc cancels); under a typed line, `↑` `↓` or `Ctrl-X f`
  move into it (a recalled, unedited history line keeps `↑` `↓`); a multi-line buffer collapses to one line. Needs a
  qjsm with `terminal/form`; without it the old dialogs stay

## REPL commands

A number given to a command (a size, a count, a limit) takes `k` (1024) or `M`: `/brief explore max-chars=64k`,
`/budget 200k`, `/limits set readBytes 128k`.

- `/planner MODEL [name=value ...] GOAL` - a second model plans, the session's model edits: the planner reads the
  project only through the harness, sends bounded tasks (files, `file:line` anchors, a check command), and gets the
  check result and the diff back to accept or redo. For a file too long to read whole it can ask to `condense` it, which the session's model does. `bridge:deepseek` / `bridge:gemini` is a web chat through
  chat-bridge, in its own Chrome on port 9223 (sign in there once). `mode=manual` (default) asks before every
  message, task and patch (Yes, Yes and stop asking, No; "stop asking" also holds after a restart, until a new `/agent MODEL`), `mode=auto` sends by itself and lets the planner watch a
  running task (with `allow=` naming `interrupt`): every 4th round, and after errors, it gets the worker's reasoning,
  replies and tool calls since the last time, and may steer or stop it. `may=write_tests,build,testsuite`
  by default; `install`, `commit`, `push` only when named. `cap=N` is the tokens one worker run may use (default
  100000, at most 1000000; a worker whose requests are 20k gets five with the default). Files named in `.phalanx-never-send` (globs, `=text`
  lines) are never sent. Transcripts are in `~/.cache/phalanx/planner/`. `style=readable` (default) keeps the web
  chat followable: a few plain sentences from the planner and a `»` headline on each message; `style=terse` leaves
  both out.
- `/agent set [ID] live=on|off` (also `live=on` when opening, popup: the lamp button) - replies of the web chat
  take effect between runs too: what you type there and it answers with a request is run. Looked at every 5 s
  while nothing else runs. `/agent replay ID new` is what that queues.
- `/agent bridge:SITE role=reviewer` tells the chat once that it no longer plans, with the newest turns; its
  suggestion is offered as after a `/review`.
  It then follows the main model lap by lap (`monitor=on on=rounds:4`): each lap holds the turns, the check state
  and the diff of what was written. Its nudges are sent to the model and it may stop the turn on its own; clearing
  the context and taking the task over as planner ask you first.
- `/agent set [ID] tools=emulated|recon write=files|heredoc style=readable|terse` - switches an open planner while it works; the next
  message says so first. With `tools=recon` it explores by ```` ```sh ```` blocks instead of tool calls, and you are
  asked first (`mode=auto` too); a path outside the project and the scratchpad is asked about each time.
  The question before any agent shell script says whether it writes (a dry run) and offers ALWAYS for read-only
  scripts, and for the others also ALWAYS read or write (`doc/38_AGENT-SYNC.md`).
  `write=heredoc` asks for files as `cat > PATH <<'EOF'` blocks instead of code-fenced file blocks (`files`, the
  default, which the web chat offers as downloads); they are shown as diffs and asked about
- `/monitor ID recap` - as `/monitor ID`, and sends what the agent has not seen as one report, cut to `max-chars`.
  The status pane says `in sync`, `N messages behind` or `never synced`
- `/agent MODEL monitor=on` - the planner is sent every turn of the main model once it is over: the prompt, the
  replies (`monitor-replies=off` leaves them out) and the tool calls with their results (`monitor-tools=off`). The
  report goes out in the background, so your next prompt does not wait; an "ok" is one dim line, anything else a
  panel. `mode=manual` still asks before each report
- Turns typed by hand into a planner's web chat do not stop it: the next message goes on after the chat's last
  reply (`mode=manual` asks first). A task asked for in such a reply is not run
- A planner on a local model (`/agent ollama:MODEL ...`) is loaded and warmed up in the background when it is
  opened, and stays loaded (`keep_alive: -1`) while open. Closing the last agent on the model hands it back to
  Ollama's 5 minutes. Quitting or `/restart` leaves it loaded, so it does not load again
- A new planner is `agent-N` with the lowest number no open one has; `name=critic` gives it that id instead, for
  `/say`, `/review`, `/view` and `/agent`. A name already open is refused. A free number is used again, also one a
  closed planner had: its `/say` then means the new one
- `act=show` (default) only shows the advice; `act=ask` proposes it as your next prompt (Enter sends it); `act=auto`
  sends it itself, into the running turn if there is one, at most 3 times without a prompt of yours
- `on=rounds:N` also reports every N tool rounds of a long turn; `on=turn` is the default
- an `on=turn` or `on=rounds:N` you said holds in `mode=manual` too, which asks before each report. It also has the
  planner check its own worker run: every N rounds, with `on=turn` only on trouble. On an open planner:
  `/monitor agent-1 rounds:4`, from its next worker run
- `/monitor [MODEL | ID] [off] [show|ask|auto] [turn|rounds:N] [replies] [tools]` - the same in plain words:
  `/monitor ollama:lfm3` opens a monitoring planner, `/monitor agent-1 auto rounds:3` changes it, `/monitor agent-1
  off` stops. No ID: the only open agent. `replies`, `tools` send only what is named.
  `replies=N` `tools=N` (arguments) `results=N` `reasoning=N` cap each part in characters: 4000, 200, 800, 0.
  `role=` and `system=` (`"TEXT"` or `@FILE`, also on `/agent`) are the agent's system prompt; a web chat only
  gets it with its first message `/monitor` alone lists
- `/plan-take [FILE]` - lists what a planner reply asks for (tasks, calls, file blocks and whether they apply);
  the reply is `FILE`, pasted after the command, or the clipboard. Nothing runs.
- `/agent monitor` - who monitors and how. `/agent monitor agent-1 [on|off] [act=...] [on=...]` changes it on an
  open planner (`act=` and `on=` switch it on; the id alone: the other way round)
- Every `/agent ...` line and `/planner MODEL GOAL` run at once, also while the model or a planner is at work (the
  bare `/agent` form waits). With one agent open,
  `show`, `monitor` and `close` need no ID. Closing an agent cancels its run
- Only one agent at a time per `bridge:SITE`: its web chat is named after the session, so a second one would
  write into it. `/agent bridge:SITE ...` replaces the agent that holds it: same id, the options as typed (those left
  out are back at their defaults), its queued tasks are gone; `chat=resume` (the default) stays in the web chat.
  `/planner`, `/review MODEL` and `/say` of a closed agent refuse and name the holder
- `/say` is never queued. A planner waiting for a reply gets the text at once, in place of that reply; one that runs
  a task gets it with its next message
- An agent stays part of the session until `/agent close`: after `/restart`, or a later start in a terminal, it is
  open again with its model, options and monitor setting. A web planner resumes its chat; an API or local planner
  goes on with its conversation. `/agent close` forgets it.
- Replies a web chat holds that never reached the harness (disconnect, restart) are read back when its agent is
  opened and acted on as if they had just arrived: same confirmations, results sent in one message. A cut reply
  is never run. `/agent replay agent-1 [N]` does it by hand with the chat's last `N` replies (default 1)
- `/agent delete agent-1` deletes the agent's web chat on the site and closes the agent. It asks first, also in
  `mode=auto`, and cannot be undone. A site chat-bridge cannot delete on keeps the chat and the agent
- `/say agent-1 GOAL` - short for `/agent say agent-1 GOAL`; `/agent list` shows the ids
- The main model can ask an open agent itself: `spawn_agent` with `model` set to its id puts the task into that
  agent's chat as it is and returns the reply. With `/agent bridge:gemini chat=URL` first, the session's model
  talks to the web chat you have open. In `mode=manual` each such message is shown and asked about
- A closed planner, also after `/restart`, is opened again by `/say agent-1 GOAL` (or a bare `/say agent-1`, which only
  opens it) with the model and options the session last used for that id; `chat=new` is not repeated, its chat is
  resumed. A new planner may take a closed one's number.
- a command that only shows something takes `to=` too: `/brief show to=main`, `/diff to=agent-1`,
  `/status to=*`, `/run git log -3 to=@` (also `/files`, `/context`, `/log`, `/ledger`, `/usage`, `/agent list`
  and the like). What it prints is sent as background to acknowledge, not as a goal
- each send is an event in the log (`➤ send output of /diff to=@ sent to main`, `/events send`), one per target
- whatever `to=` sends is framed: one line saying it is the output of a harness command, with the whole
  command line, then the output: in a code fence naming its format (`json`, `diff`, `markdown`, a
  language) when one is detected, plain text without a fence
- `to=main` (or `to=@`) on all these commands sends it to the session's model as a prompt of its own, `to=*` to
  the session's model and then to every agent of the session, one after the other; Esc stops the rest. The
  command runs once
- `to=ID` on `/brief`, `/handoff`, `/report`, `/triage` or `/export` sends what the command made to that agent,
  as `/say ID` would: `/report 3 to=agent-1`. A brief is the exception: a brief is not a goal, so it goes as
  background the agent only acknowledges, and the goal is given afterwards with `/say`. `ID` is an open agent or a closed one `/say` can open, checked before
  the work starts. The command does its usual work too; `/handoff` and `/export` ask no question about where the
  text goes. A `to=` after `msg:` or in quotes is text
- `/say agent-1 msg:since:2p` - send those messages of the context to the planner.
- `/say agent-1 4` - send the text of `/view 4` to the planner again and go on with its tasks, when a message never
  arrived; press Esc first if the planner is still waiting. `/say agent-1 4 5 7` sends several panels in one message,
  each under its title
- `/review` - a form for the reviewer and what goes in: `history=all|none|N`, `include=prompts,calls,replies,reasoning,checks,output` (all but `reasoning` by default),
  `files=session|all`, `note="..."`, `mode=`, `max-chars=`; the diff is always in
- `/review agent-1|MODEL [name=value ...] [FILE ...]` - the planner gets the turns in short, the checks and the
  diff of the files the session wrote (or FILE ...); the newest turn's reply goes whole, its reasoning (when
  asked for) up to 4000 characters, and approves with a commit message the harness commits, or says
  what to fix
- a review that does not approve names the gaps. `plan=ask` (the default) then offers a planner round that
  looks into them and closes them, or to write them as tasks; `plan=yes` starts the round unasked,
  `plan=no` neither. In `mode=auto` nothing is asked. `tasks=NAME` (`yes`: named by the time) writes
  `handoff/NAME/` with `prompt.txt`, `status.md` and one task per gap; `@handoff/NAME/prompt.txt` runs them
- a goal that names `@FILE` sends the file along, whole (not a secret or never-sent one)
- `/agent MODEL [name=value ...]`, `/agent say agent-1 GOAL`, `/agent list|show agent-1|close agent-1` - the same
  planner; after `/planner` it stays open too, so a second goal goes on in the same chat.
  A web planner goes on in the chat titled with the session name (`chat=resume`, the default); `chat=new` starts
  another one, which is the session's chat from then on.
  `chat="TITLE"` or `chat=URL` takes over a web chat you made (by title it has to be open in a browser with a debugging port
  on this machine, or be in chat-bridge's record).
  In such a chat the first `done` is doubted until the planner has looked at the project, except for a goal that
  only asks for a reply (`hi! answer with BLAH`).
  Bare `/agent` is a dialog that writes the line.
- `/undo [context]` - after `/clear msg:` or `/compact msg:`, with nothing prompted since, puts those messages back
  (`context`: the newest removal at any time); otherwise restores every file the model changed while handling the last prompt
- `/diff` - `git diff` of the project
- `/each <cmd> :: <task>` - run `<task>` once per output line of `<cmd>` (`{}` = the item), each in a fresh conversation
- `/reset` - clear the conversation history (keeps the initial project scan);
  the changes pane (Alt-1) is emptied
- `/think [detect|on|off|auto|low|medium|high]` - show or set model thinking for the next turns, saved with the session
- `/bounded [on|off|auto]` - bounded task guard: `read_file` capped to 120 lines, `cmd` read as `command`, bare `/tmp`
  paths refused; `off` lets `read_file` return whole files, `auto` follows the model profile
- `/redraw` - clear the screen and draw the transcript, panes and input again
- A prompt sent to the wrong session: `/clear msg:68-` (its number is in `/context`) takes it and all after it out.
- `/clear msg:SELECTION` - remove only those messages (see `/copy` below for the selections). They are listed and
  confirmed first (`v` reads them in full in the pager); a tool call goes with all its results, the system prompt
  stays. `/undo` puts them back.
- `/clear` - wipe the conversation history completely, including the
  initial project scan; the changes pane (Alt-1) is emptied too
- `/stop` - the whole-loop stop at once (like Ctrl-C ×2 or Esc ×3): the running request, the queue and the sub-agents end, and the line says what was stopped; it is never queued. `nothing to stop` when idle
- `/exit` / `/quit` - quit (Ctrl-D also works)
- `/help` - list commands; `/help COMMAND [SUBCOMMAND]` explains one in depth (`/help brief recon`). Tab offers file names only where a command takes one
- `/keys`, `/shortcuts [word]` - the keyboard shortcuts (see "Keyboard shortcuts" above)
- `/apply DIR|TASK-FILE` - handoff tasks that ship a finished patch, run as a
  script; the model is asked only when a step fails (`doc/33_APPLY.md`).
- `/apply ` then a paste - JSON tool calls or a shell script: shown as tool
  calls (a script is dry-run first), asked for once, then run.
- `/run <command>` - run a shell command yourself, immediately - no model
  round trip, no approval prompt (that's only for the model's own `RUN:`
  requests - see above)
- `/status` - model/connection/session info, and the shared chat-bridge: PID, port, uptime
- `/model [NAME|list]` - show the model in use; `NAME` switches to another installed model (`ollama list`; never pulls one) and keeps the conversation, the prompt and `phalanx-ctl list` follow; `list` shows the installed ones. Also works over `--listen`.
- `/model pin [MASK]` - automatic switches (skip, standby, takeover, failover) go only to matching models, even
  with `--no-failover`: without `MASK` the whole model list of `/model a,b,c` when the model in use is on it, else that model, under any provider; `MASK` is a name, a glob (`qwen*`) or a comma list of them (`skip`, `unskip`, `when` and
  `explore` take lists too). A pattern narrows by capability: `deepseek* -tools +image` (`+tools`, `+img`, `+aud`,
  `+vid`, `+emb`, `+dec`, `+srch`, `+fus`; `-` is the opposite), also in `/model PATTERN`, `/model a,b`, `skip`,
  `unskip`, `list` and `explore`; under a pin that says `-tools` no tools are offered to the model; a
  model that does not match is switched away from. Saved with the session; `/model unpin` lifts it.
- `/config session noFailover on|off` - stop or allow all automatic switching in this session, at once.
  - `/model list` - table of the available models: number, name (coloured by strength tier, violet strongest to green weakest or unknown; on a gateway the strength column is the gateway's intelligence score in percent, else guessed from the name), provider, strength label, advertised token limits and status. Models on cooldown are left out until it ends.
  - `/model caps [FILTER]` - per capability (`tools`, `img`, `aud`, `vid` read; `imggen`, `vidgen`, `tts`, `stt` make) how many models have it and which; a model's name alone lists its tags, a bare tag (`img`) reads as `+img`. Tab completes tags and models. From the endpoint's model list, Ollama, the gateway dashboard and probes (`doc/09_MODALITIES.md`).
  - `/model skip [PATTERN]` / `/model unskip [PATTERN]` - put the model in use (or the one the gateway last routed to, or every model matching `PATTERN`; `kilo/qwen*` takes a provider, and skips only models no other provider serves) on a 10 minute cooldown and switch to the next best model that is not skipped; `unskip` lifts it. Skipped models are left out of automatic selection. When a gateway answers "All models exhausted" (429 routing_exhausted) or that every route failed upstream (502 upstream_failed, empty completions), the round does this by itself and asks again (up to four skips a round).
  - `/model GLOB` (a pattern with `*`, e.g. `qwen*`) - switch to the first matching model; repeating the same pattern cycles through the matches.
- `!COMMAND` - at the start of a prompt: run the shell command yourself (merged stdout and stderr, shown with a `$` prefix), hand the output to the model as a `run_command` result that names the command, and start a model round at once so the model reacts to it.
- `/screenshot [FILE]`, `/record [FILE|off]` - the screen as text, the terminal as a cast, see
  [Screenshot and recording](#screenshot-and-recording).
- `/image [options] PROMPT` - makes or edits a picture, see [Images](#images).
- `/copy [N|#N|ID|msg:SEL]` - puts the raw text of panel N (the last one), or everything from planner ID, on the clipboard
  without opening the pager. `/copy 4 5 7` puts several panels there, each under its title.
  `/copy msg:5` (`msg:3-7`, `msg:1,4`) takes messages of the context, numbered as `/context all` lists them;
  `/view msg:5` opens them. A message keeps its number after others are removed or compacted.
  After `msg:` also roles, patterns and filters (`24_CONTEXT-SELECTION.md`; Tab completes a filter, there and in
  `/context`):

  ```
  msg:since:2h              the last two hours
  msg:since:8:00pm          since 20:00
  msg:since:20:00 until:21:30
  msg:since:3p              from the third-last prompt to the end
  msg:until:3p              everything before it
  msg:since:2p until:1p     the second-last turn
  msg:user/last:3           my last three prompts
  msg:tool:run*/all         results of the run_* tools
  msg:all +diff -tools      by what a message holds
  msg:~"disk*full"          by its text
  ```

  A message without a time (from a session saved before times existed) matches every time filter.
  In the Tab box of `/copy` and `/say ID` several panels can be picked: Shift-↑/↓ selects a range, Space or Insert
  adds or removes one, Enter takes all marked (✓) rows. Not Shift-Enter: most terminals send it as plain Enter.
- `/export msg:SELECTION` - the same for those messages only.
- `/export tools [N] [as=text|openai] [-|clip|FILE]` - only the tool calls and their results, to give a planner chat
  that asked for them: the last N calls, without N all since your last message. `as=text` (default) is one
  `=== NAME ARGS ===` line and the output per call, `as=openai` the `messages` array with each call and its result.
  `msg:SELECTION` narrows it. `clip` copies, `-` prints, FILE writes; without any it asks.
- `/export` - export the whole conversation as a plain-text transcript (speaker labels, tool calls inline, nothing clipped): copy it to the clipboard when a clipboard tool is installed, or save it to `<YYYY-MM-DD-HHMMSS>-<session>.txt` in the working directory. Esc exports nothing.
- `/export FILE [msg:SELECTION]` - write the transcript to FILE, without a dialog (relative to the working directory, `~` works).
- `/export - [msg:SELECTION]` - print the transcript, without a dialog: `phalanx-ctl -s SESSION send '/export -'` returns it (`/context all` returns a one-line-per-message dump).
- `/done`, `/failed` - your verdict on the last task (the prompt and its `continue`s). `/ledger` shows it as `marked
  done` or `marked failed`, over any check's result.
- `/report [N|all] [by=local|main|MODEL] [session=NAME] [full] [json] [-|copy|save[=FILE]] [msg:SEL]` - a report of the last `N` turns (default 1), with `session=` of a saved session: the task, each turn's tool calls and replies, files written, time and tokens, and an overview. The overview needs no model: it is the last reply when that already reads as a report, else a count of what was done; `by=` has the local model, the model in use or a named gateway model write it. `-` prints the plain markdown (`phalanx-ctl -s SESSION send '/report -'`). While `/report` is being typed, the side pane (80 columns or more) shows the synopsis, what was found and chosen, and a preview; it goes when the line does. `/report ask [off|main|workers|all] [sections=done,changed,checks,open,task,decisions,next]` has the models end their turns with a report in that format (off by default; `main` is your prompts, `workers` sub-agents and tandem/planner workers), which `/report` then shows as the overview. Without `by=` it runs at once, during a turn too, and `phalanx-ctl send` gets the text back. The report also lists sub-agent runs, planner runs and what is open. `/agent say ID report:[N|all] TEXT` sends it to a planner with `TEXT`, `/handoff` gives it to its writer, and `/brief report [N|all]` keeps it as the brief's "Recent work" section, without a model. With `msg:SELECTION` (last on the line) the report has the turns that hold the selected messages, each whole. The data model: [26_REPORT.md](26_REPORT.md).
- `/route [list|smart|fast|cheap|reliable|balanced|auto|profile NAME|MODEL|new]` - freellmapi routing control, see [Routing](#routing-through-the-gateway).
- `/compact msg:SELECTION` - replace only those messages with one summary, the rest stays; asked first, `/undo` undoes it.
- `/compact [N]` - summarize the older turns now and keep the last `N` (default 3) verbatim, see [Compaction](#compaction).
- `model=NAME` on `/compact`, `/handoff` and `/brief` - that model writes this one run (`/handoff-model` stays as it
  is). Any provider: an installed ollama name, `ollama:X` or `ollama/X` is local (a missing one is refused),
  `groq:X`, `gemini:X`, `freellm:X`, `bridge:X` and the other prefixes go to that provider, any other name to the
  session's provider. Without `model=` the local default writes, as before. On `/handoff` it implies `local=on`.
- `/restart force` - restarts at once: cancels the running request (the interrupted turn stays in the conversation), skips the startup check and keeps the session like `/restart`; a harness that fails at startup is replaced by the previous version.
- `/handoff-model [NAME|default]` - show or set, at runtime, the local ollama model that writes the summaries (`/handoff`, `/compact`, `/brief`, the failover handoff); Tab completes the models `ollama list` shows, a name that is not installed is refused. Saved with the session (a restart keeps it); `--handoff-model` and the `handoffModel` setting give the start value.
- `/brief from FILE [CHARS]` - FILE is a text that names other files (`~/Desktop/docs.txt`: one path per line, or prose); the harness extracts the paths, keeps the doc files (`.md .txt .rst`, README, TODO...; never source code), names only (depth 1), and the local model condenses those files only (no project tree, no scan). Not found paths are listed (`lib/project/brief-from.js`).
- `/brief` progress: in the TUI the log line of the file being condensed (or the explore round) ends in a bar that fills by an estimate of that step (its characters over the speed learned from the earlier steps) with "~12s left"; it freezes into a plain line when the step ends (`lib/tui/fluent-progress.js`).
- `/brief [explore|recon|condense|show|save [FILE]|copy] [CHARS|refresh] ["FOCUS"] [model=NAME]` - a local model (`/handoff-model`) writes a brief of the project, which replaces the automatic start scan as the project context (8% of the model's window in characters, 1500 to 12000, or `CHARS` / `max-chars=N`). `explore` (the default) reads with `list_directory`, `grep` and `read_file`, starts with the top 3 documents read (`preload=N`), has at most 6 rounds and falls back to `recon`. `recon` has the harness gather the facts (filtered file list, self references and URLs with `ctx=N` lines around them, file heads) and makes one call without tools. `condense` condenses every documentation file (slow, cached per project). `only=desc,arch,comp,state,tags` picks the sections. A text in quotes is the focus, `/brief explore "the /agent command, planner and monitor role"`: `explore` searches for it, `recon` adds the lines that name its words, and every section is about it (not with `condense` or `from`). TODO, BUGS, CHANGELOG and STATUS are read only with `state`, `state=off` wins. A directory with no `.git` that holds many repositories gets one line per repository. `/brief ?` is a dialog that writes the line.
- `/handoff [...] msg:SELECTION` - write the document from those messages only (not with `replace=on`). `msg:` takes
  the rest of the line.
- `/handoff for=planner [out=clip|FILE|-] [GOALS]` - the first message for a planner you drive by hand (a web chat):
  its rules, this project's file list, your goals, the lessons recorded for the worker model, and the request to
  start with recon. The harness writes it, no model is called. The rules are `~/.config/phalanx/planner-handoff.md`
  when that file exists (your own handoff prompt goes there), else a short built-in set. File names of
  `.phalanx-never-send` are left out. `out=` not `to=`: `to=ID` sends it to an agent of this session.
- `/handoff [local=on] [model=NAME] [size=N] [replace=on] [TEXT]` - writes a document for another assistant that has seen neither the conversation nor the files (a web chat such as Gemini, another model): the model in use (e.g. a gateway model) writes it from the conversation and may take tool rounds to read more files first when the knowledge is not in the conversation yet (names, signal flow, parameters, formulas, no history). `TEXT` says what to keep and is put at the top as the instructions for the reader. About 24000 characters, `size=N` changes that. Afterwards it asks, like `/export`, whether to copy the document to the clipboard, save it (`<date>-<session>-handoff.txt`), both or neither (not asked when input is piped). The conversation is left as it is (the question and the tool rounds are dropped again), `replace=on` swaps it for the document. `local=on` has the local summarizer model (`/handoff-model`) take notes from the results already read instead, without tool rounds or gateway use; this is also the fallback when the conversation does not fit the model's window or the model fails or answers too short. Without a `/handoff-model` choice these notes are taken by `lfm3` when it is installed. A read of a file that a later read covers is skipped. Each line `summarising old result 277/304 (edit_file a.c, 743 chars)` names an earlier call whose saved result is read; nothing is run again. Esc cancels. `/handoff ?` is a dialog that writes the line.
- `/fallback [MODEL|off]` - show, set or clear the fallback model (`--fallback-model`) used when the current one fails.
- `/provider [NAME]` - show the provider; with a name, restart into that provider (see `/restart`) with the conversation kept. `--model` is dropped, the new provider's default applies.
- `/restart` - start a new process with the same command line and the current session (messages, model, mode, fallback model, skip list), in the same terminal.
- `/tools [auto|on|off|emulated|probe]`, `/stream [on|off]` - list the model's tools and set how it gets them (native, as text, or chat only; `doc/05_TOOL-MODES.md`), show or toggle streaming
- `/mode [NAME]`, `/verbose [on|off]` - see [Terminal interface](#terminal-interface-tui)
- `/usage`, `/last [N]`, `/requests [N]`, `/gateway [usage|status|providers|forecast|quota|models [FILTER]]` - where requests went and what they cost; `/gateway status` probes the gateway and shows which providers answer and how many of their models are not exhausted (also printed at startup), see [Free models through freellmapi](#free-models-through-freellmapi---provider-freellm)
- `/system` - print the system prompt. It can also be changed mid-session
  (`/clear` removes it along with everything else; `--failsafe` starts
  without one, but still never gives the model tools):
  - `/system default` - set it to the full default prompt
  - `/system default N-M` (or `N`) - only lines N..M of the default prompt
  - `/system <text>` - replace it; `/system +<text>` appends a line
  - `/system file <path>` - load it from a file
  - `/system off` - remove it

  `/reset` keeps whatever system prompt is set.
- `/files` - dump this session's file exchange (sent, received, diffs)
- `/context` - where the window goes: a grid and the tokens per category (system prompt, project scan, tool schemas, user, assistant, tool results, free space); also `/context usage`
- `/context SELECTION`, `/context save SELECTION [FILE]`, `/context copy SELECTION` - those messages in full, with the
  selections of `/copy msg:` (no `msg:` needed).
- `/context agent-1 [all|show|save|copy SELECTION]` - the same for an open planner agent: its turns, size and
  messages; `/split context` lists the open agents at its end
- `/context all` - inspect the full context about to be sent to the model
  (system prompt + project scan + conversation) - a one-line-per-message
  summary by default, or the raw message objects (`console.log`, so
  `inspect()`-formatted and colored on a TTY) when run with `-x`
- `/log` - same, but just the conversation so far (no system
  prompt/project scan)
- `/context find SELECTION` - the context view of the split pane lists only these messages (`~error`,
  `since:10m`); without `SELECTION` all of them again. In that view a click or Alt-Up/Down picks a message, Shift
  takes a range, Ctrl-click or Alt-S marks several, and Alt-I writes `msg:2,5-7` into the input line.
- `/context tools`, `/log tools` - only the tool calls and their results
  (one line each, with the message numbers of the full list)

## Compaction

A long session outgrows the context window (the status line shows the use
as `ctx NN%`). The older turns are then replaced by one summary, written by
a small local ollama model (`--handoff-model`, default `qwen3:4b-instruct`;
a plain digest of what was asked and which files were touched if it cannot
be reached), and the last `--handoff-turns` turns (default 3) stay verbatim
with long tool results clipped. The system prompt and project scan are
never touched. It is the same code as the failover handoff
(`lib/failover/handoff.js`).

- **Automatic**: before a request, when the estimated use (characters / 3.5
  plus the tool schemas) reaches `--compact-at PCT` (default 80, 0 = off)
  of the context window. The window is known for ollama (`--num-ctx`) and
  behind a freellmapi gateway (the model that answered); elsewhere nothing
  is compacted automatically. After a compaction the conversation has to
  grow by 20000 characters before the next one, so a conversation that
  stays large (one huge recent turn) is not re-summarized every round.
- **`/compact [N]`** does it at once, whatever the use.
- A long transcript is summarized in chunks (12000 characters each, the
  newest ten) and the chunk summaries together, so the start of a long
  session is kept, not just its end.
- Separately, old tool results are replaced by one-line stubs when the
  history outgrows the window (`elideOldToolResults`); it now uses the
  gateway's real window, not `--num-ctx`, which freellm ignores.
- An aborted or failed turn is rolled back by finding its own user message,
  not by an index, so a compaction in the middle of it cannot corrupt the
  history.

## Routing through the gateway

What the gateway reads from a request (freellmapi
`server/src/services/router.ts`, `resolveRoutingChain`): the `model` field
only. `/route` is the short way to set it:

| `/route ...` | model sent | the gateway does |
|---|---|---|
| `auto` | `auto` | its active fallback chain |
| `smart`, `fast`, `cheap`, `reliable`, `balanced` | `auto:smart` ... | every enabled model, sorted by that axis (`/v1/models` does not list these, so `/model auto:fast` was refused) |
| `profile NAME` | `auto:NAME` | a named chain from its dashboard (listed in `/v1/models`) |
| `MODEL` | the model id | exactly that model, **no failover to others** |

- `/route` alone shows what the current setting means, where the last reply
  was served (platform/model, fallbacks before it) and the sticky id;
  `/route list` is the table above with the profiles of your gateway.
- **Sticky routing**: every request carries `x-session-id: phalanx-...`,
  an id made at start and kept over `/restart`, so the gateway keeps one
  conversation on one route and can hand context over when it must switch.
  `/route new` starts a new id.
- **No exclusion**: the gateway has no way to say "not this model" in a
  request. `/model skip` while on `auto` therefore pins the next best model
  itself (and says so); `/route auto` hands the choice back.

## Provider failover (bad key, quota, outage, stale model)

When a request fails for a reason a retry cannot fix, the route is put out of
use for a cool-down and the same request (the whole conversation is kept) is
retried on the next candidate, without the user (`lib/clients/provider-fallback.js`,
`chatRound()` in `repl.js`):

| failure | cool-down | what happens |
|---|---|---|
| 401 / 403 (bad key) | 30 min, the whole endpoint | the local Ollama model takes over |
| 404 `model_not_found` / "no longer available" | the model, 12 h in the failover, 10 min in `/model skip` | the gateway skips that model and goes on with the next one |
| 402 / 429 (quota, rate limit) | 5 min | next model, then the local model |
| 5xx, timeout, connection error | 1-2 min | next model, then the local model |

A local Ollama model is a last resort only when you ask for it with
`--local-model NAME` (it must be installed); without that option a failure
never falls back to a local model. `--no-failover` turns the switch off. A switch is one line
(`openai/auto 401 Invalid API key -> ollama/qwen3:4b-instruct`), also an
event on the control socket (`phalanx-ctl monitor`), so it holds for
`phalanx-ctl send` jobs too. When every route failed with a limit or an
outage the round waits 30, 45 and 60 s (Esc ends the wait) and tries again
before it gives up with one line naming each route and why. HTTP errors are
one line (`OpenAI HTTP 401: Invalid API key`); the headers and body are
printed only in verbose mode (Ctrl-O). "the gateway ran out of models" skips
only the models of the exhausted providers that the gateway reports as
limited, and says why and when they are back.

### While a request runs

Commands that need no model call (`/context`, `/files`, `/system`, `/cd`,
`/model list`, `/help`, `/status`, ...) act at once, beside the running
request, typed or sent with `phalanx-ctl`; they are never queued.
`/model NAME` switches at once, cancels the running request and sends its
prompt again to the new model (the conversation is kept). A steering line
that is only `stop`, `cancel`, `abort` or `halt` (Ctrl-X Ctrl-S,
`phalanx-ctl steer stop`, or simply `phalanx-ctl cancel`) cancels
the request and is not sent to the model. A streamed request that shows
no first token or reasoning within `--first-token-timeout SECS` (default
90, 0 = off) is cancelled and fails over like an error.

## Sub-agents, restarting and failover on upstream errors

Added overnight on 2026-11-19 (commit 2fcdcc1, which had no description);
documented afterwards, and only read, not run - see TODO.md.

- **`spawn_agent`** (tool): runs a bounded task in an isolated conversation
  and gives only its final summary back to the parent. Arguments: `task`,
  optional `model` (another model for the sub-agent), `max_turns` (default
  10) and `read_only` (when true the write tools, `run_command`, `for_each`
  and `ask_user` are withheld). The status line shows the `sub-agent`
  phase while it runs.
- **`restart_harness`** (tool), `/restart`, `/provider` and **`--resume FILE`** (the state file they pass; see `-r` above):
  the model (or you) restarts phalanx with the same command line and
  the current session (messages, model, fallback model, mode, skip list).
  The new process runs in the foreground, this one waits and exits with its
  status. Safety, since the model may have edited the harness itself:
  - **The source tree**: it is the running one when `smoke.sh` sits next
    to `repl.js`, otherwise the `examples/phalanx` found at or above
    the project root (`--root`, `/cd`), so the installed `phalanx` run
    from a checkout works on that checkout. The edits, the system prompt
    note and the restart below all concern it; with none found the
    running script is only checked with `--help`.
  - **Check first**: the restart runs `smoke.sh` on the edited source
    tree. A failing check refuses the restart, the running session is
    untouched, and the failure output goes back to the model to fix.
    `smoke.sh` imports every `lib/**/*.js`, runs `tests/test-rawcolor.js` and starts
    the REPL in a pty (with `--listen`, plus `SMOKE_ARGS`) with a fixed
    command set. An installed copy that is told to restart then runs the
    source tree's `repl.js` and says so (`≋ restarting from the source
    tree ...`).
  - **Fallback**: a copy of what runs (source: `repl.js`, `ctl.js`, `lib/`
    in `examples/.phalanx-snap-PID`, the same depth so the relative
    imports resolve; installed: `bin/phalanx` and `lib/phalanx/` in the control
    directory, same shape; removed at exit, stale ones of dead processes purged) is
    run instead, resuming from a backup of the state, when the new process
    exits with an error within 15 seconds.
  - **Edits to the harness ask**: `edit_file`, `insert_above` and
    `write_file` on the source tree's files always ask first, also in
    `auto` mode and under `--yes`, and the answer is never remembered;
    `--self-edit` turns the question off for unattended runs. When the
    project contains the harness (for example `--root` at the repo), the
    system prompt tells the model how: edit in small steps, run
    `smoke.sh`, call `restart_harness`.
  - Every restart leaves the previous process waiting for its child, so N
    restarts mean N `qjsm` processes (QuickJS has no `execve`); they all
    end when the last one exits.
  - Identical tool calls within one turn are answered from the first
    result, but not after an edit or a command ran in between, and never
    for `restart_harness` and `spawn_agent` - so edit, `smoke.sh`, edit,
    `smoke.sh` works.
- **`--fallback-model NAME`**: model to switch to when the current one
  fails; also set with `/fallback`.
- **Failover on upstream failures**: besides rate limits and logins, a
  5xx status, a `timeout`/`gateway_error`/`upstream_error` code or a
  message such as "no response after", "timed out", "502", "503", "bad
  gateway" now counts as a model failure (`Failover.isUpstreamFailure`,
  `lib/failover/failover.js`). The note says "upstream failure" and the model is
  reported as `(MODEL: REASON - skipped for 10m)`.
- **Repeated tool calls**: results of identical tool calls within one turn
  are cached and returned again; rounds made only of repeats withdraw the
  tools (`MAX_REPEAT_ROUNDS`).
- `read_file` returns up to 64 KB (was 16 KB).

## Demo: writing a native QuickJS binding

A worked example of the kind of session this project is meant for -
asking the model to write a new native (C) QuickJS binding, grounded in
this project's own conventions rather than guessed from memory. Works the
same against any provider:

```sh
qjsm repl.js --provider ollama   # or --provider gemini / openai / bridge
```

Any prompt that looks like a binding request (contains "binding",
"native module", "quickjs module", ...) auto-attaches three small,
curated references before it's sent - no need to ask for them by name:
`examples/fib.c` (plain function export), `examples/point.c` (class
binding), and `reference/quickjs-binding-api.md` (a
~150-line cheat sheet excerpted from `quickjs.h`'s 1041 - the signatures
that actually recur across bindings, each with the ownership rule that
matters, grouped by concern: values/conversion, exceptions, classes &
opaque data, memory, ArrayBuffer in/out, module registration). The
attach is automatic only; there is no command to force it.

```
you> write a small native QuickJS module that binds compress2()/
     uncompress()/crc32() from zlib as deflate()/inflate()/crc32() -
     sketch the JS-facing API first, then implement it
```

A reasonable turn from here looks roughly like:

1. A one- or two-line API sketch as plain text before any C - e.g.
   `crc32(data): number`, `deflate(data): ArrayBuffer`, `inflate(data,
   expectedSize): ArrayBuffer` (`uncompress()` needs the caller to
   know/guess the output size up front - worth the model noticing and
   asking about, or documenting a "guess, retry larger on `Z_BUF_ERROR`"
   fallback).
2. `READ: /usr/include/zlib.h` (or `LIST: /usr/include`) - the real
   `compress2()`/`uncompress()`/`crc32()`/`compressBound()` signatures,
   found locally rather than guessed.
3. A `File: examples/phalanx/zlib-binding.c` block with the binding -
   grounded in the auto-attached `point.c`/cheat-sheet shapes (§ above)
   for the class-vs-plain-function boilerplate and the `js_malloc` +
   `JS_NewArrayBuffer(..., free_func, ...)` pattern for the compressed-
   output buffer.
4. Compiled and smoke-tested standalone - **not** through this project's
   own `CMakeLists.txt`/`build/` (that pulls in libwebsockets and a
   multi-minute link for something that needs none of it):
   `RUN: gcc -shared -fPIC -I<quickjs-source-dir> -o zlib-binding.so
   examples/phalanx/zlib-binding.c -lz -DJS_SHARED_LIBRARY`, then
   `RUN: qjsm -e 'import("./zlib-binding.so").then(m =>
   console.log(m.crc32("hello")))'` - real output shown before it's
   called done, same as `point.c` itself verifies (`new Point(3,4).norm()
   === 5`, no CMake involved).
5. `RUN: git diff --stat` / `RUN: git status` - a sanity check on what
   actually changed, same as a human would before considering a change
   finished.

None of this is scripted or special-cased in `repl.js` beyond the
auto-attach step above - it's the same `LIST:`/`READ:`/`RUN:` loop (see
above) the system prompt already describes generically, plus the system
prompt's own explicit "writing a new native (C) binding" guidance
pointing at these same steps. A smaller/less capable local model may need
more nudging in the prompt itself to actually follow through on every
step (verify via `RUN:` instead of just describing code, in particular)
than a larger hosted one does - see `TODO.md` (section 3, "Context, compaction, handoff") for the broader
"push the model harder toward using the harness" gap this demo exercises
end to end.

## Notes / limitations

- Replies stream token by token by default; `--no-stream` (or `/stream off`,
  or `stream` in `settings.json`) prints the full reply at once.
- File detection is a best-effort token scan (`lib/project/file-refs.js`), capped
  at 20 files / 1&nbsp;MiB total per prompt so a broad glob can't flood the
  request; skipped matches are reported.
- File writes reject any path that would escape `--root` (`../..`, an
  absolute path, `~`) - see `isSafeRelativePath()` in `lib/project/file-blocks.js`.
- The "only emit a `File:` block when asked" instruction in the system
  prompt is just that - an instruction. Smaller/less-steerable models may
  still emit one unprompted on occasion; review `modified: path` lines
  before trusting them blindly, same as you would any AI-applied edit.

## Prompt queue and skipping exhausted providers

- Enter while the model works queues the prompt (`/queue` lists the queue,
  `/queue drop N` and `/queue clear` remove entries; the status line shows `N
  queued`). `/queue flush` cancels the running request and sends all queued
  prompts now, in order; `/queue next` sends the front prompt now (Ctrl-C and Esc keep the queue; Up at an empty prompt pulls the newest back); `/queue pick N` sends only number N and keeps the
  rest queued. Ctrl-X Ctrl-S sends the typed prompt now (it goes first, the
  running request is cancelled, the queue follows); on an empty line it does
  what `/queue flush` does. The queue lives in memory only: it is not saved
  with the session or a restart, and a start is always idle.
- When the gateway ends a request with "All models rate-limited ... Attempt
  trail: ...", the next bare `/model skip` skips every model of the
  providers named in that trail, not only the last one.

## chat-bridge as a backend

`Gateway` (lib/gateway/freellm.js) answers for both a freellmapi gateway and a
chat-bridge: `/v1/usage` says which one (`source: "chat-bridge"`, `gateway.kind`,
`gateway.isBridge`). For a bridge, `/gateway usage|providers|forecast|models`
work as they are, and `loadAvailability()` (lib/gateway/availability.js) builds the same
picture from the bridge's own endpoints: a site is a model and a provider at
once, a site that hit its limit is blocked until its cooldown ends (`/gateway
limits`, `/gateway limited`, `/model list`), its learned request budget stands
in the day window. `gateway.hasLimits` (a dashboard session or a bridge) guards
what needs per-model limits. `/route` works for a bridge (`auto` and `auto:smart|fast|reliable|cheap|balanced`, a pinned site; no named profiles), the session id keeps a conversation on its site, and `--provider bridge` starts on `auto`. Not for a bridge: `/proxy`, `/gateway
login|quota`. The standby and delegation
discovery skip sites that cannot call tools. A plain `--provider openai` against
a bridge URL (`OPENAI_API_URL`) works the same as `--provider bridge`.
