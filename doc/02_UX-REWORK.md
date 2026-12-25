# UX rework: quota first, one way to ask (collecting, 2026-12-13)

Status: collecting ideas and facts only; nothing is decided or built. Iterate here until there is a plan, then move
the plan to `doc/18_PLAN.md`.

## 1. Spinner runs while waiting for the user (finding)

Seen: `- Using the rubber chicken on the problem... running ask_user 1m 15s` under an open `(answer)>` prompt.

- Cause: `repl.js` (`runToolLoop`) starts the spinner with `startSpinner('running ask_user')` around every
  `executeTool`, and `askUser` (`repl.js`, `const askUser = question => repl.ask(question)`) does not switch the
  phase to `'you'`. The phase stays `'tool'`, so the line says `running ask_user` and the elapsed counter (it counts
  up from the tool start, it is not a countdown) and the quips keep going.
- The approval dialogs (`approve`, `approveSelf`, `confirmAst`) do set `setPhase('you')` ("waiting for you"), so
  they only show the wrong thing partly: the spinner glyph, the quip and the timer still run there too.
- Fix idea: a waiting-for-user state that (a) sets phase `'you'` in `askUser`, (b) stops the glyph and the quip
  rotation, (c) shows `waiting for you 1m 15s` (time kept, it is useful) or hides the timer.
  Same for the `ask` path of the control socket / web (`waiting` event).
- Not fixed yet.

## 2. Command overlap (inventory, to be completed)

Questions the user has, and where the answer is today (each is a separate command with its own scope):

| Scope | Commands today |
|---|---|
| this session | `/usage`, `/last`, `/requests`, `/status`, `/budget`, `/events` |
| model | `/model list`, `/model health`, `/gateway models`, `/gateway quota M`, `/gateway limits M`, `/gateway limited` |
| provider | `/provider`, `/gateway providers`, `/route`, `/fallback` |
| key | `/gateway keys`, `/model key:ID` |
| gateway as a whole | `/gateway usage`, `/gateway status`, `/gateway forecast`, `/proxy`, `/events` |

Observations:
- The same fact (tokens left, when a limit ends) appears in `/gateway quota`, `/gateway limits`,
  `/gateway limited`, `/model health`, `/model list` and `/gateway forecast`, each from another angle.
- The axis (model / provider / key) is mixed into the verb. Idea: one noun, the axis as a parameter.
- Some need a dashboard session (`/gateway login`), some do not; the user cannot tell which before calling.

## 3. Wishes (from the user, 2026-12-13)

- Quota and rate limits are first-class, visible at all times (not behind a command).
- Token usage likewise.
- Always visible: what is left on the current provider (and model, and key).
- A projection: how much the ongoing work will use (depends on the context size: every request re-sends it).
- Design from use-cases, from the user's side; most intuitive wins.

## 4. Use-case candidates (to confirm with the user)

1. "Can I keep going?": left on the active route now, and when it resets.
2. "What will this cost?": projected use of the running turn / the task, from context size and rounds so far.
3. "Why did it switch / fail?": the chain, what was skipped and why.
4. "What is available?": models usable now, ranked, and when the limited ones return.
5. "Where did my quota go?": by model / provider / key, today / month; which session or client spent it.
6. "What should I do?": a hint when a limit is near (switch model, wait N min, add a key).

## 5. Answers so far (user, 2026-12-13)

Terms: "provider" = an upstream provider of the gateway (Google AI Studio, ...), not the harness `--provider` flag
(freellm is assumed there).

- Q1 where: status bar = a multi-color bar for the current key (or provider): percent used on the tightest limit,
  and a marker for the next-tightest (Q2: a ruler showing the tightest and the 2nd tightest). The `11% of 2.2G`
  segment (month budget over all models and clients) is not useful there; overall quota lives in `/about` and the
  gateway web interface.
- Status side pane: breakdown per limit and per key of the current provider; also the next likely model and its
  tightest limit.
