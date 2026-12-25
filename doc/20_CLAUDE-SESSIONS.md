# Claude Code sessions in phalanx (plan, 2026-12-25)

Goal: a Claude Code session is a phalanx session: listed, inspected, resumed, transferred, driven and watched from the
TUI, `phalanx-ctl` and the web page. Status: **plan, nothing built**. It replaces way A/B/C of `19_TANDEM-TRIAD.md` and
the open decision of J4 in `18_PLAN.md`. The shape and file table below are the **recommended** choice of the three open
decisions; `## Options` says what each other choice would change.

## Shape: a host process that speaks phalanx's socket protocol

Not an OpenAI-compatible bridge like `chat-bridge`. Chat completions is stateless and the caller runs the tools; a
Claude session is stateful and runs its own. Such an endpoint loses session identity, permissions, interrupt and tool
events. What is worth copying from `chat-bridge` is the separate process.

```
TUI / phalanx-ctl / web  --control socket (JSON lines)-->  phalanx-claude (one per owned session)
                                                              |  stdin/stdout stream-json
                                                              v
                                                           claude -p   (unmodified binary, own tools, own login)
```

- `phalanx-claude` registers `$XDG_RUNTIME_DIR/phalanx/<pid>.json` through `ControlSocket`
  (`lib/agent/control-socket.js`) with `kind: 'claude'`, so `listSessions()`, `ctl.js` and `web/server.js` find it.
  A TUI `/restart` does not end the Claude child.
- It translates stream-json into the events a phalanx session already sends, so the clients need little new code.
  Events with no counterpart are listed in phase 0.
- `findPeers` / `askPeer` must treat `kind: 'claude'` on purpose, not by accident.

New code, all in `lib/claude/` (nothing in `repl.js`):

| File | Owns |
|---|---|
| `transcript.js` | the only reader of `~/.claude/projects/**.jsonl` |
| `catalog.js` | which sessions exist and what state each is in |
| `child.js` | spawning `claude -p`, stream-json in and out |
| `host.js` | the `phalanx-claude` process: child + `ControlSocket` + approvals |
| `transfer.js` | both directions of history and context |
| `drive.js` | tmux input into sessions phalanx does not own |
| `attach.js` | the TUI's side of a host: a persistent control-socket client |
| `hook.js` | the program Claude Code runs as a hook: asks the host, prints the decision |

`lib/clients/claude-code-client.js` (the `chat` / `chatStream` shape of `OpenAIClient`, tools off) serves the tandem
architect and supervisor; `parseDesignator` already returns `claude:NAME` as a route. A tandem **worker** is not this
client but an owned host session with tools on, whose events feed the supervisor.

## In the TUI

There is no attach view today. The nearest code is `askPeer` (`lib/agent/peer.js`), which connects, sends lines and
collects `output` until `ready`. And Enter in `/sessions` calls `restartHook({ session })`, which loads a phalanx
`session.json` and cannot open a host. So:

- Enter on a Claude row starts (or finds) its host and **attaches**: typed lines go to the socket, `output` is printed,
  `ask` events open the usual prompt and answer with `ask_reply`; `/detach` returns, the host keeps running.
- A live session phalanx does not own opens read-only, offering fork, or take-over once the user has ended it.
- `web/server.js` `publicList` passes only id, name, model and mock: add `kind`.

## What can be done with which session

| Session | Inspect | Send a prompt | How (recommended) |
|---|---|---|---|
| owned by phalanx | full, live | yes | stream-json |
| ended | transcript | yes, adopt it | `--resume ID` from its own cwd, or `--fork-session` |
| background (`claude --bg`) | transcript, `logs` | after take-over | `claude stop`, then adopt |
| live interactive | transcript | after take-over, or in a fork | the user ends it, then adopt; tmux input as an add-on |

- **No documented API pushes a prompt into an arbitrary running session.** Remote Control serves claude.ai only;
  `claude --resume ID "prompt"` with piped I/O sends nothing and exits 1. What exists needs a setup at launch or a
  terminal to type into (options B).
