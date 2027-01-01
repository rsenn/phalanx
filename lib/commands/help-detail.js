/* help-detail: the long explanations behind `/help COMMAND [SUBCOMMAND]`.
 *
 * ```js
 * helpFor('brief');          // { title: '/brief', text }
 * helpFor('/model skip');    // the subcommand, under its command
 * helpFor('nosuch');         // { error }
 * ```
 *
 * TOPICS: command (no slash) -> [text, { subcommand: text }]. Lines are
 * written at most 72 wide, the panel does not have to wrap them. The usage
 * lines of a topic come from HELP_TEXT, so they are stated once.
 */
import { HELP_TEXT } from './help-text.js';

const ALIASES = { quit: 'exit', shortcuts: 'keys', listen: 'remote-control' };

const TOPICS = {
  reset: [`Forgets the conversation but keeps the system prompt and the project
context that was read at startup (or by /brief). Use it between two
unrelated tasks in one project: the model starts fresh without reading
the project again. /clear drops that context too.`],
  clear: [`Wipes the whole conversation, the initial project scan included, and
resets the triage counters of the session. Only the system prompt stays.
Use it when the project scan is stale or in the way; /brief builds a new
context afterwards.`],
  cd: [`Changes the directory the model works in. File references, file writes
and run_command follow it. The argument takes ~ and ~user; "-" goes back
to the previous directory. The system prompt and project scan are
updated to the new root. Tab completes directories only.`],
  stop: [`Ends everything at once: the running request, the queued prompts and
every sub-agent, and says what was stopped. It is never queued itself.
Same as Ctrl-C twice or Esc three times.`],
  exit: [`Leaves the program (also /quit, or Ctrl-D on an empty line). The
session is saved; starting again with the same name resumes it.`],
  help: [`/help lists all commands in sections.
/help COMMAND explains one command in depth.
/help COMMAND SUBCOMMAND explains one of its subcommands, for example
/help model skip or /help brief recon.
The leading slash of COMMAND is optional.`],
  keys: [`Lists the keyboard shortcuts. A word shows only the sections whose title
contains it, for example /keys split or /keys theme.`],
  split: [`Opens a second pane right of the transcript (the terminal needs 80
columns). /split alone toggles it. %N sets the pane to N percent of the
width; dragging the divider with the mouse does the same. F2 and Shift-F2
step through the views, Alt-1 to Alt-8 pick one, Alt-0 closes it.`, {
    diff: `This session's file changes as numbered diffs, newest first (default).
Alt-G shows the project's ChangeLog, if it has one.`,
    git: `git diff of the project, refreshed after each turn. Alt-O shows only
its diffstat, Alt-G git log, Alt-E the whole diff again.`,
    status: `What happens now: phase, the current request (route, bytes, time to
first token), sockets with their traffic, memory, local work.`,
    net: `One box per TCP connection: state, rates, the request on it, progress
and a peek at what flows. Also shows local models.`,
    proxy: `The gateway's proxy settings, the latency it adds and the time to the
response headers per platform. /proxy opens it.`,
    report: `The report of the last turn, as /report would print it; typing /report
shows the same pane for what is typed.`,
    quota: `The gateway's month budget and a meter per model and limit window.`,
    context: `Where the context window goes and the messages in it.`,
    off: `Closes the pane.`,
    next: `Switches to the following view.`,
    prev: `Switches to the preceding view.`,
  }],
  proxy: [`Manages the SOCKS proxy the gateway uses for upstream requests. Alone it
shows the settings, the latency the proxy adds and the time to first byte
per platform. Keyless providers count quotas per IP address, so another
exit address can free them.`, {
    on: `Sends the session's model through the saved proxy URL, on every provider
that serves it, even with the global switch off (needs a dashboard session).
Every session that uses the model gets the same route.`,
    off: `Sends the session's model directly. A platform in the gateway's
PROXY_REQUIRED_PLATFORMS is refused then.`,
    inherit: `Drops the model's own route: the global setting applies again.`,
    global: `global on|off: the proxy for all upstream requests of the gateway. The
URL stays saved. Effective from the next request.`,
    auto: `auto [on|off]: the harness proxies the keys that profit from another
address by itself and changes the exit when every keyless provider is
exhausted (at most every 10 minutes).`,
    probe: `Measures direct against proxied latency, median of 3 runs.`,
    exit: `Asks Tor for a new exit address (NEWNYM), shows the address before and
after, the models that could work again, and measures again.`,
    keyless: `keyless lists the keyless providers that are limited now.
keyless apply asks, then routes their keys through the anonymizing proxy.
keyless fix does the whole round: proxy the keys, new address, check that
it really changed, clear cooldowns, one request per provider.
keyless clear takes the keys off the proxy.`,
  }],
  view: [`Opens a panel full screen in a pager: /view N or /view #N shows panel N, /view alone
the last one; /view agent-1 everything that went to and came from that
planner. Arrows or j/k, PgUp/PgDn, Home/End, the mouse wheel; y copies
the whole text, s saves it to a file in the current directory, h turns
syntax highlighting off and on; q or Esc Esc goes back. Output that arrives meanwhile waits.`],
  screenshot: [`The screen as it is now (transcript, pane, input and status rows) as
plain text, colours stripped: on the clipboard, or in FILE (a new one;
~ and Tab work). Scrollbars and the context menu are not in it.`],
  record: [`Records the terminal as asciicast v2 (asciinema play FILE), by default
to TIME.cast here; an existing file is not overwritten. The status bar
shows "rec" meanwhile. It ends at /record off, exit and /restart, and is
written as it goes. Everything shown goes into it, secrets included.`, {
    off: `Ends the recording.`,
  }],
  image: [`Makes or edits a picture through the OpenAI Images API (model gemini-image, served by chat-bridge,
unless --model, /model image or PHALANX_IMAGE_MODEL names another). The options come first, the rest is the prompt. The
picture is saved under a name no file has yet and shown (preview needs timg). Each call spends quota once.`, {
    '-p': `FILE holds the prompt.`,
    '-r': `FILE is a reference for style, repeatable.`,
    '-e': `FILE, "last" or an attached [image #N]: the picture to edit.`,
    '-s': `WIDTHxHEIGHT (--size); not with gemini-image.`,
    '-n': `1 to 4 pictures (--count); not with gemini-image.`,
    '-m': `With -e: a PNG whose see-through pixels are the region to edit.`,
    '-o': `Where to save; a taken name is numbered.`,
    '--model': `Another image model, asked of the session's provider.`,
    '--open': `Also opens the picture in the desktop's viewer.`,
    list: `[TEXT] [since=D] [until=D] [chat=ID]: the images chat-bridge stored, TEXT searched in their prompts.`,
    info: `ID: its versions and the operations that did not finish.`,
    ops: `[STATUS]: failed and unfinished operations with their exact prompt.`,
    link: `ID[:N]: the Gemini chat that owns the image, and the file's URL.`,
    get: `ID[:N] [-o FILE] [composite] [refs] [open]: downloads a version, never over an existing file.`,
    refine: `ID[:N] [region=X,Y,W,H | -m MASK] [composite=on] [-r REF] PROMPT: edits a stored image (spends quota).
A region needs the newest version; composite=on keeps every pixel outside it unchanged.`,
    jobs: `The picture requests running now, with their numbers.`,
    history: `[N]: the last N (20) pictures made, with model, prompt, inputs and files, and today's count.`,
    cancel: `JOB: closes its connection; the quota is spent, the bridge may still finish it.`,
  }],
  copy: [`Puts the raw text of a panel on the clipboard without opening the pager: /copy N or /copy #N is panel N,
/copy alone the last one, /copy msg:5 (msg:3-7, msg:1,4) messages of the context as numbered by /context all, msg:since:2h the last two hours, msg:since:8:00pm, msg:since:3p from the third-last prompt on (msg:until:3p before it), msg:user/last:3, msg:all +diff ~error (kinds and text), /copy agent-1 everything that went to and came from that planner, /copy 4 5 7 several panels. In the Tab box Shift-↑/↓
selects a range and Space or Insert marks one. Needs a clipboard
tool installed (wl-clipboard's wl-copy, xclip, xsel or pbcopy); it says which one it used.`],
  mouse: [`on (the default): the wheel scrolls the transcript, select text with
Shift-drag. off: the terminal handles the mouse and selects text itself,
PgUp/PgDn scroll the transcript.`, {
    on: `The wheel scrolls; Shift-drag selects.`,
    off: `The terminal handles the mouse.`,
  }],
  'plan-take': [`Lists what a planner reply asks for: tasks, calls, or file blocks and whether they would apply.
The reply is FILE, the text pasted after the command, or else the clipboard. Nothing runs and nothing is
written; /apply PASTE runs a pasted reply.`],
  uptime: [`How long this process has run, since the start or the last /restart.
Acts at once, also while the model works.`],
  about: [`The startup panel again: version, model, endpoint, gateway, mode, root,
session name and log file.`],
  run: [`Runs a shell command yourself, at once: no model round, no approval
question. The output is shown only. Start a prompt with !COMMAND instead
when the model should see the output and react to it.`],
  apply: [`Runs the handoff tasks that ship a finished patch as a script: check,
apply, build and test, ChangeLog and TODO, commit, push. It asks once, and
the model is called only when a step fails. DIR takes the queue of its
status.md, a task file only that task (doc/33_APPLY.md).`],
  undo: [`Restores every file the model changed while it handled the last prompt,
including files it created. Changes made by run_command are not tracked.`],
  diff: [`Shows git diff of the project: what has changed so far, yours and the
model's.`],
  each: [`/each CMD :: TASK runs CMD, then runs TASK once for every output line,
each in a fresh conversation. {} in TASK is replaced by the line.

  /each ls src/*.c :: add a header comment to {}`],
  mode: [`Sets how much the model may do on its own. Alone it shows the mode.
Shift-Tab or Alt-Tab cycles.`, {
    plan: `Read only: list, read, grep, ask. The model answers with a plan.`,
    auto: `File changes and commands run without asking.`,
    manual: `Every file change and every command asks first, with a diff.`,
    edits: `File changes run, commands ask first (default).`,
  }],
  think: [`Sets model thinking (reasoning) for the next turns, saved with the
session and remembered per model name. Alone it shows the value.
on/off switch it, low/medium/high set the
effort where the provider supports it.`, {
    detect: `The default: on when the model says it can think, else off (Ollama).`,
    on: `Think before answering.`,
    off: `Answer without thinking.`,
    auto: `Send no setting at all, the model decides.`,
    low: `Little reasoning effort.`,
    medium: `Medium reasoning effort.`,
    high: `Much reasoning effort.`,
  }],
  attach: [`Puts the label of an image or audio file (png, jpg, webp, gif, wav, mp3) into the input line, so the
next prompt carries it. A relative path is taken from the project root.`, {}],
  noattach: [`Files named in a prompt are normally attached to it. on stops that,
off resumes it, no argument toggles. It acts at once, also while the model
works.`, {
    on: `Stops attaching named files.`,
    off: `Attaches them again.`,
  }],
  verbose: [`on shows full tool results and every request and response with all
gateway headers. Ctrl-O toggles it.`, {
    on: `Full tool results, requests and headers.`,
    off: `Short output.`,
  }],
  'remote-control': [`Opens the control socket so phalanx-ctl or Claude Code can type into
this session. PATH names the socket, off closes it.
/listen is the same command.

Command line of phalanx: --listen opens it at startup.`],
  queue: [`Prompts typed while the model works are queued (Enter). Alone, or list,
shows them. Up at an empty prompt pulls the newest back. Ctrl-X Ctrl-S
sends the typed prompt now and cancels the running request. The queue is
kept in memory only.`, {
    list: `The waiting prompts with their numbers.`,
    next: `Sends the front prompt now.`,
    clear: `Drops all waiting prompts.`,
    drop: `drop N removes prompt number N.`,
    flush: `Cancels the running request and sends all of the queue now.`,
    pick: `pick N sends only prompt N now.`,
  }],
  env: [`The environment variables this session records (API keys, masked).`, {
    forget: `Deletes the record.`,
  }],
  sessions: [`Browses the saved sessions: Enter loads one, i inspects it.`, {
    list: `Prints the saved sessions.`,
    prune: `prune [DAYS] deletes sessions unused for DAYS (default 30).`,
  }],
  theme: [`Edits the colour palette full screen with RGB sliders; every change shows
at once, s saves ~/.config/phalanx/theme.json.`, {
    list: `Prints the colours.`,
    reset: `Restores the default palette and saves it.`,
  }],
  rename: [`Renames the session, which phalanx-ctl -s NAME uses to pick it. Without
NAME a name is made up.`],
  model: [`Shows or chooses the model. NAME may be a number from the list, a name,
or a glob (qwen*): repeating a glob steps through its matches.
PROVIDER/MODEL checks that the provider serves the model; the gateway
still picks the route. a,b,c restricts all automatic choices to those
models. pin, skip, unskip, when and explore take a comma list too.
The conversation is kept when the model changes.

Examples
  /model qwen*          step through the qwen models\n  /model skip           drop the one that fails now`, {
    when: `When the limited models come back: /model when [FILTER].`,
    list: `Table of the available models with strength, context and status.
Unavailable ones (no key, disabled) are hidden; list all shows them.`,
    health: `Real-time health, quota and rate limits. The first call explores the
ready models in the background (identity, system prompt, tool calls).`,
    caps: `caps [FILTER]: per capability (tools, reads images, hears audio,
makes images, ...) how many models of the provider have it and which.
caps NAME lists every tag of one model, caps img the models with that
tag. /model list +img narrows the list.`,
    likely: `likely [N] draws the startup list of likely routes again, N best rated
usable models (8), and probes up to 6 of those not tried yet.`,
    next: `The models most likely to work now; the chosen one becomes the model.`,
    skip: `skip [PATTERN] puts the model in use (or the last routed one, or every
match of PATTERN) on a 10 minute cooldown and moves to the next best.
PROVIDER/MODEL masks work: kilo/qwen* skips only models that no other
provider serves. After you type it, you may pick the successor.`,
    unskip: `unskip [PATTERN] lifts the cooldown; a provider mask matches any
provider of a model.`,
    key: `key:ID[,key:ID] restricts the choice to the models of those gateway
keys (/gateway keys shows ids). key:PROVIDER#ID/MASK or key:PROVIDER/MASK
takes only the matching models. key:off lifts it. The gateway still picks
the key of each request itself.`,
    scope: `Shows the a,b,c model list; scope off lifts it.`,
    pin: `pin [MASK] lets automatic switches go only to matching models, even
with --no-failover. Without MASK: the model in use, under any provider.
MASK is a name, a glob (qwen*) or a comma list of them. Saved with the
session.`,
    unpin: `Lifts the pin.`,
    api: `api [MODEL] [curl|fetch]: the API URL, headers, a completion query and the model list call of the
session's provider; on freellm those of the provider behind the gateway (/gateway api).`,
    direct: `direct [PROVIDER/MODEL] restarts on the provider itself, keeping the conversation. The key is
PLATFORM_API_KEY, else revealed by the gateway with FREELLMAPI_PASSWORD. /provider freellm goes back.`,
    explore: `explore [tier=0] [workers=N] PATTERN.. probes the matching ready
models again, updates their ratings and shows the ranking.`,
    sweep: `Restricts the choice to the usable models of the last explore sweep.`,
  }],
  provider: [`Shows the provider; with a name (ollama, gemini, openai, freellm,
bridge) restarts into it, keeping the conversation. The new provider's
default model applies.`],
  fallback: [`The model used when the current one fails. Alone it shows it, off
clears it.`],
  route: [`freellmapi routing. Alone it shows what the gateway does with this
session. MODEL pins one model (no failover to others).`, {
    list: `The sort axes and named profiles.`,
    smart: `Routes by strength.`,
    fast: `Routes by latency.`,
    cheap: `Routes by cost.`,
    reliable: `Routes by reliability.`,
    balanced: `A balance of the other axes.`,
    auto: `The gateway's active fallback chain.`,
    profile: `profile NAME uses a named chain.`,
    new: `Restarts sticky routing.`,
  }],
  'handoff-model': [`The local Ollama model that writes summaries for /handoff, /compact,
/brief and the failover handoff. Alone it shows it, default restores the
start value. Tab completes installed models.`],
  brief: [`Writes a brief of the project and makes it the session's project
context, in place of the startup scan. Local model: /handoff-model, no
gateway quota.

Modes
  (none)        explore, then recon if it fails
                the default
  explore       tools · up to 6 rounds · needs a tool-calling model
                the model reads the project itself
  recon         no tools · one call · any model
                the harness gathers the facts, the model writes
  condense      no tools · slow (minutes) · cached
                every doc condensed, then merged
  from FILE     no tools · docs only · no tree, no source
                condenses the docs FILE names
  show          no model
                prints the last brief
  save [FILE]   no model
                writes the last brief to a file
  copy          no model
                puts the last brief on the clipboard
  report [N|all]  no model
                adds the recent work (files, commands, open)
  refresh       ignores the condense cache
                builds anew

Options
  CHARS or max-chars=N   size of the brief (default: 8% of the
                           model's window)
  only=LIST                sections: desc,arch,comp,state,tags
                           (default desc,arch,comp,tags)
  "TEXT"                   explore, recon: what the brief is about
  state=off                never read TODO, CHANGELOG, STATUS, BUGS
  preload=N                explore: documents read before round one (3)
  ctx=N                    recon: lines of context around a match (2)
  Every N takes k (1024) or M: max-chars=64k
  model=NAME               this run's model, any provider

A directory with no .git that holds many git repos is not walked: the
brief lists one line per child and you brief them one at a time.

Examples
  /brief                explore this project\n  /brief recon 4000     4000 characters, no tools needed\n  /brief only=desc,state\n  /brief explore "the /agent command"   a brief on one topic`, {
    explore: `The local model explores the root with list_directory, grep and
read_file. It starts with the top 3 documents already read, has at most 6
rounds, and the last one has no tools. Needs a tool calling model.`,
    recon: `The harness gathers the facts itself (filtered file list, self
references and URLs with context, file heads) and the model writes the
brief in one call. Works with models that cannot call tools.`,
    condense: `The old way: every documentation file is condensed, then merged.
Thorough about documents, slow (minutes). Cached per project.`,
    show: `Prints the last brief.`,
    report: `report [N|all] replaces the brief's "Recent work" section with the record of the last N turns
(default all): task, files, commands, sub-agents, open items. No model.`,
    refresh: `Builds anew; condense refresh also ignores its cache.`,
    save: `save [FILE] writes the last brief to FILE (default: a timestamped
file in the working directory).`,
    copy: `Puts the last brief on the clipboard (wl-copy, xclip, xsel or pbcopy).`,
    from: `from FILE [CHARS]: FILE names other files (a list or prose); only
the documentation files it names are condensed. No tree, no source.`,
  }],
  handoff: [`The model in use writes a document about this conversation for another
assistant that has not seen it, reading more files first if needed. TEXT
says what to keep. Then copy it to the clipboard or save it. Options:
local=on (the local summarizer takes notes instead), size=N (characters),
replace=on (swap the conversation for the document), model=NAME (that
model writes it, any provider; implies local=on). Esc cancels.`],
  compact: [`Summarizes the older turns with a local model and keeps the last N
(default 3) verbatim. Also happens by itself when the context window
fills up. model=NAME picks the model for this run, of any provider.

Command line of phalanx: --compact-at PCT sets when (default 80).`],
  standby: [`Keeps a second model warm: the next one the gateway would use, probed
with a tool call. On failure the turn is retried on it. Uses free quota,
so it is off unless asked. Alone it shows the state.`, {
    on: `Starts it.`,
    off: `Stops it.`,
    probe: `Probes now.`,
    switch: `Takes the standby over as the model.`,
    auto: `Unpins a model chosen with /standby MODEL.`,
  }],
  bounded: [`Guard for small models: read_file is capped at 120 lines, cmd is
normalized to command and bare /tmp paths are blocked. on forces it, off
disables it, auto follows the model profile.`, {
    on: `Forces the guard.`,
    off: `Disables it: read_file returns whole files.`,
    auto: `Follows the model's profile.`,
  }],
  limits: [`The loop limits and detectors, each with its value and source
(default, profile, settings.json, session). 0 switches a detector off.`, {
    set: `set NAME N sets a value for this session.`,
    off: `off NAME switches a detector off.`,
    reset: `reset NAME goes back to the default.`,
    save: `save NAME [N] keeps a value in settings.json.`,
    unsave: `unsave NAME removes it from settings.json.`,
    group: `group detectors|bounded on|off switches a whole group.`,
  }],
  config: [`The global settings in ~/.config/phalanx/settings.json: defaults for
command line options (a given option wins). Alone it shows saved and
current values. Changes apply from the next start.`, {
    get: `get KEY shows one setting, saved and current.`,
    set: `set KEY VALUE writes a setting.`,
    unset: `unset KEY removes it.`,
  }],
  skill: [`Loads a skill (SKILL.md from ~/.config/phalanx/skills/ or
~/.claude/skills/) into the conversation and answers the request if one
follows. Alone it lists the skills.`, {
    off: `off [NAME] unloads one skill, or all of them.`,
    loaded: `Lists the loaded skills.`,
  }],
  bg: [`The shell jobs: those started with run_command background: true and the
commands running now. Down at an empty prompt opens the panel.`, {
    list: `All jobs.`,
    logs: `logs ID [N] shows the last N lines of a job.`,
    stop: `stop ID or stop all ends jobs.`,
    wait: `wait [ID...] [S] waits for jobs, at most S seconds.`,
    prune: `Forgets the finished jobs.`,
  }],
  agents: [`The sub-agents started with spawn_agent background: true.`, {
    list: `list [running|done|failed], the default.`,
    show: `show ID prints the task and result of one.`,
  }],
  delegate: [`Sub-agent delegation: the model is told it may hand documentation,
build wiring, summaries and repetitive jobs to weaker models. The harness
finds candidates, picks per kind of job by past results and remembers them.

Local models: /delegate models lists what Ollama has; add one with
/delegate add ollama/NAME [KIND..], also on a gateway session. Delegates
added or pinned by hand come before the ones the gateway offers.`, {
    models: `Lists the local Ollama models and which are delegates.`,
    on: `Tells the model it may delegate.`,
    off: `Stops telling it (spawn_agent still works).`,
    add: `add MODEL [KIND..] adds a delegate by hand.`,
    remove: `remove MODEL removes one added by hand.`,
    pin: `pin KIND [MODEL] fixes the model for a kind; no MODEL unpins.`,
    ban: `ban MODEL gives it no more work.`,
    unban: `unban MODEL lifts the ban.`,
    good: `Rates the last delegated run as good.`,
    bad: `Rates it as bad.`,
    forget: `Forgets the collected record.`,
  }],
  restart: [`Restarts the program with the same command line and the current session.
Use it to pick up newly installed code. force cancels the running request
and skips the startup check.`, {
    force: `Restarts at once: cancels the running request, skips the startup check.`,
  }],
  events: [`The recent background events: exploration results, limit changes, skips,
switches, standby, takeover, proxy. A KIND or WORD filters, N sets how
many.`],
  budget: [`The token budget of this run: N sets it, off removes it, alone shows the
spending. The tool loop stops before a request that would exceed it.`, {
    requests: `requests [N|off]: on a route with a daily request limit, stop and ask
when N requests are left.`,
    off: `Removes the token budget.`,
  }],
  triage: [`Compares clean and failed turns of the saved sessions, per model, with
the incidents (tools/triage.js, doc/12_TRIAGE.md). Options filter by
session=, since=, model=, family=, tools=, min-edits=, max-edits=,
sort=edits|-edits|score, all=on.`, {
    here: `This session only.`,
    handoff: `handoff [N]: the N worst incidents per model, read by a local model,
as a prompt to investigate them.`,
  }],
  usage: [`Which keys regain quota soon, per day by default.`, {
    day: `Per day (default).`,
    week: `A 7 day matrix.`,
    month: `The scrolled back month.`,
    stats: `Tokens and requests of this session per model and platform.`,
    history: `history [DAYS] sums up the earlier sessions (default 7 days).`,
  }],
  last: [`Everything known about the last request, or request N of /requests:
route, provider, request id, tokens, timings, fallbacks.`],
  requests: [`The last N (default 10) requests of this session, one line each:
when, the model and route that answered, tokens, time and errors. Retries
and failovers show up as lines of their own. /last N gives everything
about one of them.`],
  quota: [`The gateway's month token budget and one meter per model and limit
window (requests or tokens per minute, day, month). In the TUI it is a
panel; /split quota keeps it on screen. Without a gateway dashboard it
counts from this session's requests only.`],
  gateway: [`Asks the freellmapi gateway (dashboard data needs /gateway login).
Alone it shows the month usage of all clients.

Examples
  /gateway limited      what cannot serve right now\n  /gateway where qwen*  who serves a model`, {
    can: `Whether the current route can keep going.`,
    usage: `Month usage of all clients.`,
    status: `Which providers answer and how many of their models are left.`,
    providers: `providers [sort:rating|use]: upstream health.`,
    keys: `keys [all|FILTER] [sort:...]: the gateway keys and their state.`,
    forecast: `Month budget trend.`,
    quota: `quota [FILTER]: per model quotas.`,
    limits: `limits [FILTER]: used requests and tokens per period, and resets.`,
    limited: `limited [FILTER]: models that cannot serve now, and when they can.`,
    models: `models [FILTER]: models ready now.`,
    media: `media [image|video|tts|stt] [FILTER] [all]: the models that make
images, video or speech, or transcribe it. all adds those without a key.`,
    where: `where MODEL: which providers and keys serve it (masks allowed).`,
    api: `api [MODEL|PROVIDER/MODEL] [curl|fetch]: the provider's own API URL and headers, a completion query and
the model list call, with the key left as a variable. Default: the model in use. /copy takes the text.`,
    has: `has PROVIDER[#KEY]: which models a provider or key serves.`,
    login: `Fetches the dashboard token from the browser (CDP).`,
  }],
  tools: [`Lists the tools and sets how the model gets them. Alone it shows the
list.`, {
    auto: `Chosen by what the model can do.`,
    on: `Native tool calling.`,
    off: `No tools, chat only.`,
    emulated: `Tools described as text.`,
    probe: `Tests whether the model follows the text protocol.`,
  }],
  supervisor: [`A second model that reviews the worker after every round. It has no tools: it can send the
worker a correction, change the task, send it back when it claims to be done, or stop the run. MODEL turns it
on, off stops it.`],
  triad: [`Three roles: a tool worker, a supervisor without tools that steers him every
round, and an architect.

A model is pinned as name=value, like /tandem:
  /triad watch worker=qwen3.8-27b supervisor=gemini-flash

Command line of phalanx: --triad [MODE] and --supervisor MODEL. There is
no --architect, and --worker there means something else: a worker for
other phalanx instances.`, {
    solo: `The worker alone.`,
    watch: `Worker and supervisor.`,
    refine: `Adds the architect.`,
    off: `Ends the triad.`,
  }],
  tandem: [`Roles by model: worker=M is the only one that calls tools,
supervisor=M watches and steers, architect=M writes bounded prompts.
/tandem run GOAL has the architect plan one task at a time and the worker do it, until the architect says
DONE or three tasks in a row fail; Esc stops. planner= and reviewer= are the same as architect= and
supervisor=. The Status pane shows what each role is doing. Roles are written as ROLE=MODEL:
  /tandem worker=qwen3.8-27b supervisor=gemini-flash`, {
    off: `Ends tandem.`,
  }],
  planner: [`A second model plans, the session's model edits. The planner reads the project only through the
harness (grep, file ranges, outlines), then sends bounded tasks with anchors and a check command. The harness
runs each task in a fresh conversation, runs the check, and reports the diff back; the planner accepts or
asks for a redo. bridge:SITE is a web chat (deepseek, gemini) through chat-bridge in its own Chrome, which
has to be signed in there once. mode=manual asks before every message, mode=auto sends by itself and lets the
planner correct or stop the worker. may= says what a task may do (commit and push are off).
.phalanx-never-send in the project names files that are never sent.
  /planner bridge:deepseek mode=auto add a --help option to tool.js`],
  agent: [`A planner that stays: /agent MODEL opens it, /agent say agent-1 GOAL runs it, a second say goes on in the
same chat. One agent per bridge:SITE. /agent list, show agent-1 (the transcript), close agent-1. The options are those of /planner.
monitor=on sends it every turn of the main model once it is over (monitor-replies=, monitor-tools= say
what of it); its answer is only shown. /agent monitor ID [on|off] switches it later. Reports go out in the background; "ok" is one dim line.
act=ask proposes advice as your next prompt, act=auto sends it (3 in a row at most), on=rounds:N also
reports during a turn.
list, show, monitor and close run at once, also while a planner is at work; with one agent open the ID
may be left out. close cancels its run.
  /agent bridge:gemini mode=auto`, {
    say: `say ID GOAL: run the planner on a goal.`,
    set: `set [ID] tools=emulated|recon write=files|heredoc style=readable|terse: switch while it works; the next message says so.
set [ID] live=on|off: its chat's replies take effect between runs too (popup: the lamp button).
recon: it explores by sh blocks, only commands that read; write=heredoc: it writes files by here-documents.
You are asked before each block.`,
    monitor: `monitor ID [on|off] [monitor-replies=on|off] [monitor-tools=on|off]: send it the main model's
turns from now on, or stop. Without on or off it switches.`,
    list: `The open agents.`,
    show: `show ID: its transcript.`,
    close: `close ID: the web chat stays.`,
    replay: `replay ID [N]: act on the last N replies (1) of the web chat, for a tool call the harness missed.
Opening an agent does this by itself for replies that came since it last read the chat.`,
    delete: `delete ID: delete its web chat on the site and close the agent. It asks first and cannot be undone;
qwen, chatgpt, mistral and deepai cannot delete.`,
  }],
  monitor: [`A planner that watches the main model: it is sent each turn once it is over.
  /monitor ollama:lfm3             open one (a model already open: that agent)
  /monitor agent-1 auto rounds:3   send its advice by itself, also every 3 tool rounds
  /monitor tools                   send only tool calls and results (the only open agent)
  /monitor replies=600 reasoning=1000   shorter replies, and send the reasoning
  /monitor system="answer in German"   a system prompt, or system=@notes.md; role= the same
  /monitor agent-1 off             stop; the agent stays open
  /monitor                         who monitors, and how
show (default) only shows the advice, ask proposes it as your next prompt, auto sends it (3 in a row at most).
replies and tools say what is sent; name both to get both again.
Sizes in characters: replies=N (4000), tools=N (a call's arguments, 200), results=N (800), reasoning=N (0: not
sent). A size changes only that limit. A word left out leaves that setting as it is.`, {
    off: `off: stop monitoring; the agent stays open.`,
    recap: `recap: also send what the agent has not seen yet, as one report.`,
    show: `show: its advice is only shown.`,
    ask: `ask: its advice is proposed as your next prompt.`,
    auto: `auto: its advice is sent by itself, 3 in a row at most.`,
    turn: `turn: it is sent each turn once it is over.`,
    replies: `replies: send what the model said; alone, no tool calls.`,
    tools: `tools: send tool calls and results; alone, no replies.`,
  }],
  say: [`Gives an open planner agent a goal and runs it; the same as /agent say ID GOAL. Open one first with
/agent MODEL, which prints its id (agent-1, agent-2, ...); /agent list shows them again.
  /agent bridge:gemini mode=auto
A goal that names @FILE sends the file along.
  /say agent-1 add a --help option to tool.js
  /say agent-1 do what @task.txt says
  /say agent-1 4        send /view panel 4 again, when a message never arrived
  /say agent-1 4 5 7    send several panels in one message
  /say agent-1          open it again with its last model and options

A closed agent, also after /restart, is opened again by /say with the model
and options the session last used for that id (chat=new resumes instead).

It is never queued: a planner waiting for a reply gets it at once, in place
of that reply; one that runs a task gets it with its next message.`],
  review: [`A second pair of eyes before the commit. ID is an open planner (/agent list), a MODEL is opened
first. It gets the turns in short, the checks with their status and the diff of the files this session wrote,
or of the FILEs named. It may read the project, then approves with a commit message or says what to fix.
Nothing is committed if the diff does not fit one message (max-chars=) or the files change meanwhile.
may=push also pushes.
/review alone opens a form. history=all|none|N turns; include= of prompts, calls, replies, checks, output;
files=all reviews every change, not only the session's; note="..." is told to the reviewer. The diff is
always in.
Not approved: plan=ask (default) offers a new planner round that explores the gaps and closes them, or to
write them as tasks; plan=yes starts it unasked; tasks=NAME (or yes) writes handoff/NAME/.
recon=yes (default) lets the reviewer look at files and hand over what follows; recon=no only judges.
  /review agent-1 plan=no tasks=fixes
  /review agent-1 history=2 include=prompts,checks note="watch the error paths"
  /review bridge:deepseek
  /review agent-1 lib/match.js tests/test-match.js`],
  goal: [`The harness prompts the model again after every turn until a reply ends with the line GOAL MET,
which it writes only after checking with tools. It also ends on Esc or /stop, a turn that fails, the same
reply 3 times, or 100 turns. What you type meanwhile runs after it.
  /goal every task in handoff/ is done, all ticked in handoff/status.md`],
  task: [`A task is a prompt and the continues and corrections after it. /task alone shows it and whether its
code was checked. /task run FILE check=CMD makes the harness the judge: the model does the job in FILE,
CMD runs afterwards, a failure goes back twice, and FILE becomes FILE.done only when CMD exits 0.
  /task run task-7.txt check=qjsm tests/test-parser.js`, {
    run: `run FILE check=CMD does the job; without check= nothing is marked done.`,
    check: `Runs the current task's CMD again and marks the job when it passes.`,
  }],
  ledger: [`What became of the tasks of the last days, from turns.jsonl: checked, check failed, unclear (a pipe
or ; hid the exit code), not checked, docs only, no change, answered. Rows from before 2026-12-25 say
not recorded.
  /ledger here 30`, {
    here: `This session only.`,
  }],
  done: [`Your verdict on the last task: the prompt and its continues. /ledger shows marked done, over
any check's result. /failed says the opposite.
  /done`],
  failed: [`Your verdict on the last task: it did not work. /ledger shows marked failed, over any check's
result.
  /failed`],
  report: [`A report of what happened: the task, each turn's tool calls and replies, files written,
time and tokens, and an overview. No model is needed; the overview is the model's last reply when
that already reads as a report. by= has a model write it. See doc/26_REPORT.md.
  /report
  /report 3 by=local save=report.md`, {
    all: `Every turn the conversation still holds; N for the last N.`,
    by: `by=local (the /handoff-model), by=main (the model in use) or by=MODEL writes the overview.`,
    full: `Nothing clipped, all calls, the reasoning in full.`,
    json: `The report as data.`,
    save: `Writes a .txt in the working directory; save=FILE a file of your choice.`,
    copy: `Puts the report on the clipboard.`,
    ask: `ask [off|main|workers|all] [sections=...]: have models end their turns with a report; off by
default. ask alone shows the setting and the text added.`,
  }],
  system: [`Shows the system prompt or changes it. /system TEXT replaces it,
/system +TEXT appends a line.`, {
    default: `default [N[-M]] restores the default prompt, or only its lines N..M.`,
    file: `file PATH loads it from a file.`,
    off: `Removes it.`,
  }],
  stream: [`With streaming on, a reply is printed token by token as the model
writes it, and you can stop it early. Off waits for the whole reply and
prints it at once, which helps with servers that stream badly. Alone it
shows the setting.

Command line of phalanx: --stream sets it at startup.`, {
    on: `Print the reply while it is written.`,
    off: `Print the reply when it is complete.`,
  }],
  redraw: [`Clears the screen and draws the transcript, the panes and the input
again, from what the TUI keeps itself. Use it when another program wrote
into the terminal or a resize left garbage behind. TUI only.`],
  js: [`/js CODE evaluates JavaScript in the program.`, {
    view: `view [CODE] shows the (last) output in the pager.`,
    copy: `copy [CODE] copies the (last) output.`,
  }],
  status: [`One block with the state of the session: provider, model and endpoint,
mode, root, messages and tokens used, the process id and the control
socket the session listens on (or that there is none). It costs no request.
/usage has the token numbers per model, /split status a live view.`],
  files: [`The file exchange of this session: what you sent to the model, what it
wrote back and the diffs, all kept under the session's directory in
~/.cache/phalanx/sessions/. Useful to see what left your machine. /diff
shows the project's git diff instead.`],
  context: [`Where the context window goes: a grid and tokens per category. SELECTION
is a message number, a range 1-3 or all.`, {
    usage: `The grid (default).`,
    all: `The full context as sent.

Command line of phalanx: -x shows it raw.`,
    tools: `Only tool calls and results.`,
    show: `show SEL opens the messages in full.`,
    save: `save SEL [FILE] writes them to FILE.`,
    copy: `copy SEL puts them on the clipboard.`,
  }],
  log: [`Prints the conversation so far without the system prompt and the project
scan: one line per message, or raw as in /context all. /context
all shows the same with those two included.`, {
    tools: `Only tool calls and results.`,
  }],
  export: [`The whole conversation as plain text: to the clipboard, or saved to
<date>-<session>.txt in the working directory.`],
};

