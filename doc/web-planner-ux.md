# Web planner: UX walkthrough (2026-12-26)

Step by step spec of the TUI and WebUI workflow, testable end to end. Background: `web-planner-design.md`.
Marks: **[D]** decided, **[P]** proposed, **[O]** open.

## Test setup [P]

phalanx, chat-bridge, Chrome and both UIs are real. Planner: chat-bridge's fake chat page answering from a script.
Executor (agnes-2.5-flash, qwen3.8-27b): an OpenAI compatible server answering from a script. Ids and clock fixed.
Real models and live sites are a separate smoke test.

## Step 1: open the planner (includes priming) [D]

`/planner bridge:SITE` **[P]** (WebUI also a button). Failure: one line with cause and remedy, no planner opened.

**Which browser** **[D]**: always chat-bridge's **own** Chrome with its own profile directory, never your profile or
a browser it did not start.

- **[P]** it listens on 9222 if free, else on the next free port, and is reused while it runs
- its profile is separate, so you log in to the chat sites there once

**The model's own commands** **[D]**: every command the model asks for with `harness_command` is answered in
plain text, headed `[LINE] ok` or `[LINE] failed`. The model opens, configures (`/agent set`, `/monitor`), prompts
and steers (`/say`) and closes agents with it. The tool description lists the `/agent` options; a line that does not
parse is refused at once with the fault and the usage, before you are asked. `/agent list|show|close|set` and a bare
`/monitor` run at once, the answer is the tool result. The others run after the turn; their notes and outcome (not the transcript) go to the
model as the next prompt, 6000 characters at most, none after `/stop`. A command you type is not answered.

**Which chat** **[D]**: `chat=resume` (default) goes on in the chat titled with the session name; chat-bridge finds it
in its record, else in the site's sidebar (deepseek, qwen, gemini, kimi). `chat=new` sends `x-chat-bridge-chat: new`
up to the first reply. The offer by turn count below is **not built**.

`chat="TITLE"` looks in chat-bridge's record and in the tabs of every local browser with a debugging port **[D]**:
chat-bridge has one browser per login and reports only the first one's port. A remote bridge: that port only.

| Recorded chat for this project | Then |
|---|---|
| none | new chat, send the opening |
| up to 10 turns and fits the context | **resume**, without asking **[D]** |
| over 10 turns, or a new handoff and recon is cheaper than the context it uses | offer **[D]**: continue, or start new |

Start new: delete the old chat and reuse its name, or create a newly named one **[D]**. Deleting on the site cannot
be undone, so it is always your choice **[P]**. chat-bridge only drops its cached record today.

The size is an estimate (characters / 4 against a limit per site, plus `context_length_exceeded`) **[P]**.

**The opening message** **[D]**, one send:

1. generic handoff, the same for every project
2. turn specification: what a reply may contain and what happens with it
3. tool transport: emulated tool calls (chat-bridge reads JSON and `<tool_call>` XML), else the fallback: shell
   recon `( set -x … ) | xclip -in` and task files as heredocs
4. index of the source files to base the recon on
5. tools it may call (see "What the planner controls"); served on request: heads of `.md` files, imports, anchors

**[P]** The index leaves this machine: ignored and secret files are not listed, and its size is capped.

**Test checks:** pane line `agent-1 planner · SITE`; one chat on the fake page; the opening holds parts 1-5 in order;
resume with 3 turns sends no second opening; 11 turns shows the offer; each failure message.

## Step 2: the goal

You type it **in the browser chat** **[D]**. phalanx picks up your turn and the reply, and runs the calls in it.

- **needed in chat-bridge**: watch the open chat for new turns. Today turns are read on request, and reading a long
  chat is slow, so it must report only what is new **[P]**
- **[P]** a reply counts when it has stopped growing; each turn is handled once, also after a restart
- **[P]** phalanx never types while your input box holds text; it waits and says so in the status pane
- **[P]** until the chat shows in phalanx, one line per turn says what arrived: `planner: 2 calls (index, heads)`

**Later** **[D]**, one of: a tabbed log pane in the TUI, or the planner chat interleaved with the main model's output,
toggled like verbose messages.

