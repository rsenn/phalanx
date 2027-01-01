# The chat view on web chats

The console's middle pane, served on its own, with actions for the web chats
that chat-bridge targets: Gemini, Qwen, DeepSeek, Kimi, Mistral, ChatGPT,
OpenRouter, duck.ai, DeepAI. A userscript only puts it on the chat's page.

## Parts

| Part | What it does |
|---|---|
| `web/chat-view.js` | `console.html?view=chat`: the middle pane alone, and the actions |
| `scripts/phalanx-overlay.user.js` | a box on a chat page that frames it, and the relay |
| a console tab (`transistorisiert.ch/phalanx/`) | relay, no UI: holds the websocket with the console's login |

What is shown and done in the box is the console's code, so the script holds no
view code of its own.

## How it connects

A frame on a chat site gets no login cookie (`SameSite=Strict`). So the view
page inside it holds no credentials, and its frames take a detour:

```
view (frame) --MessagePort--> userscript --GM storage--> console tab --ws--> server
```

- The static files of the view are public (`isPublic` in `web/auth.js`): they
  are the code of this repository. All data and `/ws` still need the cookie.
- One websocket per chat tab. It is closed after 5 minutes without a frame
  from the tab; no answer for 10 s shows `no console tab`.
- **One console tab has to stay open and logged in, in the same browser.**
  With several, one of them relays (a Web Lock).
- Gemini, ChatGPT and Mistral forbid the frame (CSP `frame-src`). The script
  sees the violation and puts an `⧉ open in a window` button in the box; the
  window is connected the same way. A button, since a browser only lets a
  click open a window.
- `console.html?view=chat` without `embed` is a normal console page, logged in
  like the console.

The agent form of the chat view also has:

- `N messages behind` for the connected agent, and `/monitor ID recap` as a tick-box
- radios for tool calls or shell recon, file blocks or here-documents, and
  readable or terse; with an agent
  connected they compose `/agent set ...` (`doc/38_AGENT-SYNC.md`)

## The script (version 10.2.0)

One file, two roles, chosen by the address it runs on:

| Runs on | Role |
|---|---|
| a chat site (`@match`) | the box |
| `transistorisiert.ch/phalanx/*` | the relay, under the Web Lock `phalanx-relay` |

The `⧉` window is on the console's address too, so it can take the lock and
relay. That works like any console tab, and the lock passes on when it closes.

| Function | What it does |
|---|---|
| `makeRelay` | console tab: one websocket per `cid`, filtered by `PASS`, swept when idle |
| `makeBridge` | chat tab: port messages to storage and back, the `no console tab` timeout |
| `insertText` | into the focused or last visible input box; else the clipboard |
| `panel` | the box: shadow root, frame or window, move, resize, fold, address watch |
| `storage` | `GM_getValue`, `GM_setValue`, `GM_deleteValue`, `GM_addValueChangeListener` |

Grants are those four; `@noframes` keeps it out of frames.

### Port messages (view <-> script)

| Direction | Message | Meaning |
|---|---|---|
| script -> frame or window | `{phalanx:'port'}` + port | the channel, posted after each load |
| window -> opener | `{phalanx:'ready'}` | the `⧉` window asks for its port |
| view -> script | `{ws:'open'}` | open a websocket for this tab |
| view -> script | `{ws:'send', data}` | one frame to the server |
| view -> script | `{insert: text}` | put into the chat's input box |
| script -> view | `{ws:'opened'}`, `{ws:'data', data}`, `{ws:'closed'}` | the socket |
| script -> view | `{ws:'page', url}` | the chat's address, for the URL field |

### Storage keys

| Key | Written by | Holds |
|---|---|---|
| `up` | chat tab | `{cid, op:'open'\|'send', data}`, the last one stays stored |
| `down.<cid>` | relay | `{op:'opened'\|'data'\|'closed'}`; removed when the chat tab goes |
| `phalanx-overlay` | chat tab | `{x, y, w, h, min}` of the box |

So the last line typed in the view, and the session text of an open tab, pass
through Tampermonkey's storage on disk.

## Without the userscript

Asked 2027-01-01: the overlay without a Tampermonkey extension, hosted on the
console, started by a command in the web inspector or a bookmarklet.
`/phalanx/pop.html` (`web/pop.js`) offers both.

- It is a window of its own, not a box in the page. A framed console gets no
  login cookie, and relaying through the page instead would let the chat
  site's scripts send the harness commands.
- The window is a logged-in console page, so no console tab has to be open.
- The bookmarklet holds all its code: a chat page's CSP can refuse a script
  from elsewhere. It passes the page's address and puts prompts into the input
  box; the short command passes only the address of that moment.

