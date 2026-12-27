# TUI performance: phalanx -> lib/terminal -> quickjs-*.c (2026-12-27)

Item 1 is fixed (2026-12-27: no growing `splice` in `updatePanel`, no `unshift` in the backfill; 11000 lines
2.56 s, reply at cap 0.40 s); the others are open. The table has the numbers before the fix. Real phalanx in a private tmux (160x45) against a mock model, engine built
with frame pointers. Single runs or a few, machine on powersave: instruction counts are the reliable figure.
"cap" = transcript at `HISTORY_MAX` (10000 rows). Harness: `doc/21_tui-perf/`.

## Ranked

| # | What the user does | Cause | Measured | Ablation |
|---|---|---|---|---|
| 1 | output while the transcript is at cap | the per-row trim (`lib/tui/tui.js:601`) on arrays made slow by `updatePanel`'s splices, see below | 11000 lines: 6.0 s, 46G instr; 10 kB reply: 1.38 s, 12.0G | trim in chunks of 1000: 2.5 s, 13G; 0.35 s, 2.5G |
| 2 | typing, any status update | `gradientRule(cols)` computed again on every status draw (`lib/tui/session-ui.js`; qjs-modules `terminal/style.js` `gradient()`) | about 80% of `drawStatus`; 0.7 ms isolated, 1-2 ms in the app | memo per width: `type_cap` CPU 0.40/0.47 s -> 0.21/0.23 s without perf; user instructions 867M -> 151M |
| 3 | wheel / PgUp at cap | `scrollBy` -> `#shownLines()` filters the whole history per event | about 3 ms per event; 60 events: 1186M instr | no filter: 151M (measurement only); may be inflated by the array state below |
| 4 | resize | `#rewrapHistory` renders every panel again from its full text; the verbose-only request panel holds the new messages whole (`lib/agent/chat-round.js:~272`) | about 100 ms per resize; regexp 37-39%, textcode `rewrapRows` about 38% | not ablated |
| 5 | output with the pane open | every pane row redrawn per scrolled line | 10 kB reply: 1 MB to the tty vs 45 kB | not ablated |

Also seen: two redraws per resize (8 for 4 resizes, cause not traced); four markdown regexps per line, about
180 ms of an 11000-line reply (`lib/tui/markdown.js:71-74`).

## Array state (item 1)

A `splice` that **grows** an array in the middle leaves it slow for every later `push` + `splice(0, 1)`:

| 10000 elements, 200 trims | per trim |
|---|---|
| fresh | 22 us |
| after a 1-for-1, shrinking or tail splice | 20-21 us |
| after a growing mid splice (1 -> 20) | 458 us |
| the same, then `a = a.slice()` | 22 us |

`unshift` does the same (436 us); `tui.js:924` uses it for the backfill on scroll-up.

`updatePanel` does such splices (`tui.js:767-770`). **Confirmed in the app**: the same snapshot, unpatched
against the four splices replaced by `slice` + `concat` (one run each, screens equal apart from the status
phrases):

| Phase | unpatched | no splices in `updatePanel` |
|---|---|---|
| 11000 lines | 7.07 s, 46.19G instr | 2.74 s, 14.76G |
| 10 kB reply at cap | 1.32 s, 12.02G | 0.42 s, 2.97G |
| 10 kB reply, pane open | 0.36 s, 2.09G | 0.31 s, 1.62G |
| scroll at cap | 0.62 s, 1.20G | 0.72 s, 1.04G |
| resize at cap | 0.38 s, 2.28G | 0.45 s, 2.42G |

This is the fix for item 1: chunked trimming alone measured 2.5 s / 13G and 0.35 s / 2.5G, in the same range,
so it adds little once arrays stay fast. Item 3 is hardly affected: the filter itself is its cost. The
backfill `unshift` was not measured in the app; `tests/test-tui-panels.js` covers both.

## Item 4 in detail

The mock's 781k-char bulk reply becomes the next request's "new messages", so that panel is far larger than
usual; the cost scales with the largest reply or tool result and the sum of all panels, and the text stays in
memory. `widgets.panel` (`terminal/widgets.js:65`) strips newlines with a regexp and splits the whole text to
show at most half a screen: 8 calls on 781k = 140 ms of 554 ms in the instrumented run.

## C modules

No module other than textcode `rewrapRows` matters, and only on resize (about 38%; the self time is in
`cells_wrapline` -> `dbuf_put`, about 17-19%). textcode `truncate` <= 2.4%, `layoutInput` <= 1.9%,
`stringWidth` <= 0.7%; misc `ttyWrite` <= 2.6%, `fstat` <= 1.2%. lws shows about 10% of `stream_md_pane`
(`cclosure_call`, `lwsjs_log_user_line`): **not yet investigated**. No new native backing is justified.