**Test checks:** a turn typed on the fake page is run once; a reply still growing is not; text left in the input box
survives; after a restart nothing runs twice.

## Step 3: the exploration round

```
planner: 3 calls (heads doc/18_PLAN.md, grep watchRound, imports lib/tui/tui.js)
  grep: 214 matches, narrowed to 1 context line, tests left out
  11.2k of 12k chars · round 2 · sent to deepseek
```

Two modes **[D]**: **manual** shows the fitted message and you send it; **auto** sends it itself. In both, all calls of
a reply are answered in **one message** that neither exceeds the site's maximum nor leaves it mostly empty **[D]**.

**Goal** **[D]**: the planner has a complete picture for a surgical task in **2-3 turns**. The turn specification tells
it so: ask for everything you need at once.

### Fitting a reply **[D need, P rules]**

1. **detect** what each request is: whole file, range, grep, list, imports, condense
2. **measure**: reads are local and cheap, so run them all first and count; only `condense` is estimated beforehand
3. **share the budget** (maximum minus the header): small results go whole, the large ones split what is left
4. too **large**: fewer context lines, then leave out tests and generated files, then matches per file only, then
   `condense`; a file becomes its outline plus the ranges around the asked names
5. too **small**: more context, then the enclosing function, then its callers and imports; a grep with no match is
   retried without case and word bounds
6. **say what was done**, per result, so the planner can ask for the exact thing

The rules use no model (except `condense`), so the same repo and reply give the same message.

The maximum per site is learned, see "Limits of the web chat".

**Test checks** (fixture repo): each rule with one case; no message over the maximum; under 50 % full only when
nothing is left to broaden; the scripted planner gets its task within 3 turns.

## Limits of the web chat **[D need, P rules]**

Message length, quota and throttling are all learned per site and account, and kept across restarts **[D]**. Only
real messages teach them: **no extra messages are sent to find a limit** **[P]**, they would use up the quota.

| Limit | Start | Raised | Lowered |
|---|---|---|---|
| message length | low | a near full message went through whole | refused or cut: halfway back to the last good size |
| gap between messages | polite | step by step while nothing complains | doubled on "too fast" |
| messages per window | unknown | a send went through above the known count | "limit reached": the count in the window now |

- the window **slides**: each send has a time and drops out of the count again; a reset time the site names wins
- a learned limit ages, so it is tried again after a while (sites change them)
- **cut silently**: the sent turn is read back and its length compared
- chat-bridge must tell these apart: too long, too fast, quota used up (with the reset time), verification asked
  (captcha), switched to a weaker model
- **too fast**: wait and show the countdown; the worker keeps running
- **quota used up**: wait, or continue with another planner from the kept briefs; your choice
- **verification**: stop and ask you; phalanx never answers it
- **scarce quota** goes to task reports and STOP corrections first, routine observer looks are stretched

**Where it lives** **[P]**: in chat-bridge, which sees the site; phalanx only reads and shows. It has a start: a
"limit reached" text is recognised with its reset time (`rate_limit`), `/v1/quota-forecast` gives a pool per site
learned from refusals, and a site's maximum length is checked. New: the learned length and gap, cut detection.

```
deepseek: 14 of about 30 messages in 3 h · next in 8 s · max 24k chars
```

**Test checks:** the fake chat page enforces scripted limits on the fixed clock; the learned values converge below
them, nothing is sent during a cooldown, and they survive a restart.

## What the planner controls [D]

The planner has no `/spawn_agent` **[D]**. It steers the harness instead. Tool names are **[P]**.

| Control | Tool |
|---|---|
| prompt the main model, or interrupt it | `prompt`, `interrupt` |
| the turn spec of the main model | `turn_spec` |
| stop conditions (rounds, tokens, time, check) | `stop_when` |
| local exploration passes | `explore` |
| compaction of the main model's context | `compact` |
| condense any text: files, markdown, source comments | `condense` |
| handoff and brief | `handoff`, `brief` |
| harness state | `status` |

