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

# Key-scope widening (2026-12-18): stopped, nothing changed

Dashboard API only, no code edits, no restart. Final state: every key's
`modelScope` is identical to the start (verified by diffing GET /api/keys).

## Phase 0: which qwen*/gemini* models are blocked by key scope

A model is blocked only when every enabled key of its platform has a
scope that omits it. Models with another open key are not blocked.

| platform | key ids (scope size) | blocked qwen*/gemini* models | scope holds |
|---|---|---|---|
| inferbase | 108 (7), 109 (6), 110 (5) | ~25 qwen3-* (qwen3-7-max, qwen3-8-max, qwen3-5-397b, ...) | deepseek, qwen3-235b-a22b-2507, xiaomi-mimo, zai-glm |
| xkiro | 19 (9) | 21 qwen/*:free | 8 mistralai/*, sensenova |
| freeinference | 13 (1) | qwen3.6-35b | deepseek-v4-flash only |
| dreamprompting | 22 (7) | google/gemini-2.5-flash, gemini-3.1-flash-lite | other providers' models |
| aihorde | 117 (14) | ~20 small Qwen (0.6B..9B) | key 21 (no scope) is open, not blocked |
| google | 2 (12) | gemini-robotics-er-2-preview, gemini-4-hydrogen | keys 1, 61, 62, 85, 86 have no scope, not blocked |

Google gemini-2.5/3.x flash are in key 2's scope and the other google keys
are unscoped: they are NOT key-scope limited. Their limits are quota and
upstream 502 (see above).

## Phase 1: one reversible trial, then reverted

- key 108 (inferbase), old scope (7 ids, listed in the table above):
  `deepseek-v4-1-flash:fp8, deepseek-v4-flash-vision-exp:fp8,
  qwen3-235b-a22b-2507:fp8, xiaomi-mimo-v2-6-flash-rl:fp8,
  xiaomi-mimo-v2-6-pro-rl:fp8, zai-glm-5-3-flash:fp4, deepseek-v3:fp4`
- widen: `PATCH /api/keys/108 {"modelScope": null}` -> `{"success":true}`
- one probe, `qwen3-7-max` via /v1/chat/completions: the router picked
  blaze (`blaze/free/qwen3.7-max`, 503), not inferbase. Inconclusive.
- revert: `PATCH /api/keys/108 {"modelScope": [<the 7 ids above>]}` -> ok.

## Why I stopped

- The scopes are not uniform "gaps": inferbase keys hold 5, 6 and 7
  different ids, xkiro's key holds mistral models, freeinference's one.
  That is the shape of per-key entitlement, not an accidental allowlist.
  Widening promises models the key may not be entitled to upstream; the
  router would then spend attempts (and penalties) on routes that fail.
- The one trial gave no evidence that widening unblocks anything.
- The handoff's rule: a key genuinely limited upstream is not forced.

## Needed to go on (the user's call)

- Confirm that a given key really is entitled to its platform's whole
  catalog (e.g. ask the provider or test with a direct upstream call using
  the real key). Then widen that key only, one platform at a time.
- If widening is wanted anyway: the candidates by value are inferbase
  108/109/110 and xkiro 19; revert as in Phase 1 (old scopes are in the
  table and in `/api/keys` history above).
- Deleting a scope would make the router try that key for ~1500 catalog
  models; consider a targeted add of the specific ids instead.

# Frontier hunt: deepseek / kimi / glm (2026-12-18)

Availability from `loadAvailability` (what `/gateway limited` prints),
plus `/v1/models` and `/api/keys`.

## Scope change applied (key 108, inferbase)

The five scope-blocked models were reachable only through inferbase,
whose keys 108/109/110 all omit them. One probe each through
`/v1/chat/completions` after adding the ids to key 108 only: all 200,
routed via inferbase, real answers.

- old scope: the 15 ids of key 108 (the one in `/api/keys` before this
  change; the first 7 are listed in "Phase 1" above, the rest are the
  qwen3-coder/next/vl, minimax-m3, qwen3-30b/32b ids).
- new scope: old + `deepseek-v3-1:fp4`, `deepseek-v3-2:fp4`,
  `zai-glm-4-6:fp4`, `zai-glm-4-7:fp4`, `zai-glm-4-5-air`.
- revert: PATCH /api/keys/108 {"modelScope": <old, without those 5>}.
- keys 109 and 110 unchanged (the earlier "stopped" note concerned
  widening to null; this is a targeted add of ids that were proven).
- the scope widening of inferbase 108-110 / dreamprompting 22 in the
  earlier section changed nothing (reverted), so it touched no deepseek model.

## State (before the change)

| model | state | by | back | providers |
|---|---|---|---|---|
| deepseek-v3.1-fp4, v3.2-fp4 | scope-blocked, FIXED | key scope (key 110) | not by waiting | inferbase |
| glm-4.6-fp4, glm-4.7, glm-4.5-air | scope-blocked, FIXED | key scope (key 110) | not by waiting | inferbase (+puter needsKey, electronhub) |
| deepseek-v4-flash-thinking | quota-wait | no credits | 21:55 | electronhub |
| deepseek-v4-flash-0731 | ready (one route out of credits) | no credits, key scope | - | electronhub,inferbase,puter,router9,voidai |
| deepseek-v4-flash, v4.1-flash, v4.1-flash-1017 | ready (inferbase route outside scope) | key scope | - | several |
| deepseek-v4-pro, v4-1-flashfp8, v4-flash-vision-expfp8, v3fp4, flash | ready | - | - | custom, modelscope, router9, silvr, voidai, inferbase |
| glm-5.2, glm-5.3, glm-5.3-flash(-2), glm-4.7-flash, 4.6v-flash, 4.5-flash | ready (4.7-flash and 5.3-flash have a no-credits route; 5.3 routes "not on tier") | - | - | - |
| upstream-entitlement blocks | none found | - | - | - |
| needsKey (no provider key): deepseek-v3.2, v4-pro-0813, v4.1-flash-1214, glm-5, 5-turbo, 5.1, kimi-k2.5/2.6/2.7-code, kimi-k3, glm-4.6 | not usable | key | - | puter, voidai, aclide, ... |

## Update 2026-12-18 (second pass)

- Scopes of inferbase 108/109/110 and dreamprompting 22 were widened by adding
  specific ids (not null); see `doc/DRAFT-key-scopes-2026-12-18.md`. None reverted.
- Direct call through the gateway on localhost (no 401/403): `qwen3-next-80b-a3b-instruct:fp8`
  200 via inferbase. The raw upstream key stays hidden (`reveal` is password-guarded),
  so "direct" means gateway-direct, not inferbase-direct.
- Router pick: the earlier `qwen3-7-max` went to blaze because the router offered only
  blaze for that name (inferbase's id is `qwen3-7-max` on another catalog entry); that
  is the route table, not scope. qwen3.8-flash: no tool-capable route (see report).
- Inferbase free plan caps 8192 input tokens per request (402), which ends the
  harness turns.
- T2 rows: qwen3.8-flash none; qwen3.8-27b parked on `pmxsxilpi-1`; gemini-3.5-flash not run.

## Handoff for the free models (2026-12-18)

Status below is the user's word unless a doc says otherwise; re-check with `/gateway models` first.

### Scope unlocks (kept, none reverted)

Dashboard API: `PATCH /api/keys/<id> {"modelScope": <old>}`. Old scopes and payloads: `doc/DRAFT-key-scopes-2026-12-18.md`.

| key | added ids | revert |
|---|---|---|
| 108, 109, 110 (inferbase) | qwen3-coder-480b-a35b-instruct:turbo, qwen3-next-80b-a3b-instruct:fp8, qwen3-vl-235b-a22b-instruct(:fp8), qwen3-vl-30b-a3b-instruct:fp8, minimax-m3:fp8, qwen3-30b-a3b:fp8, qwen3-32b:fp8 | old scope in the key-scopes doc |
| 22 (dreamprompting) | cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast | same |

inferbase is limited by its free plan (8192 input tokens per request, ~8 h key pause), not by scope.

### Model states

| state | models |
|---|---|
| proven T2 | qwen3.8-27b; gemini-3.8-flash + gemini-3.5-flash (pair) |
| newly ready, not probed | deepseek-v4-pro, deepseek-v4-flash, glm-5.3, zai-glm-4.7:fp4, kimi-k3.1-pro |
| quota-wait | deepseek-v4-flash-thinking (back ~21:55) |
| dead | key scope not widened or no provider key (needsKey: deepseek-v3.2, v4-pro-0813, glm-5, kimi-k2.5/2.6, glm-4.6, ...); qwen3.8-flash (no tool-capable route) |

### Next steps for free models

1. One bounded T2 probe each, no sweep: deepseek-v4-pro, deepseek-v4-flash, zai-glm-4.7:fp4, kimi-k3.1-pro.
   Pin with `--no-failover`; record the result row.
2. Enable the response cache (own prompt; take it from the handoff summary).
3. Gateway routing note: done, `doc/10_GATEWAY-PROPOSALS.md` 4.3 (no code).
