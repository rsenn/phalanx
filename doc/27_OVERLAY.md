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

Below the transcript the chat view has an `agent` switch in place of the
"forward" group and the "Model control" button. On, it shows the form that
wires this chat to the shown session:

| Role | Box | Command |
|---|---|---|
| agent | Run this chat as an agent | `/agent` |
| executor | usable by `spawn_agent` | `/delegate add` |
| planner | this chat plans, the session works | `/planner` |
| supervisor | this chat monitors the session | `/agent .. monitor=on` |
| reviewer | this chat reviews the session | `/review` |

It is the role form of the session selector (`setupForm`), on the page's own
address, with "Apply".

- Three columns: the chat's role, handover / brief, the executor's jobs. The
  jobs are always shown, greyed until executor is ticked, so none looks
  missing.
- Without an `/agent` form under them, a line says why (no command for the
  address, still loading, load failed).
- The switch is on, the form filled, when the session already has an agent or a
  delegate on this chat. The session publishes each agent's `/agent` line for
  that, and the chat's id for one opened without `chat=URL`; the server adds
  the delegates' chats from `delegates.json`.
- Apply sends only what differs: an unticked role is closed (`/agent close`,
  `/delegate remove`), an unchanged agent is not opened again.
- Off closes the agent and removes the delegate at once; the web chat stays.
- Open: the System prompt / Planner / Monitor picker above overlaps with the
  form and may go.

## Link dialog (`TODO.md` W8)

Asked 2027-01-01. The first screen (the session selector) also gets a dialog
that links this web chat with a phalanx session. Built: a chat connects to the session
whose agent is on it. 

To offer:

- the ways to link the chat and a session;
- which side controls which;
- which side is asked to write a handover for the other;
- an agent in phalanx for this chat: planner, monitor or reviewer.

The dialog is in `web/chat-view.js`, under the session list, and only
builds command lines for the picked session, as `actionLine` does. So it can be
tested without a browser, and the script needs no new version.

| Choice | Does | Today |
|---|---|---|
| chat plans, session works | `/planner bridge:SITE chat=URL GOAL` | exists |
| chat monitors the session | `/agent bridge:SITE role=monitor monitor=on chat=URL` | exists |
| chat reviews the session | `/review bridge:SITE chat=URL` | exists, not tried from the box |
| session hands over to the chat | `/handoff to=ID`, `/brief to=ID` | exists |
| chat hands over to the session | a prompt that has the main model ask `spawn_agent model=ID` | exists |
| session controls the chat | `/agent bridge:SITE chat=URL`, an agent that stays; the main model asks it with `spawn_agent` `model=agent-1` | exists |

Links (decided 2027-01-01): none is remembered. A link is what runs now: when a
live session has an agent on the chat of this page, the view connects to that
session by itself.

The form (asked for again 2027-01-01, with the session selector):

- a tap on a session picks it, highlighted; the button under the list opens it
  and sends the command of the chosen link. So no agent starts by a stray tap;
- check-boxes, not radio-buttons (asked 2027-01-01): agent, usable by
  `spawn_agent`, the chat plans, monitors, reviews; none ticked only opens the
  session. The chat's address is the page's, editable;
- the roles share one agent, since a site holds one;
- the shown session, else the only one, is picked to begin with;
- handover and brief in both directions, each a box. Out: `/brief explore
  to=web-SITE`, `/handoff size=12000 to=web-SITE`. In: the session's model is
  asked to fetch it with `spawn_agent model=web-SITE`, so the text enters its
  context. With a planner they follow its run;
- the session can use the chat in two ways, each with its own form (asked
  2027-01-01): as an agent (`/agent`, the form below), or as a delegate
  (`/delegate add bridge:SITE chat=URL [KIND..]`, a tick per kind), which the
  main model reaches with `spawn_agent`. A delegate counts for every session on
  the machine; the form says so;
- `chat=URL|"TITLE"|new` binds a `bridge:` delegate to a web chat, kept in
  `delegates.json` (decided 2027-01-01). One chat per site, since a delegate is
  keyed by its model. `add` without `chat=` unbinds, as does `remove`. `new`:
  every task starts a chat. In a chat that already has replies, the sub-agent's
  rules are typed with its task, as the bridge types only what follows the
  last reply;
- a choice that opens an agent shows that agent's form (asked 2027-01-01),
  the one of `/agent` or `/review` over the composer, on the line to be sent.
  A planner is edited as `/agent`, its goal in a box of its own. The chat's
  address stays the box above the form.

| Step | Where |
|---|---|
| a session lists its agents' chats (`{agent, site, url}`) in its `<pid>.json` | the harness |
| the list of sessions carries them | `web/server.js` |
| the view picks the session whose chat is the page's address | `web/chat-view.js` |

- Only agents opened with `/agent` on `chat=URL` are listed; a `/planner` run
  and a chat by title or `chat=new` are not.
- It connects when the page's link changes, so a session picked by hand stays.
- Two sessions on one chat: none is picked.

Open: an agent started with `chat=new` or `chat="TITLE"` has no address in the
harness yet; it has to be asked from chat-bridge.

Who controls whom (decided 2027-01-01): the dialog offers both.

| Direction | How | Today |
|---|---|---|
| session controls the chat (main model uses it) | `/agent bridge:SITE chat=URL` opens it on this chat; the main model asks it with `spawn_agent` `model=agent-1` | exists |
| chat works with the main model | the chat gets a system prompt on how to interact with it | put into the input box as the other prompts are; the prompt and the way its replies reach the session are not written |

An agent that stays is preferred to `spawn_agent` (2027-01-01): that is one
task, then the sub-agent is gone. So `spawn_agent` also takes an open agent's
id as `model` (decided 2027-01-01): the task goes as it is into that agent's
chat and the reply is the result. The tool's description names the open
agents. An agent in a run of its own answers that it is busy.

Handover (decided 2027-01-01): a tickbox chooses whether it is sent by itself
or only put into the input box, unticked at first. Sending needs a new port
message in the script, which until then never submits anything.


Each entry also says what the session does (`idle`, `thinking`, `responding`, a
tool's name, `waiting for you`) and names its agents with their roles
(asked 2027-01-01). The session writes both into its `<pid>.json`.

### More modes (asked 2027-01-01, not designed)

More ways of linking are wanted than one choice of five. Proposed, open: each
direction gets its own ticks, and planner, monitor and reviewer are presets.

| Allowed | chat, on the session | main model, on the chat |
|---|---|---|
| read its history | new | new |
| act | run tool calls: read-only, or all | steer it with prompts |
| send a brief or handoff | to the session | to the chat |

- A chat that may run all tools lets a web model, and any text it reads,
  change this machine. Proposed: read-only at first, writes only through the
  session's approvals.
- Today: the session asks the chat (`spawn_agent`), the chat monitors, plans
  or reviews, and a prompt lets it ask for read calls.

## Actions

| Action | What it does |
|---|---|
| System prompt | puts the checked prompts into the chat's input box |
| Planner | sends `/planner bridge:SITE ... GOAL` on the chat at this URL |
| Monitor | sends `/agent bridge:SITE role=monitor monitor=on ...` |

| Prompt | The chat model ... |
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
