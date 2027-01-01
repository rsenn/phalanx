# Agent synchronization (Y42)

How far a planner or monitor agent, and with it its web chat, has seen the
session, and what it is told about the rest. Decided with the user,
2027-01-01.

## The mark

state.json `plannerSync`: `ID -> { msg, at }`, the last main-model message
the agent has seen. It is kept apart from `planners`, which is rewritten
with the options.

| Moves the mark | Does not |
|---|---|
| a monitor report that got a reply | `spawn_agent` with `model=ID`: the task alone is sent |
| a recap that got a reply | `/agent replay`: tool calls, not the session's turns |
| the end of a goal the agent ran (`/say`, `/planner`) | monitoring switched on |

An agent from before the mark existed gets one from the transcript: the
time of the last reply shown from it. Without either it was never synced.

## Behind

The messages of the context after the mark, the system prompt not counted.
A compaction summary counts as one, whatever it stands for.

## Told and shown

- the next message to the agent starts with `N messages came in ... since
  your last exchange`, once
- status pane: `in sync`, `N messages behind` or `never synced`
- popup: `ID: N messages behind` above the form, from the session list

## Recap

`/monitor ID recap` (popup: a tick-box) switches monitoring on and sends
what is behind the mark as one report, never synced: the whole context. It
is cut to `max-chars`, the oldest part first, and says how much was cut.
It is optional: old turns cost the chat room, and the user knows whether
it needs them.

## Switching modes while it talks

`/agent set [ID] tools=emulated|recon style=readable|terse` (popup: two radio
pairs, shown once an agent is connected). The change is said first in the next
message to the chat, a tool-call reply included, so the exchange goes on.

