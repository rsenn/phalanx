# Gateway proposals (freellmapi)

Changes the harness cannot make itself, found while measuring model health on
2026-11-25 (see 16_HEALTH-EXPERIMENTS.md). Each has its evidence and a
success check. Nobody has taken them yet; the harness works around each one.

**Policy (decided 2026-12-04, A2):** the harness mitigates what it can on its own side; no patches are
made for freellmapi. A proposal stays written down as evidence for the gateway's author, and each one
below says what the harness does about it. The harness mitigation is the task; the gateway change is not.

## 3.6 Key spread

kilo's three keys carry 87 / 12 / 1 % of the requests. A balanced pick per request
(least recently used, or weighted by quota left) would spread the rate limits.
Success: the spread over the keys in `/gateway usage` is near even. Caveat: two of the three Kilo
tokens belong to one user (the tokens are JWTs with a `kiloUserId`) and Kilo reports no usage per key,
so the keys may share one limit; then spreading over them gains nothing. Check with the analytics
endpoints (`usageAnalytics.getBreakdown`, dimension user) and a valid token first.

## 3.7 `blocked` false negatives

The gateway lists a model as usable while its provider is `rate_limited`: the
diagnosis of 144 probes says so. The availability should reflect the provider
status. Success: probes failing with rate-limited on a model the gateway listed
usable drop.

Harness mitigation (D5, 2026-12-04): see `17_ARCHITECTURE.md`, availability, "Provider blocks". A model
the gateway lists usable whose every provider is `rate_limited` in `/providers` is blocked in the harness
until the provider's `resume_at`.

## 3.8 Daily resets are not cooldowns

Fixed clock times (01:00, 06:55 to 07:04, 13:35) are labelled `cooldown`. Expose the
reset kind and the exact end. Success: the "back" column has no `?` for exhausted
models.

## 3.9 Route check for tool support

"1 model lacks tool-calling" appears among the candidates of a request with tools:
filter before counting routes. Success: fewer `All models exhausted` with a tool-less
route in the count.

## 3.10 What `budget.totalUsed` counts (question)

`/gateway quota` shows "584M/2.3G budgeted tokens used" while the per-model month
column adds up to about 876M. Which tokens does `totalUsed` count (only budgeted
models? only free ones?). The harness does not reword its text until this is known.

## 4.1 Invalid upstream key (found by the rerun)

A request for `nemotron-3.5-lightning` failed with "All 3 attempted provider key(s) failed
authentication. The configured upstream API key(s) look invalid", while its other routes were
rate-limited or lack tool calling. One provider key of the gateway needs replacing or disabling;
`/gateway keys` shows the status. The gateway could also disable a key that fails authentication
so it stops being counted as an attempted route.

## 4.2 Routes that drop audio (found 2026-12-18)

`nemotron-3-nano-omni-30b-a3b-reasoning` is served by `nvidia/...:free`, which hears an `input_audio` part, and
by `nvidia/...`, which drops it silently ("No audio content provided."). Both answer 200. The reply `model` is the
only hint. Wish: a per-route capability (`input_audio`, `image_url`) in `/v1/models` or the dashboard, and routing a
request that carries such a part only to routes that declare it; else a 4xx for a route that cannot take the part.
Details and the probe: `doc/09_MODALITIES.md`.

## 4.3 Platform choice for qwen3-7-max is gateway-side (2026-12-18)

The route table offers only `blaze/free/qwen3.7-max` (503) for this name; inferbase's id is
`qwen3-7-max` on another catalog entry. A key-scope widening did not change the pick. phalanx
`inKeyScope` filters model ids only and cannot steer the platform. Wish: when a route answers 5xx,
try the next route of the same logical model, and merge the catalog entries that share a display name.

## 4.4 Empty completions carry no reason (2026-12-27)

With a small `max_tokens` (64, 400) a reasoning model answers "empty completion": agnes-2.5-flash, 11
logged. Wish: report `finish_reason` and token counts, and keep the reasoning.

## 4.5 Multipart requests fail through a SOCKS proxy (2026-12-30)

A FLUX.2 edit (`/image --model freellm/@cf/black-forest-labs/flux-2-klein-4b -e src.png ...`) answers
`The "chunk" argument must be of type string or an instance of Buffer or Uint8Array. Received an instance of
FormData`. `socksFetch` hands `init.body` to `req.write` (`server/src/lib/proxy.ts:862`), so every `FormData`
body fails on a proxied route: FLUX.2 images and edits, and by the same path other multipart uploads.

Proposal: serialize first, e.g. `const r = new Response(init.body)`, then write `Buffer.from(await r.arrayBuffer())`
with its `content-type`. In the harness: nothing; use a model with a JSON body, or no proxy for that provider.
Workaround in use since 2026-12-30: `cloudflare` is in the gateway's proxy bypass list; a FLUX.2 klein picture
is made that way.
