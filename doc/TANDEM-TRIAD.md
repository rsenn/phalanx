# Tandem and triad: operation with several models (design, 2026-12-22)

Status: PLAN, nothing built beyond what `lib/agent/supervisor*.js`, `architect-client.js`, `agent-selection.js` and
`/triad` already do (those follow an older shape, see "What exists"). Decisions below are the user's statements of
2026-12-22; open questions are at the end.

## Rules (user's words, kept)

- Roles: **architect**, **worker**, **supervisor**.
- **Exactly one model calls tools** (the worker, or in a tandem whichever of the two is the doer). The others observe
  or wait for a report they process; they never touch files or run commands.
- A **tandem** is any 2 of the 3 roles; a **triad** is all 3.
- Goal: learning for tighter control, and detecting **rumination** and **hallucination**.
- The **architect** holds the complete design or recon and writes **bounded prompts** for the worker.
- The **supervisor** monitors execution and feeds back to the architect so the architect's later prompts improve.

## Flow

```
architect --bounded prompt--> worker (tools) --rounds--> supervisor (observes, no tools)
    ^                                                          |
    +------------- feedback: what went wrong, why ------------+
```

## The three possible tandems

| Pair | Who does tools | Who else | What it is for |
|---|---|---|---|
| architect + worker | worker | architect waits for the worker's report, then writes the next bounded prompt | task decomposition without a monitor; the report is the only feedback |
| supervisor + worker | worker | supervisor reads every round, nudges or interrupts | the current `--supervisor` mode: control of one model, no planning |
| architect + supervisor | the architect's prompt is executed by... | | needs a doer: here the architect IS the doer (tools on), the supervisor watches it; use when the strongest model must act but is prone to drift |

So in a tandem the role that holds tools is chosen, not fixed: `doer` = worker by default; in architect + supervisor the
architect takes the tools. The invariant "one tool caller" is checked at start, not assumed.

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
4. `turns.jsonl` (`doc/TURN-DATA.md`) is the outcome source; the supervisor's rows join it by prompt id.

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

## Open questions (answers change the build)

1. In architect + supervisor, is the architect really the doer, or should the pair always include a worker?
2. Does the architect keep its recon in its own context (long-lived) or does the harness hand it a brief per task?
3. May the supervisor interrupt the worker alone, or must it go through the architect (slower, more control)?
4. One bounded prompt per worker conversation (fresh context, like `for_each`) or one long conversation?
5. How is a worker's "done" accepted: supervisor sign-off, a test/gate command, or the architect's review?
6. Cost ceiling: how many extra model calls per worker round are acceptable (supervisor every round, every N, on triggers)?
