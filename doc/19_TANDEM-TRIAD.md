# Tandem and triad: operation with several models (design, 2026-12-22)

Status: PLAN, nothing built beyond what `lib/agent/supervisor*.js`, `architect-client.js`, `agent-selection.js` and
`/triad` already do (those follow an older shape, see "What exists"). Decisions below are the user's statements of
2026-12-22; open questions are at the end.

## Rules (user's words, kept)

- Roles: **architect**, **worker**, **supervisor**.
- **Exactly one model calls tools** (the worker, or in a tandem whichever of the two is the doer). The others observe
  or wait for a report they process; they never touch files or run commands.
- **There is always at least one worker.** A **tandem** is a worker plus one of architect or supervisor; a **triad** is all 3.
  (Decided 2026-12-22; there is no architect + supervisor pair.)
- Goal: learning for tighter control, and detecting **rumination** and **hallucination**.
- The **architect** holds the complete design or recon and writes **bounded prompts** for the worker.
- The **supervisor** monitors execution and feeds back to the architect so the architect's later prompts improve.

## Flow

```
architect --bounded prompt--> worker (tools) --rounds--> supervisor (observes, no tools)
    ^                                                          |
    +------------- feedback: what went wrong, why ------------+
```

## The tandems and the triad

| Mode | Who does tools | Who else | What it is for |
|---|---|---|---|
| worker alone (solo) | worker | nobody | today's default |
| architect + worker | worker | architect waits for the worker's report, then writes the next bounded prompt | task decomposition without a monitor; the report is the only feedback |
| supervisor + worker | worker | supervisor reads every round, nudges or interrupts | the current `--supervisor` mode: control of one model, no planning |
| architect + worker + supervisor (triad) | worker | architect plans, supervisor watches and critiques the prompts | the full loop |

The invariant "one tool caller, and it is the worker" is checked at start, not assumed. The doer is always the worker
role, so a strong model that must act (for example Claude) is simply given the worker role.

## What each role sees and emits

| Role | Sees | Emits |
|---|---|---|
| architect | the design/recon (its own context), the worker's reports, supervisor feedback | a bounded prompt: goal, exact files/anchors, allowed tools, stop condition, token cap |
| worker | one bounded prompt, tool results | tool calls, a final report (done / blocked + evidence) |
| supervisor | a fixed-shape observation per round (`observation()`), not the conversation | `ok`, `nudge`, `interrupt`, and per task a **critique** of the prompt (too wide, missing anchor, ambiguous stop) |

## Detection (what the supervisor looks for)

- **Rumination:** reasoning without a call, the same read repeated (`isFuzzyRepeatCall`, `callSig`), the same plan
  restated, tokens up with no write. Signals exist: `progress.stalled`, `seenCalls`, `createReadStreak`, triage rumination marks.
- **Hallucination:** a claim not backed by a tool result: a file or API that no read or grep returned, a "done" with no
  write, an edit whose `old_string` never matched. Check by cross-reading the report against the round log, not by trusting the model.

## Learning loop

1. Each bounded prompt gets an id; every round of its execution is logged with that id.
2. At the end the supervisor writes one critique row: prompt id, outcome (done / nudged / interrupted / blocked),
   cost (rounds, tokens), failure class (rumination, hallucination, wrong anchor, scope creep), and one concrete
   change to the prompt.
3. The architect receives the critique with its next task and keeps a short **prompt lessons** list per model family
   (what a Qwen needs spelled out, what Gemini ignores). Lessons are data in `~/.cache/phalanx/`, not code.
4. `turns.jsonl` (`doc/07_TURN-DATA.md`) is the outcome source; the supervisor's rows join it by prompt id.

## What exists today (older shape)

- supervisor: observation + decision parser, no-tool client, `--supervisor` and `/supervisor`, lockstep `task_complete`.
- architect: takes an aggregated performance report and answers `NONE`, `RESET:` or `REFINE:`; it does not write the
  worker's prompts, and it has no recon of its own. This is the main gap against the rules above.
- `/triad [solo|watch|refine|off]` and `selectModelForRole` (strength tiers, tools yes/no per role).

## Build order (proposal)

1. **Doer invariant and role pairs**: `/tandem ROLE=MODEL ROLE=MODEL`, refuses two tool callers, names the doer.
2. **Bounded prompt contract**: the architect's output format and a validator (anchors exist, stop condition present,
   token cap), reusing `composeBoundedTask`.
3. **Supervisor critique row** and the prompt id threaded through logs.
4. **Architect reads critiques** and the lessons list; architect + worker tandem first (smallest loop).
5. **Hallucination check** (report vs round log) and the rumination score as supervisor inputs.
6. Measure on tasks that failed overnight (`rerun-failed-tasks`): same task, solo vs tandem vs triad.

## Claude Code as a role (2026-12-22)

Superseded by `20_CLAUDE-SESSIONS.md` (2026-12-25): ways A/B/C, "no per-call veto" (hooks give one) and `claude-peer`
(never built) below are the earlier state.

Wish: phalanx finds a Claude session by name and uses it like another model of the harness, as architect, supervisor
or worker of a tandem or triad. Facts checked on this machine (claude 2.1.x):

- **Locate by name, documented:** `claude agents --json` prints every active session, interactive and background:
  `{ pid | id, name, cwd, kind, sessionId, status|state }`. `claude logs <name>`, `claude attach <name>`, `claude stop`
  take a (partial) name. No input verb: nothing sends a prompt to a running session.
- **`--remote-control`** serves the claude.ai web/phone UI; no documented local API. Its per-session sockets
  (`$XDG_RUNTIME_DIR/cc-socks/<pid>.sock`) and `.key` files are internal; phalanx does not use them.