- every answer is **condensed**, with a size limit the planner can set; cut output says so
- **compaction is its own pass** **[D]**: it takes any text (a context, files, comments), not only the main model's
  context, and the result goes to the web chat or wherever the caller says. A local model does it **[P]**, as
  `/handoff-model` does for summaries
- **[P]** your limits bound the planner's: `stop_when` can tighten them, not lift them
- **[P]** reads and passes run without asking; `prompt`, `interrupt`, `turn_spec`, `stop_when` follow the control level
  (manual, guided, auto) of `web-planner-design.md`

### Explore and brief **[D]**

The planner lets the worker explore something and gets a compiled brief back. The brief then lives in the web chat,
and the worker is **cleared**, so it does not carry the exploration in its context.

```
planner: explore "where is a finished run reported to the watcher?"
  worker: 9 rounds, 61k tokens read · brief 4.1k chars, 6 anchors checked · sent to deepseek · worker cleared
```

- **[P]** the worker reads only; the harness saves its session before clearing, as before a task
- **[P]** the brief is size limited to fit one message, and its anchors are checked like those of a task
- **[P]** the harness keeps the brief in a file, so it can be handed to a later task or a new web chat
- **[P]** the web chat pays only for the brief; use it where grep and imports cannot answer

**Test checks:** the brief reaches the scripted planner; the worker's next request holds nothing of the exploration;
a wrong anchor is marked; a brief that is too long is condensed.

## Agents: one command for every role **[D need, P shape]**

Any role on any provider, started, prompted, or set to prompt or watch another agent or the main model. `/planner`
is then a preset. It takes over from `/agents`, `/tandem` roles and `/standby` over time **[P]**.

```
/agent bridge:deepseek role=planner feed=brief,index tools=recon,handoff,compact drives=main
/agent ollama/qwen3.8:27b role=monitor watches=main on=rounds:5 tools=status
/agent                      -> configuration dialog
/agent list | say ID TEXT | show ID | close ID
```

| Setting | Values |
|---|---|
| model | any designator `[PROVIDER[#KEY]/]MODEL` or `bridge:SITE` |
| role | planner, monitor, reviewer, custom (own prompt file) |
| feed (sent at start) | brief, index, handoff, last N turns of the context, files, nothing (does its own recon) |
| tools (what it may call) | recon, brief, handoff, compact, condense, export turns, status, prompt, interrupt |
| target | `drives=ID` (prompts it) or `watches=ID` (reads it, may advise); only `main` **[D]** |
| trigger | on your prompt, after each turn, every N rounds, on a stop |
| mode | manual, auto |

The dialog shows one row per setting with the same values, a preview of the opening message with its size, and
**save as preset**.

**Standing by** **[D]**: every agent beside the working one stands by. It differs only in what wakes it:

| Kind | Wakes on | Then | Today |
|---|---|---|---|
| dormant | the target fails or runs out | takes its place | `/standby` |
| bystander | your prompt, a turn, N rounds | helps write prompts, judges turns | planner, monitor |

So `trigger` also takes `failure`, and `/standby MODEL` is the preset `watches=main on=failure`. **[P]** one agent can
have both: the planner that also takes over when the main model runs out.

Agents drive or watch **only the main model** **[D]**, never each other. **[P]** one drives it at a time, any number watch.

### Two ways to the same setup **[D]**

**A, the planner is the session's model, the worker a delegate:**

```
/model bridge:deepseek
/delegate add freellm:agnes-2.5-flash
/system +PROMPT        tool transport, handoff for bounded tasks, how to watch the worker
```

**B, the worker is the session's model, the planner an agent:**

```
/model freellm:agnes-2.5-flash
/agent bridge:deepseek tools=emulated|recon ...
```

**[P]** whatever can be set on the session's model can be set on an agent, with the same words; a role preset holds
the `/system` text of A and is what `role=` loads in B. In A the worker is driven through delegation, so "no
`spawn_agent`" means the planner gets no free sub-agents, only the delegates you added.

