# Proposal: the gateway reasoning hold (freellmapi), 2026-12-18

Read-only diagnosis. Nothing in freellmapi was edited.

## What the code does

- `server/src/lib/fallback-loop.ts:245` `REASONING_HOLD_MAX_MS = 15_000`.
- `routes/proxy.ts:3019`: in the stream loop, reasoning-only chunks with
  no text and `Date.now() - attemptStart >= 15 s` call `flushHeaders()`
  (not for `response_format`). From then on `headerSent` is true.
- `routes/proxy.ts:3275-3290`: an attempt that ends with no text and no
  tool calls throws `empty completion ...`.
- `routes/proxy.ts:3135-3145`: with `headerSent`, the catch logs the real
  message (`Mid-stream error from X: <message>`) but writes the fixed
  payload `Provider error (X): stream interrupted` to the client. The
  same text is fixed in `anthropic.ts:1669` and `responses.ts:1671`.

So after the commit no failover is possible, and the client learns
neither the cause (empty completion, aborted, upstream 5xx) nor whether
the model or the route failed.

## How often (48 h, phalanx logs)

10 turns of ~330 gemini/qwen rows ended in hold-then-nothing (ttfb >= 10 s,
status 200, no usage). 100+ other rows crossed 15 s and finished fine, so
the hold is mostly the right trade. See doc/11_DRAFT-gemini-qwen-recovery.md.

## Options

**B1. Do not commit before content or a finish_reason.** Raise or drop
the hold for clients that tolerate silence (phalanx does; Claude Code
does not, #1642). Gain: a dead reasoning attempt still fails over
invisibly. Cost: idle-watchdog clients hang up; needs a per-client or
per-request switch (header `X-Reasoning-Hold: off`), plus a keep-alive
comment stream to hold the socket without a status line.

**B2. Keep the commit, send the real cause.** In the catch at :3135 put
`streamErr.message` in the payload (`message`, `code: upstream_failed |
empty_completion | aborted`), and, for the empty case, a final chunk with
`finish_reason: "error"`. Gain: tiny patch, three routes, no behaviour
change for clients that ignore the text; phalanx already maps `empty
completion` and `upstream` to gateway faults (`gatewayFault`), so it
skips the right route and stops blaming the model. Cost: the message can
carry provider text; truncate to one line, no keys.

## Recommendation

B2 first (smallest, fixes the data and the client's reaction). B1 only
as an opt-in header, after B2 shows how many held attempts really fail.
Apply only on "apply B1" or "apply B2". If applied: a unit test in
freellmapi for the payload, then `docker compose build freellmapi &&
docker compose up -d freellmapi` in `/home/roman/Sources/freellmapi`.