## Session selector

The chat view (`?view=chat`, framed or not) starts on a full-screen session
selector and attaches nothing until a session is picked: the view is small and
the last session is often not the one wanted for this chat. It is the header's
session chooser, filling the view; the header button brings it back.

In a popped view (userscript: `&embed`; bookmarklet or console command: `&t=`)
the header button reads "Disconnect" instead of the session's name (asked
2027-01-01): such a view belongs to one chat page, so it is linked or not.
Tapping it drops the shown session and returns to the first screen; nothing in
the harness is stopped. The web console and a `?view=chat` opened by hand keep
the session chooser.

## Target info (asked 2027-01-01)

The chat view shows the page's tab, live: site, tab and chat title, the count
of prompts and replies, the address with buttons to copy it and to go to the
tab. `web/bridge-tabs.js` reads it over CDP from every running browser with a
debugging port, since chat-bridge starts one per profile, each on its own
port; `PHALANX_CDP_URLS` overrides. The server sends a change within 3 s. A
chat in a browser without a debugging port shows its site and address only.

## Agent switch (asked 2027-01-01)

Below the transcript the chat view has an `agent` switch. The setup mirrors
the TUI (asked 2027-01-01): the forms are those of the TUI's commands, and
there are no roles or options the TUI has not.

- On, a `command` row picks one of `/agent`, `/monitor`, `/brief`, `/handoff`,
  `/review`,
  and its form is below. The address and the id are filled in from the page's
  chat and its agent.
- The planner is `/agent role=planner`, the supervisor is its `monitor` box.
- What is chosen and edited is written into the message box, one command per
  line. Nothing is sent until the user sends it.
- `/monitor` is the TUI's too (asked 2027-01-01), for every word the command
  takes; `off` goes alone.
- `/monitor`, `/brief` and `/handoff` need an agent: without one, the `/agent .. name=web-SITE`
  line goes first. `/review` without an agent reviews with the chat itself.
- No `model` or `chat` row: both follow from the page and are text in "target
  info".
- A field that only takes `on` or `off` is one tick-box, in the web form, the
  terminal form and the question dialog (which flips it when chosen). Unticked
  writes `off`, and the default writes nothing.
- Two columns, one below 640 px, since the popup is narrow.
- The box is written on the user's changes only, never by session news.
  When nothing is left to do, only text the form put there is cleared. A
  typed message it replaces goes to the input history.
- Without a form, a line says why (no command for the address, still loading,
  load failed).
- The switch is on, the `/agent` form filled, when the session already has an
  agent or a delegate on this chat. The session publishes each agent's
  `/agent` line for that, and the chat's id for one opened without
  `chat=URL`; the server adds the delegates' chats from `delegates.json`.
  An unchanged agent is not opened again.
- Off writes the lines that close the agent and remove the delegate; the web
  chat stays.
- Above the form the view keeps the system prompt alone, without a picker.

### Resume (asked 2027-01-01)

A stalled exchange (a recon whose call the harness missed) must be one tap
away: the top bar has a `Resume` button whenever the page's chat has an agent.

- It sends `/agent replay ID N`, N the unprocessed replies. With none counted
  it is 1: the chat's last reply is acted on again.
- It reads `Resume (N)`, lit, when replies are unprocessed.

### Unprocessed replies (asked 2027-01-01)

A reply of the chat can stay unhandled (a restart, a lost request). The popup
counts them and runs them on a button.

- processed: the chat's complete replies up to the kept cursor
  (`planner/cursors.json`); unprocessed: those after it. Both come from
  chat-bridge's watch journal, asked by the web server (`web/backlog.js`),
  since the framed view cannot reach the bridge.
- Shown as "N processed, N unprocessed messages", asked every 15 s while the
  view is visible. Nothing is shown for a chat without a cursor. `Resume`
  runs them.
- A reply still being handled is not kept yet. So while the agent is acting
  (a run, review or replay), the line reads "N processed, N being handled" and
  `Resume` is disabled: pressing would run those replies twice.
- The harness's own "Resume?" question may still be open when `Resume` is
  pressed. A Yes given after the replies were acted on does nothing.

The composer stays at the bottom edge and the log takes the remaining height;
the actions above the input scroll past 45% of the window.

## Link dialog (`TODO.md` W8)

Removed (2027-01-01): its role and handover boxes were not in the TUI. A tap
on a session in the selector shows it; the agent switch below the transcript
sets it up. A link is not remembered: when a live session has an agent on the
chat of this page, the view connects to that session by itself.

