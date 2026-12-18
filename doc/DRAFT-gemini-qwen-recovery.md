# Gemini/Qwen recovery, Phase 0 evidence (2026-12-18)

Read-only. Sources: `~/.cache/phalanx/{turns,usage,events}.jsonl`,
`docker logs freellmapi-freellmapi-1 --since 48h`.

## Findings that change the handoff's premise

- The hold is real but is NOT what kills most rows. In 48 h, usage rows
  with ttfb >= 10 s: Qwen3.8-27B 106 ok (all with usage), gemini-3.5-flash
  30 ok, gemini-flash-latest 26 ok, gemini-3.7-flash 7 ok. A turn that
  reasons past 15 s commits headers at ~15.0 s (ttfb 15018..15107 in
  turns.jsonl) and then usually finishes fine.
- Rows with ttfb >= 10 s, status 200, NO usage, error `interrupted`
  (hold-then-nothing): 10 rows (gemini-flash 4, Qwen3.8-27B 3,
  gemini-3.5-flash 3). Only these match failure mode 1.
- The gateway log has zero REASONING_HOLD lines (the hold does not log).
  Mid-stream errors in 48 h: Agnes 7, Qwen3.8-27B 3 ("aborted"),
  Nemotron-Ultra 2, all "empty completion"/"aborted". No "stream
  interrupted" line at all: that text is phalanx-side, from
  `openai-client`.
- Dominant gateway failures per model are upstream 502 ("All N routed
  attempt(s) failed with upstream provider errors"), 429 "keys paused by
  provider free limits", and "empty completion" from google and
  cloudflare routes (a0..a4 retries within seconds).

## Table

| model | status now | dominant failure | evidence (48 h) |
|---|---|---|---|
| gemini-3.8-flash | skipped 10 min after each try | upstream 502, then 429 | 502 x4, 429 x2, hold-no-usage x2 |
| gemini-3.5-flash | cooldown cycles | upstream 502 | 502 x19, hold-no-usage x3, ok x30 |
| gemini-flash | cooldown cycles | upstream 502 / 429 quota | 502 x5, 429 x4, hold-no-usage x6, ok x54 |
| gemini-3.7-flash, 3.6, robotics | not candidates | empty completion (google) | 5 + 5 retries per request |
| qwen3.8-27b | "every key at its limit, until 12:59" | quota (429), cloudflare empty completion | 429 x4, 502 x2, hold-no-usage x3 (+4 interrupted), ok x159 |

Mode 3 (multi-provider) has no direct evidence: every failing gemini row
says "All 1 routed attempt(s)", i.e. one route, not three. Mode 4 is
true: `stop:"error"`/`interrupted` rows carry no cause field.

## Consequence for the plan

- A1 (tag gateway failures, keep them out of model blame): needed, the
  strongest effect. Also tag quota and upstream 502, not only the hold.
- A2 (headroom gate in pickNext): needed; quota-dead qwen is rated 98.
- A3: skipped, no evidence (single-route failures).
- A4: skipped as a code change, the hold lets 100+ rows through.
- Track B: the hold-then-nothing rows (10 of ~330) are the only
  evidence; B2 (real error text in the final frame) is the cheaper fix.
