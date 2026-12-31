# scripts/

Scripts run or installed by hand.

| File | What |
|---|---|
| [architect-monitor.sh](architect-monitor.sh) | `[SESSION] [MODEL]`: starts Claude Code as external architect of a session ([briefing](../doc/architect-briefing.md)) |
| [phalanx-overlay.user.js](phalanx-overlay.user.js) | Tampermonkey box on the web chats chat-bridge targets: frames the console's chat view (`web/chat-view.js`); an open console tab relays. See `doc/27_OVERLAY.md`. Test: `tests/test-phalanx-overlay.js` |