| Option | Values **[P]** | Default |
|---|---|---|
| `tools=` | `emulated`, `recon` (shell and heredocs), `native`, `none` | `emulated`, falls back to `recon` |
| `role=` | planner, monitor, reviewer, FILE | planner |
| `system=` | TEXT or FILE, added to the role's prompt | none |
| `feed=` | brief, index, handoff, turns:N, files, none | brief,index |
| `allow=` | prompt, interrupt, turn_spec, stop_when, explore, compact, condense, handoff, brief, status | all but the writing ones ask |
| `drives=` / `watches=` | `main` | `drives=main` |
| `on=` | ask, turn, rounds:N, stop, failure | ask |
| `mode=` | manual, auto | manual |
| `chat=` | resume, new, ID, URL (bridge only) | resume (step 1 rules) |
| `max-chars=` | size of one message | the site's setting |
| `cap=` | tokens one worker run may use | 100000 |
| `rounds=` | recon rounds before it asks you | 3 |
| `name=` | how it is listed and addressed | agent-N |

`tools=` says how calls travel; `allow=` says which may be made.

## Where you see an agent **[D]**

- **log:** its messages are mixed into the main log, as sub-agent messages are today
- **status side pane:** above the sub-agents
- **context side pane:** what it holds, among it how many turns it has been loaded with
- **`/context`** can show an agent's context instead of the main model's: `/context agent-1 ...` **[P]**, with the
  same sub-commands (`all`, `show`, `save`, `copy`, `tools`)

```
planner agent-1  deepseek  waiting for reply · 7 turns · 31k of 64k chars · next send in 8 s
```

For a web chat the turns and size are phalanx's count of what it sent and read, not what the site holds **[P]**.

Decided 2027-01-01: `/context agent-1` (also `all`) prints turns, size and one line per message of an open agent;
`show`, `save` and `copy` take a selection of its messages as for the main model. The context pane lists each open
agent with turns and size at its end. An agent has no `tools`, `usage` or `find` form.

## The report after a task **[D]**

In auto mode it goes to the planner by itself; in manual mode you send it. The planner answers `ACCEPT`, or `REDO`
with a new task.

## Other calls the planner has **[D]**

| Call | What happens | Comes back |
|---|---|---|
| `patch` | the harness applies the exact edit and runs the check; no worker model unless it fails **[P]** | diff, check result |
| `probe` | the worker runs or reproduces something and changes nothing | output, short finding |
| `ask_planner` | the **worker's** tool, for when it is stuck or an anchor does not match; at most 2 per task **[P]** | the answer |

- **[P]** `patch` anchors are checked like a task's, and the edit follows your permissions (`commit` and so on)
- **[P]** "changes nothing" is enforced: a probe's writes are refused

**A planner that cannot be reached is waited for** **[P]**, never replaced:

| Failure | Tries again |
|---|---|
| busy, rate limit | 3 times, as long as the site says |
| the bridge lost its tab (503), prompt not yet typed | twice, after 5 s |
| the bridge process is gone (ECONNREFUSED), it is being started again | 3 times, after 3 s |
| the site wants a login (401) | 20 times, every 30 s; you log in, or `/stop` |

A reply may take 900 s.

**Closing a planner never deletes its web chat** **[D]**; deleting is only offered when you start a new one.

## Option dialog **[D]**

In the WebUI a dialog opens when the cursor reaches the options of `/model NAME` or `/agent NAME`, beside today's
tappable synopsis. The TUI gets the same dialog.

**One description of the options drives everything** **[P]**: name, values, default, what a model needs for it. The
WebUI dialog, TUI dialog, Tab completion, synopsis, validation and tests read it. The dialog only writes the command
line, which stays visible and editable.

**What the model can do** **[D]**, shown beside each option:

| Shown | Source |
|---|---|
| can, cannot | exploration probe (tool call, obeys a system prompt), bridge site capabilities |
| caution | model profile, ratings from earlier runs |
| unknown, with a **probe** button | never tested |

An option the model cannot do is greyed with the reason, and can still be typed **[P]**.

**Defaults and memory** **[D]**: your value in this command, else what you chose last for this project, model and
role **[P]**, else the recommended one. The dialog says which of the three each value is, and has **reset**.

