# Handover: UX rework (quota first, one way to ask)

You continue a rework that was started in a Claude Code session on 2026-12-13. The goal and every decision of the user
are in `doc/02_UX-REWORK.md` (read all of it, sections 1-11). `TODO.md` has the entry at the top of "Uncommitted and open
right now". Rules of the project: `CLAUDE.md` in this directory (and the qjs-lws one it imports): ChangeLog entry for
every change, tests for new behaviour, comment style, reinstall and `sv restart phalanxd` after a changeset, record a
design decision in `doc/02_UX-REWORK.md` BEFORE implementing it.

## First: do not change anything yet

1. Read `doc/02_UX-REWORK.md`, `TODO.md` (top), `doc/17_ARCHITECTURE.md` (source map and gotchas) and `ChangeLog` (the top
   2026-12-13 entries).
2. Check what the last session built, in a running session (`/restart` first, the code is installed): the status bar
   quota segment, `(N% rpd)` in `/model health` and `/gateway models`, the quota pane, the new Status pane blocks, the
   events in both UIs (`showAlways`), the exit-change and direct-trial logic (`autoExit`, `directCheck` in `repl.js`).
   None of it was seen live yet: say what works and what does not.
3. Then ask the user your questions with `ask_user`, all in one batch, before you write any code. Good questions are
   about: the order of the open items, what the Status pane per key should look like, how a projection of the
   running work should be computed, what the token ledger records, how waste (loops that write nothing, runaway
   loops) is detected, and what the quota calendar of the web UI shows. Offer a recommendation with each question.

## Open items (from `TODO.md` and section 8-11 of the rework doc)

- Per-key breakdown (per limit, per key of the current provider) and the next likely model with its tightest limit in
  the Status pane, TUI and web.
- Projection of what the running work will use (context size times rounds so far).
- Token ledger: every token accounted, per turn and per step (reasoning, tool call, reply), input/output, across all
  harness instances (`~/.cache/phalanx/usage.jsonl` is shared, but only the main client writes it: explore, standby and
  sub-agent requests are missing), with the price where the provider has one.
- Waste detection: loops that never write although the prompt asks for it, runaway loops; flag live and in the report.
- Quota calendar (web): quota becoming available per key/model/provider over the week or month, past use when
  scrolled back.
- Redesign of the overlapping `/gateway`, `/model`, `/usage` commands by use-case ("can I keep going", "when does it
  come back", "which key regains quota in the next days"), same data and names in the TUI, the web and the commands.
- A ratings block in the Status pane; the mark `(N% quota)` is still missing in some exploration reports.
- A manual `/proxy exit` should set `lastExit` like the automatic one.

## Facts you need

- The gateway is a Docker container (`freellmapi-freellmapi-1`, `~/Sources/freellmapi/.env`): inside it 127.0.0.1 is
  the container. The proxy for it is `socks5h://192.168.178.52:9050`; Tor's control port is on the host's 127.0.0.1
  (`TORHOST=127.0.0.1` in `~/.config/phalanx/env`).
- `FREELLMAPI_URL` and `FREELLMAPI_KEY` are set; the dashboard token is `FREELLMAPI_DASHBOARD_TOKEN`.
- Quota data: `/v1/quota-forecast`, `/v1/models` (`execution_status`), and with the dashboard token
  `/api/fallback/rate-limit-usage`, `/api/fallback/token-usage`, `/api/keys`.
- Timeouts of the harness probes: 150 s (`PHALANX_PROBE_TIMEOUT`); a timeout means "unknown", not "failed".
- Tests are run by the user by hand, not by a loop over all tests: run only the ones you touch (`qjsm tests/test-NAME.js`).
- Do not commit; the user does.