/* the HELP_TEXT lines that state how `/name` is typed */
const usageOf = name => HELP_TEXT.split('\n').filter(l => new RegExp(`(^|, )/${name}(?![a-z-])`).test(l.split(' - ')[0]));

export const commandNames = () => [...new Set([...HELP_TEXT.matchAll(/(?:^|, )\/([a-z-]+)/gm)].map(m => m[1]))];

export const subcommandsOf = name => Object.keys(TOPICS[ALIASES[name] ?? name]?.[1] ?? {});

export const hasDetail = name => !!TOPICS[ALIASES[name] ?? name];

/* `text` broken at spaces to lines of at most 72 columns */
const wrap = (text, indent) =>
  text
    .split(' ')
    .reduce((lines, w) => (lines[lines.length - 1].length + w.length < 72 - indent.length ? [...lines.slice(0, -1), `${lines[lines.length - 1]} ${w}`.trim()] : [...lines, w]), [''])
    .map(l => indent + l)
    .join('\n');

/* helpFor: the text for `COMMAND [SUBCOMMAND]`.
 *
 *   string  query  what follows /help, the slash optional
 *
 *   returns  { title, text } or { error }
 */
export function helpFor(query) {
  const [first = '', ...rest] = String(query).trim().split(/\s+/);
  const asked = first.replace(/^\//, '');
  const name = ALIASES[asked] ?? asked;
  const sub = rest.join(' ');

  if(!hasDetail(name) && !usageOf(asked).length) return { error: `no command "/${asked}" (/help lists them)` };

  const [text, subs = {}] = TOPICS[name] ?? [''];

  if(sub) {
    const key = sub.startsWith('key:') ? 'key' : sub.split(' ')[0];
    if(!Object.hasOwn(subs, key)) {
      const known = Object.keys(subs);
      return { error: `/${name} has no subcommand "${sub}"${known.length ? ` (${known.join(', ')})` : ''}` };
    }
    return { title: `/${name} ${key}`, text: subs[key] };
  }

  const usage = usageOf(name).map(l => {
    const at = l.indexOf(' - ');
    return `  ${l.slice(0, at).trim()}\n${wrap(l.slice(at + 3), '      ')}`;
  });
  const list = Object.keys(subs);

  return {
    title: `/${name}`,
    text: [usage.length ? `Usage\n${usage.join('\n')}` : '', text, list.length ? `Subcommands (/help ${name} NAME): ${list.join(', ')}` : ''].filter(Boolean).join('\n\n'),
  };
}