- Everywhere a model, key or provider is shown (lists, exploration reports): short `(45% quota)` in parentheses,
  green-yellow-orange-red gradient, 50% still green, 100% red.
- The UI wants the fine-grained, broken-down quota; aggregate stats stay in the gateway web UI.
- "Token" differs per model (reasoning passes); base the bar on the real limit units (tokens/requests per
  minute/day/month).
- The harness meters its own traffic and tokens too (separate from the gateway's counters).
- Q6 reality check: only agnes-2.5-flash works now; many models show "usable" but are exhausted, so every view must
  flag exhausted model/key/provider and the tightest limit. Several Google AI Studio keys work in the web chat but
  not through the harness (to investigate: key rejected, header, region/proxy, or the gateway's own limits).

- Q3 projection, built on a ledger: log token use in `session.json` and `session.log`, per turn and per step
  (reasoning, tool call, reply), split input/output, with what a token means for that model. Gives a per-turn
  breakdown and a basis for projections, and for cost where prices are known (alibabacloud-like providers with
  input/output prices per token).
- Waste detection (new topic): spot loops that never do the work (nothing written although the prompt asks for it)
  and runaway loops; flag them live and in the session report.

- Q4 at a glance: (1) can I keep going (left on the active route), (2) when does it come back; plus a look-ahead:
  which keys/models regain quota in the next days. All of it in both the Web UI and the TUI, spread over the
  "Context" and "Status" panes and the /commands (same data, same names in all three).

- Q5 shared gateway: only the user uses it, but from many harness instances at once (one per project). So all
  instances must be tracked together: every token accounted for, and a single true picture of what is available when
  (instance A's spending shows in instance B's bar). The ledger therefore needs one shared store across instances
  (today `usage.jsonl` is per cache dir; to check), or the gateway as the single source.
- Web UI: a quota calendar, like a weather forecast, for the week or the month: quota becoming available per
  key/model/provider in the future, past usage when scrolled back.

- Availability rule (user, 2026-12-13): never explore, offer or switch to a route already known to be exhausted;
  automatic exploration should give a deterministic picture of what is available; the harness should not try work
  that is vain. Suspicion: models that would work are missed today (false negatives), besides false "usable".

## 6. Findings from the data (2026-12-13, first look)

- The cache dir `~/.cache/phalanx/` is shared by every instance (`usage.jsonl` 5.4M, `quota.jsonl`, `cooldowns.json`,
  `exploration.json`, `events.jsonl`), so a cross-instance ledger has a base. Gap: `usage.jsonl` holds the main
  client's requests only; explore, standby and sub-agent clients have no `onMeta` (HEALTH-EXPERIMENTS), so their
  tokens are not counted. "Every token accounted for" needs those too.
- False "usable": `exploration.json` stores `live: {reachable: true, blocked: false}` for gemini-3.7-flash and
  3.8-flash while their last deep probe failed ("22 keys are paused by provider free limits, first back in ~1
  minute"; "upstream timeout"). The `live` flag comes from the gateway's availability, which misses these limits
  (also in HEALTH-EXPERIMENTS: 144 probes "usable" while `rate_limited`). The gateway says 262 of 799 models ready.
- Probe results are never re-asked once passed (by design) and are 15 h old on median; 60 s timeouts show as
  failures although they say nothing about quota.
- Google AI Studio: 6 keys on the gateway, status healthy. The harness failure is not visible there; needs a per-key
  test (not done: it would spend quota; ask first).
- Gateway endpoints that carry quota: `/v1/quota-forecast` (pools with used/remaining/limit/reset_at/rate and
  estimated exhaustion, only some platforms), `/v1/providers` (status per platform and key count, no per-limit data),
  `/v1/models` (`execution_status` ready|needsKey|exhausted); per-limit rpm/rpd/tpm needs the dashboard session
  (`/api/fallback/rate-limit-usage`, `token-usage`).

## 7. Course of action (user, 2026-12-13)

1. Highest priority: display changes that clear things up for the user (quota bar, `(N% quota)` marks, honest
   "usable", waiting-for-you state). What is really usable is shown in every view of both UIs, TUI and web.
2. Next: behaviour changes, so the harness reaches the healthy models and sticks to them; also start discovering a
   standby model automatically. Never offer, explore or switch to a route known to be exhausted.
3. Timeouts: the gateway goes through the anon/tor proxy (an onion route), so 60 s is too short; probes need longer
   timeouts, and a timeout is "unknown", not "failed" (it says nothing about quota).
4. Meanwhile (confirmed): "the harness should not try work that is vain" (stop on known-exhausted routes).

## 6. Open questions

All five answered. Next iteration: check the data (what the gateway reports per key and limit, what
`usage.jsonl` holds, why the AI Studio keys fail in the harness), then draft the design.

## 8. Gemini did not run from the harness: cause and fix (2026-12-13)

- Cause: the gateway runs in Docker (`freellmapi-freellmapi-1`), and the 6 Google keys had their own proxy
  `socks5://127.0.0.1:9050`; inside the container that is the container's own loopback (ECONNREFUSED in 10 ms), while
  anon listens on the host. Every Google request failed since 2026-12-11 ~10:05 (`lastHealthyAt` of the keys).
- Fix applied: the keys 1, 2, 61, 62, 85, 86 now use `socks5h://192.168.178.52:9050` (the same as the gateway's global
  proxy, reachable from the container over the LAN; `socks5h` so the name is resolved through the proxy). Cooldowns
  cleared. gemini-3.5-flash answers through the gateway (10 s).
- Gateway tuning still open (`~/Sources/freellmapi/.env`, needs a container recreate): `FALLBACK_TIME_BUDGET_MS=45000`
  cancels a request after 45 s although the onion route needs longer; Google's chat timeout is the built-in 60 s
  (`PROVIDER_TIMEOUT_GOOGLE`). Proposed: both 180000.
- The harness fallback `ANON_PROXY` (`lib/gateway/ip-fix.js`) is `socks5h://127.0.0.1:9050`; it is used only when the
  gateway's proxy setting is unknown, and is wrong for a gateway in Docker.

## 9. Automatic exit switch with key switch (user wish 2026-12-13; design, not built)

Wish: when the harness switches to another key, or a keyless provider is limited per IP address, the anon/Tor exit
node is switched first, automatically, and the step is in the log of both UIs (TUI and web).

What exists: `autoProxy` routes the keys of keyless / multi-key providers through the proxy; `autoExit` (`repl.js`)
asks for a new exit (NEWNYM) when EVERY keyless provider is exhausted, at most every 10 min, logged with
`emit('proxy', ...)` (TUI verbose view, `events.jsonl`).

Gaps:
1. Trigger: `autoExit` needs "every keyless provider exhausted"; the wish is one keyless provider limited per IP
   (`ipLimitedPlatforms`), and a key switch of a provider whose limit is per IP.
2. Control host: `torHost(proxyUrl)` took the host of the SOCKS URL (now the LAN IP 192.168.178.52), but anon's
   control port 9051 listens on 127.0.0.1 only. Fixed in config: `TORHOST=127.0.0.1` in `~/.config/phalanx/env`.
3. Web: `emit()` events reach the TUI only (`setSink` in `repl.js`); the web console gets none of them. Needs a
   `control.event({type: 'bg', ...})` forward and a block in `web/app.js` (monitor).
4. 425 of 510 old proxy events are "automatic exit change failed: no response after 10s" (the gateway API did not
   answer), so a failed step must also say why in one line.

Open question for the user: for a key switch inside one provider (e.g. Google keys), is the limit per IP at all?
(Google free-tier limits are per project/key, so an exit change would not help there; it helps keyless providers.)

## 10. Try IP-limited providers without the proxy (idea 2026-12-13; design, not built)

Idea: a keyless provider limited per IP on the Tor exit may still be open on our own public IP, so try it direct,
if that address is not exhausted there.

Facts: the gateway's global proxy is on (`/api/settings/proxy`: `enabled`, `bypassPlatforms: []`), so a key with an
empty own proxy still goes through the global Tor proxy. "Direct" therefore means putting the platform into
`bypassPlatforms` (PUT `/api/settings/proxy`), which holds for ALL keys of that platform, not one key. The harness
cannot see per-IP state; it only learns it by trying (cooldowns and errors of that platform).

Sketch (per limited keyless platform P, order of tries: Tor exit A -> direct -> Tor exit B -> ...):
1. P limited on the current exit: if P was not limited direct within its learned back time (remember `directUntil[P]`
   from the cooldown seen when direct failed), put P in `bypassPlatforms`, clear its cooldowns, probe its models.
2. Direct answers: keep it, log `P: direct (own address) answers again`; when direct gets limited, remember the
   time, take P out of `bypassPlatforms` and continue with a new Tor exit.
3. Direct fails too: remember, back to Tor and the exit rotation (section 9).
4. Every step is a `proxy` event (both UIs), with the address in use (own public IP from `externalIp({proxy: null})`).

Risks to settle first: the own address is tied to the user (privacy: why Tor is used), `bypassPlatforms` is global for
the platform, and an alternation could flap; needs a minimum time per mode.

## 11. Audit: what exists but was not shown (2026-12-13)

Done:
- Every `emit()` event was verbose-only in the TUI and absent in the web. Now `showAlways` (`lib/events.js`) decides:
  shown without verbose are the kinds proxy, failover, takeover, quota, key, loop, shell, a `gateway` event that says a
  model is usable again, and non-info standby events; the rest (exploration chatter, ratings, lag, "N models limited")
  stays verbose-only. The web gets all but exploration/lag/rating, the non-"always" ones as `vonly` (its own Verbose).
- Keys that cannot connect (dead proxy) kept the status "healthy" in the gateway, so no event fired: the 6 Google keys
  were down for two days unannounced. `reportUnreachable` (`lib/gateway/key-events.js`) says it once per platform
  (error line, since when) and when they connect again.

Candidates, not built (all exist as data already):
- Per-key monthly usage and caps (`/api/keys`: `monthlyUsage`, `monthlyRequestCap`): not in any pane; fits the Status
  pane breakdown per key.
- `lastHealthyAt` / `lastCheckedAt` per key: show "last healthy 2 d ago" in `/gateway keys`.
- Request-level data of `usage.jsonl` (`ttfbMs`, `fallbacks`, `proxied`): only `/last`; a "slow route" hint when the
  time to first token exceeds the probe timeout share.
- The gateway log line "benched it on N model(s) for 90s" (`[FallbackLoop]`): not visible; the harness sees the skip only.
- `execution_id` of an answer: for matching a request to the gateway log; only in `/last`.

### Decisions (user, 2026-12-13)

- Speed before privacy: a keyless provider that is limited per IP is tried direct (own address) FIRST, before the first
  new Tor exit; then Tor exits as in section 9.
- Dead keys are announced with the reason, and a preventable block is mitigated, not only reported: a key whose own
  proxy is a loopback address the gateway container cannot reach (ECONNREFUSED 127.0.0.1) is set to the gateway's
  own proxy URL; logged as a `key` event.

## 12. Tight request limits: few requests, surgical strikes (user wish 2026-12-13; design, not built)

Problem: a limit like 20 requests per day per key (Google free tier) is eaten by a tool loop that reads one file per
round. The web chat way is the model: attach what is needed, let the model do enough in one go, then precise
multi-strike tool calls (several calls in one response).

Measures, cheapest first:
1. Request budget guard: the tightest request window of the route (`rpd`/`rpm`, from `modelQuota`) gives requests left;
   before each round of a turn compare it to the rounds used. Under a reserve (default 3 or 20%) the turn stops and
   says so ("4 requests left today on gemini-3.5-flash: switch model, wait, or go on?"); never silently. Also lowers
   `maxRounds` for the turn to what is left. Named constants, `/budget requests N|off`.
2. Attach first: `/attach FILE..` (or the files named in the prompt) puts the whole files into the FIRST request, so the
   read rounds disappear; the brief (`/brief`) and `ranges` of read_file already exist.
3. Multi-strike: the system prompt asks for all independent calls in one response (reads, greps, edits), and the loop
   executes every call of a response; to verify how many are run today (`tests/test-tool-batching.js`), and edit_file
   should take several edits per call.
4. Route choice by budget: a route with few requests left is not picked for an iterating task; the pace
   (`lib/gateway/pace.js`) already says which limit ends first.
5. Waste detection (section 5) counts the rounds that write nothing, per route budget.

Questions for the user: the reserve (3 requests or a share), stop vs ask-to-continue at the reserve, whether `/attach`
should also be automatic for files named in the prompt, and whether a task may switch route mid-turn when the budget
of the current one runs out.

### Sibling fallback (user, 2026-12-13)

A pinned model at its limit on every key (a wait of more than 2 minutes) continues on a sibling before it waits: same
family (`familyOf`: the name without version numbers and release words), served by the same provider, newest final
version first, a preview after the final ones, never a route with 3 or fewer day requests left. Logged as a failover
event in both UIs. `--no-sibling-fallback` turns it off; then the wait of section 12 applies.

## 13. Unifying /gateway, /model and /usage by use-case (user, 2026-12-15; design, in progress)

The three commands overlap. Redesign them around the questions the user actually asks, not around the data
endpoint each one reads. One shared data shape drives all of them, so the names and numbers agree in the TUI
commands, the Status/quota panes and the web console.

The three use-cases (the decisions, user 2026-12-15):

1. **`/gateway` = "can I keep going?"** The current route's remaining quota and the forecast: requests left on the
   active route's tightest window, and how the current pace ends it (section 12). Answers the "at a glance"
   question: is there enough to finish the work.
2. **`/model` = "when does it come back?"** For each (or the selected) model, the reset time of its tightest limit
   (`av.byModel` `until`, per window) and the `quota-forecast` `until`. "How long until a free request again",
   per model.
3. **`/usage` = "which key regains quota in the next days?"** The per-key breakdown: each key's monthly request /
   token usage against its cap, and its reset (the next day / month boundary). Default granularity `day`
   (`/usage day`), a `week` view (7-day matrix) and a `month` view (scrolled-back history of the web
   calendar, section 15). Drills into the same per-key data the Status pane block shows folded.

Shared data shape (decision 2) — one object the TUI and web both read:
```
{ remaining, limit, resetAt, provider, model? }
```
- `remaining` / `limit`: the tightest window's numbers (`modelQuota` / `tightestLimit`), requests or tokens.
- `resetAt`: when `remaining` refills (`until` of that window; the key's monthly reset for `/usage`).
- `provider`, `model`: which key/route the numbers belong to.

Nesting and reach (decision 3): the Status pane shows the per-key usage FOLDED (the `🔑` block, section 9.5);
`/usage` drills into the same rows unfolded. The web console paints the identical rows, not its own.

Distinct error messages (decision 6): a missing data source says WHY it is missing, per command:
- `/gateway` (no forecast): `no quota-forecast: the gateway is not answering /v1/quota-forecast`
- `/model` (unknown model): `unknown model: NAME is not a route of the gateway`
- `/usage` (no key data): `no key data: the dashboard session has no per-key usage`

Forms (decision 5): both short and long sub-words are accepted (`/usage day` == `/usage day-history` where a
longer alias is offered). No CLI flag change.

Out of scope for this item (separate, section 15): the web quota-calendar grid and the history scroll-back.
This item is the command redesign and the shared shape that feeds it; the calendar consumes the same `/usage`
rows.

Tests: `tests/test-command-unify.js` — the three views over a fixture of `{remaining,limit,resetAt,provider,model}`,
asserting the folded/unfolded rows and the three distinct error lines.