- **Headless child, documented:** `claude -p --input-format stream-json --output-format stream-json --verbose
  [--session-id UUID | --resume UUID] [--tools ""] [--permission-mode M]`: one long-lived conversation, one JSON event per
  line (`assistant` blocks, `tool_use`, `result` with usage and cost). Spike in `doc/18_PLAN.md` J4.

Three ways to "use a Claude session", by what it can do:

| Way | Controls | Fits role | Cost/limit |
|---|---|---|---|
| A. Headless child owned by phalanx, named in phalanx (`claude:NAME` -> stored `sessionId`, `--resume`) | full: prompts in, events out, tools on or off | architect, supervisor (tools off: a plain `ClaudeCodeClient`); worker (tools on, phalanx reads the event stream) | a new process; not the session the user sees |
| B. Existing interactive session, driven through its tmux pane (`tmux send-keys`, `capture-pane`; `ListAgents` shows the pane) | prompts in, screen out; permission prompts are visible and answerable | any, crudely | screen scraping; races with the user typing |
| C. Claude session joins phalanx's inbox (`claude-peer`, see below) | Claude pulls work, phalanx cannot push into an idle one | architect that the user already talks to | needs the session to watch the inbox |

Recommendation: **A first.** It is the only route with a real input and event API, it fits the "one tool caller" rule
(tools off = observer; tools on = the doer, whose `tool_use` events feed the supervisor like any worker's rounds), and it
is a normal client in `lib/clients/` that `selectModelForRole` can pick. Name lookup: `/tandem architect=claude:phalanx`
resolves `phalanx` first among phalanx's own saved Claude sessions, then offers `--resume` of a matching entry of
`claude agents --json --all` (a copy, never a second writer on a live transcript: `--fork-session`).
B is the fallback for "the session I am already in"; C is for Claude Code as the user's own architect.

Open: a Claude worker with its own tools bypasses phalanx's approval and limit guards, so its `--permission-mode` and
`--allowedTools` must be set from the bounded prompt, and the supervisor sees events only after the fact (no per-call veto).

## Decisions (2026-12-22, all five accepted as recommended)

1. There is always a worker (no architect + supervisor pair).
2. Recon: a Claude architect keeps it in its own long-lived (resumed) context; other models get a harness brief file,
   so a restart loses nothing.
3. The supervisor may interrupt the worker directly for hard stops only (repeated identical calls, token cap, a write
   outside the prompt's scope); softer feedback (nudge, prompt change) goes through the architect.
4. Each bounded prompt is a fresh worker conversation, like `for_each`; the lessons list carries what was learned.
5. "Done" is a gate command named in the bounded prompt; the supervisor checks the report against the round log; the
   architect reviews the diff only when no gate exists.
6. Supervisor cost: cheap checks every round without a model call; its model runs on triggers (stall, repeat, error
   streak, a write) and once at the end for the critique.

## The tight loop (decided 2026-12-24, user)

"Planner, Worker, Reviewer ... in a tight, self-improving loop ... the reviewer does not only review a finished pass,
he continuously controls mainly the worker, can intervene and steer him, and can control and adapt the prompts the
Planner crafts." Planner = architect, Reviewer = supervisor.

This replaces two decisions above: the reviewer steers the worker **directly**, soft feedback too (was 3), and his model
looks at **every round** by default, not only on triggers (was 6).

```
planner --spec--> reviewer (amends) --> worker (tools) <--steer/stop-- reviewer (every round)
   ^                                        |
   +------ verdict, lesson, amendments -----+
```

| Part | Where | Rule |
|---|---|---|
| watch over one worker run | `lib/agent/watch.js` (`makeWatch`), passed to `runToolLoop` as `opts.watch` | one per run, so budgets are per run |
| before a call | `guard(call)` | a write outside `spec.files`/`create` is refused, not run (`run_command` is not checked) |
| after a round | `round(view)` | checks without a model first (repeat, token cap, error streak); then the model: every round since the last question: reasoning, reply, calls with result excerpts (newest 8000 chars); the task, the last steer |
| a "done" answer | `finish(text)` | the reviewer may send the worker back |
| reviewer's answer | one line | `NONE`, `NUDGE: x`, `AMEND: x` (changes the task, recorded for the planner), `INTERRUPT: x` |
| stop | the watch's own | ends this worker run; the user's Esc still ends everything |
| a slow reviewer | 30 s race | no answer is `NONE`; the worker is never blocked longer |

`/tandem run GOAL`: the planner answers one bounded prompt (JSON) or `DONE`; an invalid one is asked again with the
reasons (3 times). The worker may use only the tools and write only the files the prompt names. A task is done when
its gate, run by the harness (approved like any command), exits 0 (or, without a gate, the reviewer did not stop it). Bounds: 8 tasks, 3 failures in a row, Esc.

Before a task goes to the worker the reviewer answers `OK` or a corrected prompt (checked like the planner's). After it
he gives one lesson; the newest 10 per worker model are in `~/.cache/phalanx/lessons.json` and go into every plan.

## Build status

- Step 1 `lib/agent/tandem.js` + `/tandem`: roles, the one-worker rule, mode names (solo, architect, supervisor, triad).
- Step 2 `lib/agent/bounded-prompt.js`: the architect's output format (JSON), validator, renderer.
- Step 3 `lib/agent/critique.js`: prompt id on usage/turn rows, `critiques.jsonl` row per run, `supervisor.critique()`.
- Step 4: the planner of the tight loop reads the task results and the lessons (`tandem-loop.js`).
- Step 5 `lib/agent/hallucination.js`: the worker's report against its round log, no model asked. Findings: an edit that
  failed and never succeeded later; a file named that no call touched and that does not exist; a change claimed with
  nothing written. The planner and the lesson prompt get the findings; a claimed change with nothing written and no
  passed gate fails the task.
- Next: 6 measure.