## Actions

| Action | What it does |
|---|---|
| System prompt | puts the chosen prompt into the chat's input box |

| Prompt (radio, one of) | The chat model ... |
|---|---|
| emulated tool calls | answers with a ```` ```json ```` block of read calls |
| clipboard recon | answers with a ```` ```sh ```` command that copies its output to the clipboard |

- Text is only put into the input box, never submitted. Opened by itself the
  view has no chat page and copies it to the clipboard.
- A command goes to the session picked in the view's header.
- A site's start page (`/`, `/app`, `/chat`) is sent as `chat=new`, any other
  URL as `chat=URL`. The bridge's browser must be logged in to the same
  account to find that chat.
- chat-bridge has to run (`127.0.0.1:8089`).
- Attach and the picture buttons are hidden in the box.

## Rules

- No token is read or stored by the script.
- The relay passes on `list`, `attach`, `input`, `ask_reply`, `get_models` and
  `ping`, nothing else.
- A chat page is somebody else's code. The box is in a closed shadow root, its
  buttons act on real clicks only (`isTrusted`), and the port is posted to the
  console's origin only.
- The box starts folded, so it does not cover the site's own controls. It can
  be moved and resized; place and size are remembered.

Left open: a hostile site script could move or hide the box to catch a click,
or, with the `⧉` window, try to hand in a port of its own first. That port
would get what the user types there and show made-up output; it gives no access
to a session. Install the script only if the chat sites are trusted that far.

## Trouble

| Seen | Cause |
|---|---|
| `phalanx · no console tab` | no logged-in console tab in this browser |
| `this site forbids the frame` | use the `⧉` button |
| `429 ... limit reached` | the chat site's own quota |
| `input box holds text the bridge did not type` | empty that box in the bridge's browser |

## Install

1. Tampermonkey: Utilities, "Import from file" (or paste into a new script).
   Chrome also needs "Allow User Scripts" on the extension's details page.
2. Open the console, log in, leave the tab open.
3. Open a chat site; the folded box is at the top right. Click `□`.

Tampermonkey updates the script from `main` on GitHub (`@updateURL`). A change
of the script reaches it only with a higher `@version`.

## History

| Version | Commit | Change |
|---|---|---|
| 6 | `8fb45c6` | first: an own panel in the script (session, planner line, output, approvals) |
| 7 | `e0290a4` | `@updateURL` |
| 8 | `c2ab48e` | the update address is `raw.githubusercontent.com` |
| 9 | `3a452a4` | the own panel is gone: it frames the console's chat view and relays it |
| 10 | | a refused frame gives way to a window button |
| 10.1.0 | | numbers are `major.minor.patch` from here on; no change in behaviour |
| 10.2.0 | | passes `bridge_focus`, so the framed view can go to its chat tab |

Why 9: the panel was too big on the page and rebuilt the console's view in the
script. The view now lives in the console, so it is changed in one place.

Ruled out on the way:

- framing the normal console: the `SameSite=Strict` cookie is not sent;
- a token in the script: a chat page is somebody else's code;
- framing on every site: CSP (above).

## State (2026-12-31)

| What | State |
|---|---|
| `console.html?view=chat`, demo session, headless Chrome | works |
| `&embed` with the port, a stand-in for the script | works |
| command lines, prompts, relay, port socket | `tests/test-phalanx-overlay.js` passes |
| installed, `phalanxd` restarted, pushed to `origin` and `local` | done |
| the script in Tampermonkey, on any chat site | **not tried** |
| the `⧉` window | **not tried** |

The CSP findings come from the sites' response headers: Gemini, ChatGPT and
Mistral limit `frame-src`; Kimi, DeepSeek and Qwen sent no CSP header. The
other sites were not checked. A logged-in page may answer differently.

## Pending (`TODO.md` W7)

1. Live test with the frame: kimi, deepseek or qwen. Box opens, sessions
   list, transcript, a line reaches the session, approvals answer.
2. Live test with `⧉`: gemini or chatgpt. The window needs `opener` to get its
   port; a site's `Cross-Origin-Opener-Policy` could cut that.
3. The actions on a real chat: each prompt lands in the input box; planner and
   monitor start on the chat's URL.
4. Kimi showed `no relay` with the old script while the console was open in
   another browser. Confirm it connects with both in one browser.

Not planned, known limits: a console tab has to be open in the same browser;
no attachments or pictures in the box.

## Test

`qjsm tests/test-phalanx-overlay.js` covers the command lines, the prompts, the
relay and the port socket, with a fake websocket and fake storage. The box is
checked by hand on a chat site.
