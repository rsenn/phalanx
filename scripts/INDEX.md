# scripts/

Scripts run or installed by hand.

| File | What |
|---|---|
| [architect-monitor.sh](architect-monitor.sh) | `[SESSION] [MODEL]`: starts Claude Code as external architect of a session ([briefing](../doc/architect-briefing.md)) |
| [phalanx-overlay.user.js](phalanx-overlay.user.js) | Tampermonkey panel on the web chats chat-bridge targets: open a planner on this chat, talk to a session's model, control the harness; an open console tab relays. See `doc/27_OVERLAY.md`. Test: `tests/test-phalanx-overlay.js` |