| | The agent explores by |
|---|---|
| `tools=emulated` | the harness's tool calls |
| `tools=recon` | ```` ```sh ```` blocks; the last one of a reply is taken |

With `tools=recon` the chat is told to look by `sh` blocks instead of `calls`, not beside them: the rules
then show no `file` or `grep` call. A `calls` look it sends all the same is answered, with a line on top of
the results that asks for a `sh` block next time.

A shell block of a web chat is untrusted text:

- it is asked about first, in `mode=auto` too, unless an ALWAYS answer covers it (below); a script that writes or
  runs a program is asked about the same way, refusing it made the chat send it again and again
- a path outside the project and the session scratchpad (a variable or `~` counts) is asked about each time, with
  only Yes and No: the text comes from a website
- a script that names a never-send file is not run
- the rules sent to the chat name the project and scratchpad by path and say who writes where; again when
  `tools=` or `write=` changes. These paths are not masked, so the site sees them. In a `sh` block `$SCRATCH`
  is replaced by the scratchpad before the question
- its output goes out cleaned like every other message

## The question before a shell script

Every agent script that would be asked about (`run_command` in `mode=manual|edits`, a planner's check, a web
chat's `sh` block in any mode) is dry-run first with shish's `tools/dryrun.js` (`$PHALANX_DRYRUN`, else
`~/Sources/shish/tools/dryrun.js`), which writes nothing. `lib/agent/shell-approval.js`.

| Verdict | When | Choices |
|---|---|---|
| read-only | every condition below | Yes, ALWAYS for read-only scripts, No |
| writes | the dry run changed a file | Yes, ALWAYS for read-only, ALWAYS read OR write (dangerous!), No |
| cannot tell | anything else | as writes |

Read-only needs all of: status `ok`, no change, no `after_unknown`, exit 0, empty stderr, and none of what the dry
run gets wrong: `mkdir chmod chown ln kill` (dropped), `eval trap source .` (hide a command), `$VAR`, `~` or a bare
`cd` (its `HOME` is the project). So `grep` that finds nothing and `git status` are asked about.

An ALWAYS answer holds for that sender (`agent-1`, `the model`) until the conversation ends.

## Writing in shell recon

How the agent sends files is a switch of its own, changed like the others:

| `write=` | The agent sends | |
|---|---|---|
| `files` (default) | code-fenced `WRITE_FILE:` / `PATCH_FILE:` blocks | downloadable in the web chat |
| `heredoc` | one shell block writing all files of a reply | goes with clipboard recon |

Such a block is taken with `write=heredoc`, and with `tools=recon` whatever
`write=` says. It is parsed, never run:

- `cat > PATH <<'EOF'` (or `cat <<'EOF' > PATH`), `mkdir -p`, `{`, `}` and
  comments; any other line and the block is judged as a look, and refused
- paths inside the project, not `.git/`, not a never-send file
- an unquoted delimiter only for a body without `$`, backtick or backslash
- shown as diffs and always asked about; `/undo` takes it back

## Resume an unanswered exchange

A reply in the chat that still asks the harness for something (tool calls,
a recon block, file blocks, tasks) is listed and asked about: `resume?`.

| Found | When |
|---|---|
| on opening a planner on a chat | replies after the kept cursor; without a cursor, the chat's last one |
| on a send the bridge refuses with newer turns | the chat's last reply |

- yes: it is handled like a live reply, its results go to the chat; a
  message that was about to be sent goes with them
- no: nothing of it is run, the cursor moves past it and it is not asked
  about again; `/agent replay ID` still takes it
- a reply that asks for nothing raises no question

## Which rules a chat still has

A web chat follows the newest instructions it was given. The planner rules are sent once, so the harness reads
the history (what this session sent, and the chat's items through chat-bridge) before a goal:

| Newest instructions in a user turn | Goal is sent |
|---|---|
| the planner rules | alone (`NEXT GOAL`) |
| a `/review` request or a monitor report | with the planner rules again |
| none in the history | with the planner rules |

The calls a chat may make are listed once: in the planner rules, and in its first `/review` request with
`recon=yes`. A later request says only that they still work; after planner rules the list goes again. The list
names only what is acted on (no `explore` without `allow=explore`); a watching agent's replies run nothing, so
it is told of no calls.

Open (`TODO.md` J22): rules that change between versions.

## Connecting as reviewer

`/agent bridge:SITE role=reviewer` typed by the user tells the chat its new role, once. Without that it keeps
the planner rules and goes on answering in their JSON. Opening the agent again sends nothing, and neither does
a chat whose newest instructions are these already.

| Sent | |
|---|---|
| the role | planning is over, answer in plain text; `/review` requests bring their own format |
| the session | the newest turns of the main model, cut to one message |
| the calls | the list of `/review` (`ask`, `agent`, looks) |

The reply is shown. Its looks are answered, its `ask` is offered as the follow-up of a review is, and its
`agent` call asks the user as any other. `mode=manual` asks before the message goes.

## Replies take effect (`live=`)

A chat's replies are acted on while a planner round, a review or a replay runs. `/agent set [ID] live=on`
keeps it so in between: what is typed into the web chat and answered there takes effect too.

- the chat is looked at every 5 s, and only while the session and the agent are idle
- a reply that asks for something is queued as `/agent replay ID new`: run like a typed command, so it waits
  its turn and Escape stops it; no `resume?` question
- what is always asked stays asked (shell blocks, here-documents; with `mode=manual` every send, task and patch)
- a watching agent's reply to a monitor report is acted on too
- `live=on` is kept with the agent's options; without a terminal it does nothing
- popup: a button with a lamp in the agent's part. Lit: replies take effect now (forced, or a run is on). A
  press switches `live=`

## Activity pane (popup)

A web chat with an agent shows what the agent does, not how to set one up.

| Command chosen | Shown |
|---|---|
| `/agent` | the pane; `settings` opens the form |
| `/review` while a review runs | the pane |
| anything else | its form |

The pane: id, role and site; what it is doing; messages and characters each
way; the last 4 messages (`→` to the chat, `←` from it). A running review
is named first, with its files.

- counts and messages are since the agent was opened in this session
- each `chats` entry the session publishes carries them as `activity`
