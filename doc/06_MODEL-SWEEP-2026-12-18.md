# Model usefulness sweep, 2026-12-18

Bounded sweep driven through `phalanx-ctl` against the live session
`phalanx`. Models ran only inside that session, never inside Claude
Code. No limits, ratings or breaker thresholds were changed.

**Status: batch 1 is incomplete and mostly inconclusive.** 8 models were
planned; 3 were attempted; only qwen3.8-27b was actually measured. Both
Gemini models failed upstream and the session failed over to qwen3.8-27b,
so the "passes" that follow a Gemini `/model` are qwen3.8-27b work. The
other 5 models never ran: the sweep was stopped at gemini-flash on request,
and the session itself was gone when the data was collected (no process, no
control socket).

## Setup

- Survey: `/gateway models` 320 of 509 ready; `/gateway limited` 64, none
  of the 8 candidates.
- Candidates (rate): qwen3.8-27b 98, gemini-3.8-flash 95, gemini-3.5-flash
  95, gemini-flash 94, agnes-2.5-flash 93, nemotron-3-ultra-550b-a55b 91,
  qwen3.8-flash 83, gemini-3.1-flash-lite 83.
- T1 read-only: "Where is /limits implemented, and which file holds the
  limits table?" Truth: `lib/commands/limits.js`, table `LIMITS` in
  `lib/agent/limits.js`.
- T2 small edit: add the check `on beats grade` to
  `tests/test-tool-mode.js` (`toolMode('on','emulated')` is `native`,
  `toolMode('emulated','none')` is `emulated`), run the test. The asked
  "auto picks native for an unknown grade" already existed and passed, so
  an equivalent new check replaced it.
- T2 touches the harness, so the session asks "Change the harness itself?
  0=Yes, this edit | 1=Yes, whole session | 2=No". It was answered only
  with `phalanx-ctl reply ID "Yes, this edit"` (option 0), never with the
  whole-session option.
- Times below are UTC (`turns.jsonl`); local time is one hour later.

## Turn rows

`edits`, `verified` (test passed after the edit), `firstEditRound`,
`rounds`, tokens = prompt + completion, `prose` = `endedInProse`.
`sec` = turn time.

| UTC | task | requested | models seen in the row | stop | edits | verified | 1st edit rd | rounds | tokens | prose | failovers | failed req | sec |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 10:32 | T1 | qwen3.8-27b | Qwen3.8-27B, custom/Qwen3.8-27B | ok | 0 | - | - | 1 | 39609 | yes | 0 | 0 | 63 |
| 10:33 | T2 | qwen3.8-27b | same, + qwen3.8-27b | interrupted | 0 | - | 2 | 2 | 47503 | yes | 0 | 1 | 61 |
| 10:40 | T1 | qwen3.8-27b | custom/Qwen3.8-27B | ok | 0 | - | - | 0 | 28517 | yes | 0 | 0 | 15 |
| 10:41 | T2 | qwen3.8-27b | Qwen3.8-27B, custom/..., qwen3.8-27b | interrupted | 0 | - | 2 | 2 | 42777 | yes | 0 | 1 | 51 |
| 10:44 | T2 | qwen3.8-27b | ovh/Qwen3.8-27B, qwen3.8-27b, **gemini-3.5-flash**, Qwen3.8-27B, custom/... | ok | 1 | yes | 3 | 4 | 67931 | yes | 2 | 2 | 156 |
| 10:44 | T2 | qwen3.8-27b | custom/Qwen3.8-27B | ok | 0 | - | - | 1 | 31239 | yes | 0 | 0 | 17 |
| 10:45 | T1 | qwen3.8-27b | **gemini-3.8-flash** > custom/Qwen3.8-27B | ok | 0 | - | - | 0 | 29578 | yes | 0 | 1 | 67 |
| 10:46 | T2 | qwen3.8-27b | custom/Qwen3.8-27B | ok | 1 | yes | 2 | 3 | 65604 | yes | 0 | 0 | 32 |
| 10:47 | T1 | gemini-3.5-flash | gemini-3.5-flash | **error** | 0 | - | - | 1 | 27989 | no | 0 | 0 | 68 |
| 10:48 | T2 | qwen3.8-27b | gemini-3.5-flash > custom/Qwen3.8-27B | **error** | 0 | - | - | 3 | 48969 | no | 1 | 1 | 61 |