**Test checks:** dialog and typed line give the same command; a fixed capability file gives fixed greying and
defaults; a remembered value returns after a restart, reset removes it.

### Dialogs for other commands **[D for the first three, P the rest]**

The same dialog, from the same kind of option description, for:

| Command | Shows | Ends with |
|---|---|---|
| `/config` | every global setting, its value and where it comes from | save, reset |
| `/brief` | source (explore, recon, condense, from file), size, parts, preload, context; size estimate | run |
| `/handoff` | local model or the one in use, size, replace, extra text | run |
| `/limits` **[P]** | each loop limit and detector with value and source; 0 is off | save, reset |
| `/delegate` **[P]** | candidate models, which task kinds each may take, pins and bans | save |
| `/tandem` **[P]** | one model picker per role; later part of `/agent` | run |

Not worth one: `/compact`, `/budget` (a single number) and `/gateway` (a view).

Two kinds **[P]**: a **run** dialog builds the command line and you send it; a **settings** dialog shows saved values
and writes only what you changed.

## Step 4: the task arrives

The planner sends **bounded tasks with anchors** **[D]**:

```
anchor: lib/agent/watch.js:88
anchor: lib/agent/watch.js  export function watchRound(state, round)
```

**Anchors are checked before the task runs** **[P]**: `file + signature` must match exactly once; `file:line` carries
the line's text and is moved to where that text is now. A miss goes back to the planner, nothing runs.

**Tightness** **[D]**, per handoff:

| | tight | loose |
|---|---|---|
| anchors | every change | entry points |
| worker may read and edit | the named files | what it needs, reported |
| given | what to change | goal and check |

**What the worker may do** **[D]**, a dialog (and options of the same names):

| Option | Default **[P]** |
|---|---|
| `write_tests` | on |
| `build` | on |
| `testsuite` | on |
| `install` | off |
| `commit` | off; only after the check passes |
| `push` | off; needs `commit` |

- **[P]** the harness enforces these on the commands, it does not rely on the worker reading them; they are your
  settings, the planner can switch one off, never on
- **[D]** a file in a submodule is diffed and committed there, then the submodule's pointer in its parent, up to
  the project; a pointer that had already moved is left to you, and a detached HEAD is named in the report
- **[D]** push goes submodules first; nothing above one that could not be pushed is pushed
- **[P]** order: edit, tests, build, testsuite, install, commit, push; a failed step ends the run and is reported
- **[P]** the commands for build, install and testsuite are found in the project, shown in the dialog, editable
- **[P]** with `write_tests`, a change to an existing test is listed for you: a weakened test also passes

**Test checks:** an anchor that moved, one that is ambiguous and one that is gone; a disabled action is refused; a red
testsuite stops before commit.

A plan may hold **several tasks**, run one after another, stopping at the first failure **[D]**.

## Step 5: the run, watched by the planner **[D]**

The worker runs; the planner looks on a timer and on warning signs (see "Observer" in the design). A correction:

```
planner: STOP, third run of the same failing test.  "Read tests/test-watch.js:40 first."  (seen 20 s ago)
  [send now]  [skip]
```

- **manual**: you choose **send now** or **skip**; **auto**: it is sent itself
- send interrupts the run and puts the correction first, as `/queue flush` does
- **[P]** in auto the line is still shown; after 3 corrections on one task it pauses and asks you
- **[P]** a correction for a run that has ended is not sent

**Test checks:** a scripted worker loops, the scripted planner says STOP; manual waits, auto sends; the worker's next
request holds the correction; a late one is dropped.

## Step 6: report, close, resume **[D]**

- after a task the report goes to the planner (see "The report after a task"); `done` ends the run.
- `/agent close` closes the agent and keeps the web chat. `/restart`, and `/say` of a closed agent, open it again in
  the same chat, and replies it missed are acted on.
- `/agent delete ID` also deletes the chat on the site, only after a question that defaults to no.

## A web chat's own sandbox **[D]**

Some sites (Grok) search their own sandbox or the web for the project's files. The briefing, the priming text
and the review prompt say that those cannot reach the files (`OUTSIDE_FILES` in `lib/planner/protocol.js`).