- **One writer per transcript.** Before every resume ask both `claude agents --json --all` and phalanx's own registry
  (a host publishes its Claude `sessionId` in the info file; `-p` children may not be in Claude's list). Live: fork.

## Options

Size: S one file or a few edits, M a few files with tests, L a layer of its own.

### A. Architecture (where the Claude child lives, and who reads its data)

| Option | Built / dropped | Cannot | Size | Phases |
|---|---|---|---|---|
| **A1. `phalanx-claude` host in qjsm** | `child.js`, `host.js`, `attach.js`, `hook.js`, own transcript reader | rely on documented formats for transcripts, interrupt or prompts | L | as listed |
| A2. child inside the TUI process | no `host.js` socket side, no `attach.js`: events render like a normal turn | survive a TUI exit or `/restart` (the next turn resumes by id; a running turn is lost); be driven by ctl or web except through that TUI | M | 2b mostly gone |
| A3. OpenAI-compatible endpoint (like `chat-bridge`) | an HTTP server and a normal client | session identity, approvals, interrupt, tool events; needs a private extension for each | M, then grows | 2-4 do not fit |
| A4. Agent SDK sidecar (node or bun) | `child.js` becomes a JS sidecar speaking to the host; `transcript.js` shrinks | run without a second JS runtime and an npm package | M | 0, 1, 2 |
| A5. hybrid: A1, SDK only to read transcripts | `transcript.js` becomes a sidecar call to `listSessions` / `getSessionMessages` | avoid the second runtime | S | 1 |

- A4 is the only **supported** route for the three weak spots of A1: history (`getSessionMessages`), approvals
  (`canUseTool`), interrupt (`interrupt()`). Not checked: whether it can use the installed binary, what `getSessionMessages` returns for compacted and branched sessions.
- A2 is a smaller first step towards A1: `child.js` and `transfer.js` carry over, the TUI rendering partly.
- **Recommended: A1, with A4 as the named fallback** if the phase 0 spikes for stdin, hooks or interrupt fail.
- **Due:** before phase 1 if A5 is on the table, else before phase 2.

### B. Live sessions phalanx did not start

| Option | Built / dropped | Cannot | Size |
|---|---|---|---|
| B1. read-only plus fork | `drive.js` dropped | reach the running session; the fork diverges, and two agents edit one working tree (a git worktree for the fork avoids it) | S |
| **B2. take over** | the live check and a `/claude adopt` | act while the other one runs: the user ends it first (`claude stop` for background), phalanx never kills without asking | S |
| B3. tmux input | `drive.js` | see an approval prompt except by `capture-pane`; avoid colliding with half-typed input | M |
| B4. channel | an MCP server, a launch wrapper adding `--dangerously-load-development-channels` | reach sessions started without it; research preview, events dropped silently | M |
| B5. hook mailbox (`asyncRewake`) | a hook in the user's settings (or added by a wrapper) watching a per-session inbox | speak as the user: the text arrives as a system reminder; unverified | M |
| B6. relay: an owned child calls `SendMessage` to the target | a tool allowance and a prompt template | speak as the user (it arrives as a peer's message); costs a model turn; unverified in `-p` | S |
| B7. the `cc-socks` sockets directly | rejected: internal, breaks without notice | | |

- B3 in detail: match the session's `pid` through its parents to `tmux list-panes -a -F '#{pane_pid}'`; type only
  while `claude agents --json` says idle; paste multiline text with `load-buffer` / `paste-buffer -p`; read the reply
  from the transcript tail, the screen only for prompts. It works for any session already in tmux (the live ones
  checked on 2026-12-25 were).
- B4 and B5 need `phalanx-claude wrap -- claude ...` (or a settings entry) from then on; B4 adds permission relay.
- **Recommended: B1 and B2 first, B3 as an add-on**, B4-B6 only for a need the others do not meet.
- **Due:** before phase 4. B1 comes with `/claude fork` in phase 2b and needs no decision; phase 4 adds
  `/claude adopt` (B2), phase 4b tmux input (B3).

### C. Approvals of owned sessions

stream-json already shows every tool call, so a hook is needed only to **veto**, not to watch.

| Option | Built | Cannot | Nobody attached |
|---|---|---|---|
| C1. `PreToolUse` on every call | `hook.js`, an `approve` message in `ControlSocket`, a policy in the host; plus a prompt handler (C2 or C3) for calls that ask rules still hold, since a hook `allow` does not skip them | be quiet: a policy must let reads through | the host answers: deny, or `defer` (ends the turn, resumable) |
| C2. `PermissionRequest` only | `hook.js`, the same message | veto what the user's settings already allow | the host answers deny after a wait |
| C3. `--permission-prompt-tool` | an MCP server in the host instead of `hook.js` | be designed yet: its contract has not been read | as C2 |
| C4. `--permission-prompts none` + `--allowedTools` | flags only | ask anything | deny, always |
| **C5. per session: C2 or C1** | C1's parts plus a setting | | per the two rows |

- Fail closed, per hook:
  - `PreToolUse`: a failure or timeout (600 s) does not block by default. Set `"onFailure": "block"` and let `hook.js`
    exit 2 when it cannot reach the host.
  - `PermissionRequest`: exit 2 is not read as a decision. `hook.js` prints an explicit deny (JSON shape not read yet).
    With no decision `-p` should deny anyway; phase 0 confirms both.
- **Recommended: C5.** Ordinary sessions ask where Claude would ask (C2); tandem workers check every call (C1), where
  the supervisor's veto is the point. This replaces "`PreToolUse` for all" as the default.
- C4 is the fallback if hooks fail the spike.
- **Due:** before phase 2.

### Subscription login (the user has Claude Pro and no API key; docs read 2026-12-25)

- `claude -p` and the Agent SDK draw from the subscription's limits when signed in with the plan (support.claude.com
  article 15036540, update of 2026-10-07). Owned sessions and tandem workers share that quota with interactive use.
- Allowed: the user signing in to the unmodified binary. Not allowed: offering that login to others, or routing their
  requests through it (code.claude.com/docs/en/legal-and-compliance). That personal use of the SDK falls under the
  first is a reading of those pages, not a stated sentence; the SDK overview tells product developers to use API keys.
- No `--bare`: it needs an API key. An `ANTHROPIC_API_KEY` in the child's environment would take over billing.
- Phase 0: confirm the SDK picks up the existing login.

## Inspect

The entry format is documented as internal and may break on any release, so one tolerant reader with fixtures:

- order by the `parentUuid` chain from the leaf, not by file order; a `compact_boundary` has `parentUuid: null` and
  continues at `logicalParentUuid`
- parallel tool calls may branch: a fixture checks that every `tool_use` and its `tool_result` survive the walk
- subagents have their own files, `<session>/subagents/agent-*.jsonl` with a `.meta.json`
- merge `assistant` records with the same `message.id` (948 records, 551 ids in one local transcript)
- handle `isSidechain`, `system/compact_boundary`; skip unknown types
- list from the head and tail of each file (861 MB here); parse whole only on open
- note the retention: 30 days by default (`cleanupPeriodDays`), so "keep" means copying into phalanx's session cache

`/sessions` gets a source column (phalanx / claude), the same filter, `i` inspect and Enter.

## Transfer

- **Claude -> phalanx:** parsed messages to `session.json`; thinking dropped; Claude's tool calls and results
  flattened to text, so another model does not call tools it does not have. Default: a brief plus the last N turns;
  whole history on request, checked against the target's context size.
- **phalanx -> Claude:** there is no import API. A fresh session gets a handover prompt (task, decisions, files, last
  turns, path of the full history). No hand-written `.jsonl`.
- **Claude -> Claude:** `--resume` / `--fork-session`.

## Approvals and safety

- The host is its own process: a question goes into a `PromptBroker` (`lib/agent/prompt-broker.js`, the `ask` side of
  `ControlSocket`), so TUI and web can answer. `lib/agent/approvals.js` serves the TUI's own turns; how much of its
  policy the host can reuse has not been read.
- Child without the MCP servers of the account when in pure-model mode: `--tools ""`, `--strict-mcp-config`.
- Never read, copy or forward credentials. The user's own login in the unmodified binary only; nothing served to
  others (code.claude.com/docs/en/legal-and-compliance).
- Decide the child's environment explicitly: an inherited `ANTHROPIC_API_KEY` changes what is billed.

## Phases

Common to every option: the catalog, inspect, transfer, and the live check before a resume.

| # | Work | Needs | Verified by |
|---|---|---|---|
| 0 | Spikes: long-lived child with streaming stdin/stdout from qjsm; hooks via `--settings` in `-p`, else via `--plugin-dir` (which calls reach each); SIGINT then `--resume`; `--include-partial-messages`; `claude stop` then `--resume`; event mapping; whether the user's own hooks run in the child and can rewrite an input after phalanx approved it (one here rewrites `ls` to `rtk ls`); Agent SDK (binary, existing login, history calls) | | a note here per question, with the command and its output |
| 1 | `transcript.js`, `catalog.js`; Claude sessions in `/sessions` and web history, read-only | A, if A5 | fixture tests; open the 5 largest local transcripts |
| 2 | `child.js`, `host.js`, `hook.js`: owned sessions, approvals, interrupt, usage and cost into the ledger | A, C | tests against a fake `claude` that replays NDJSON; one live smoke on haiku |
| 2b | `attach.js`, `/claude new\|resume\|fork NAME`, Enter in `/sessions`, `kind` in web | (gone with A2) | a terminal test: attach, prompt, answer an approval, detach, `/restart`, attach again |
| 3 | `transfer.js`: `/claude export`, `/claude handover` | | round-trip tests; a transferred session answers a question about its history |
| 4 | `/claude adopt` (B2) | B | fake `claude` with a live and a stopped session |
| 4b | `drive.js`: tmux input (B3) | B | a scratch tmux session running the fake |
| 5 | `claude-code-client.js`, `claude:NAME` in `/tandem` for architect and supervisor (tools off); workers as owned sessions with a per-call veto (C1) | C | tandem test with the fake |
| 6 | Only if asked: A3 over the pure-model client (loopback), B4, B5, B6 | | |

All of it is qjsm code (`Bun.listen` in `ControlSocket` is qjs-lws's compatibility API). The child is spawned as
`startBridge` (`lib/gateway/bridge-process.js`) does it: `os.pipe`, `os.exec` with `block: false`, `setReadHandler`;
new here is a second pipe for stdin that stays open, with partial writes handled.

## Not verified

The `--permission-prompt-tool` JSON contract and a stream-json interrupt message are not documented. Whether `--settings`
takes hooks, and whether `asyncRewake` works, comes from a partial read of the docs. Everything said about the Agent SDK
beyond its function names, and B6, is unchecked: phase 0.