Reading the rows: the two 10:33 and 10:41 interruptions are the
harness-prompt cancel (my runner's first version, before the prompt could
be answered). The 10:44 T2 with 1 edit is the manual `reply` run. The
10:46 T2 is the "gemini-3.8-flash" T2: its only model is qwen3.8-27b.
Edits were all by Qwen3.8-27B.

## Errors and failovers seen during the sweep (`events.jsonl`)

- 10:41:47 Qwen3.8-27B skipped 2 min: ran out in the gateway chain.
- 10:42:46 nemotron-3-ultra-550b-a55b skipped 2 min: rate limited or
  quota used up (seen during failover, not run by the sweep).
- 10:43:36 gemini-3.5-flash skipped 10 min: every route failed upstream;
  failover to qwen3.8-27b.
- 10:45:19 gemini-3.8-flash skipped 10 min: every route failed upstream;
  failover to qwen3.8-27b.
- 10:48:18 gemini-3.5-flash skipped 10 min: every route failed upstream;
  failover to qwen3.8-27b.

## Harness findings

1. `/model NAME` does not pin. With failover on, a failed model hands the
   rest of the turn, and the following tasks, to qwen3.8-27b. A sweep
   needs `--no-failover` (README, "Automatic failover") or the result of a
   row must be read from `models`, not from the model that was asked for.
2. False nudge on a read-only answer: after a correct T1 answer the
   harness nudged "announced an action without a tool call" and the model
   replied with a second, empty "done" message (every T1 run).
3. A nudge "grep failed 2 times in a row" fired after two greps that returned lines
   (qwen3.8-27b T1, first run).
4. gemini-3.5-flash T1 ended with `error: cannot read property
   'setPrefill' of undefined` after a correct answer. A defect to enter in
   `BUGS`; not entered yet (see Pending).
5. Harness-edit prompt answered through `phalanx-ctl`: `send` printed the
   prompt without its ID (exit 3 came before `ask_open`); fixed so it
   prints `? ID kind title 0=... | 1=... | 2=...` and the answer command.
   `reply ID "Yes, this edit"` settled it (`answered by ctl: 0`), the edit
   landed and the test passed. Option numbers are 0-based; the prompt text
   shows them 1-based, which is easy to get wrong (`reply ID 1` is "whole
   session"), so the option text is the safe form.
6. A queued prompt survived the failover: the T2 that began on gemini-3.5
   flash was finished by qwen3.8-27b without being resent.
7. The model caught an attachment mismatch: in the gemini T2 rows the
   attached `tests/test-tool-mode.js` lacked the check and the model
   verified the disk with `grep` before editing. The cause was the sweep
   itself: the runner reset the test file between tasks, so older
   attached copies were stale. A runner artifact, handled correctly.

## Ranking (what the data supports)

- Useful: **qwen3.8-27b**. T1 correct in 15-63 s with no edit; T2 correct
  twice (1 edit, test passed, first edit in round 2-3, 3-4 rounds, 32-156 s).
  Weak points are the nudges above, not the model.
- Provider failures, not model quality: **gemini-3.8-flash** and
  **gemini-3.5-flash** ("every route failed upstream", 10 min skips). One
  gemini-3.5-flash T1 answer was correct (`limits.js`, `limits.js` table)
  before the `setPrefill` error. No coding verdict possible.
- Not run, no data: gemini-flash, agnes-2.5-flash,
  nemotron-3-ultra-550b-a55b (rate limited during failover only),
  qwen3.8-flash, gemini-3.1-flash-lite.
- Weak answers to demote: none found.
- Dark horses: none found.

## Pending

- Rerun the 5 models that did not run, and the two Gemini models when
  their routes are back, with failover off. Do not start before this
  report is reviewed.
- The session `phalanx` (pid 4064901) was gone when this was written;
  start it again (`phalanx --listen --name phalanx`) before a rerun.
- `BUGS` entries: the `setPrefill` error and the two false nudges.
- Uncommitted from this session, kept out of this commit: `ctl.js`
  (reply by option text, prompt printed on `send`), `lib/agent/ask-answer.js`,
  `tests/test-ask-answer.js`, their `ChangeLog` hunk and `TODO.md` Y12/Y13.
