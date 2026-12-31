# The chat page overlay (userscript)

`scripts/phalanx-overlay.user.js` puts a phalanx panel on the web chats that
chat-bridge targets: Gemini, Qwen, DeepSeek, Kimi, Mistral, ChatGPT,
OpenRouter, duck.ai, DeepAI. From it you open a planner on the chat you are
looking at, talk to a session's main model and control the harness.

## How it connects

A chat page cannot open the console's websocket: the login cookie belongs to
the console's host and the sites restrict outside connections. So the script
runs in two places:

| Where | What it does |
|---|---|
| a console tab (`transistorisiert.ch/phalanx/`) | relay, no UI: holds a websocket with the console's login |
| a chat tab | the panel; reaches the relay through Tampermonkey's storage |

**One console tab has to stay open and logged in.** With several, one of them
relays (a Web Lock), so a line is sent once.

## Rules

- No token is read or stored, and the server is the same as for the console.
- The relay passes on `list`, `attach`, `input` and `ask_reply`, nothing else.
- A chat page is somebody else's code. The panel is in a closed shadow root,
  acts only on real clicks and keys (`isTrusted`), and writes text with
  `textContent` only.
- A secret question (a password) is not answered from a chat page: the page
  sees what is typed on it.
- The panel starts folded, so it does not cover the site's own controls.
- `dry run` starts checked: the agent line is shown, not sent.
- chat-bridge may drive the browser you sit at; its tab then shows the panel
  and loads anew when a planner starts its chat.

Left open: a hostile site script could move or hide the panel's host element to
catch a click meant for something else. Install it only if the chat sites are
trusted that far.

## Install

1. Tampermonkey: Utilities, "Import from file" (or paste into a new script).
   Chrome also needs "Allow User Scripts" on the extension's details page.
2. Open the console, log in, leave the tab open.
3. Open a chat site; the folded panel is at the top right. Click `□`.

Tampermonkey updates the script from `main` on GitHub (`@updateURL`). A change
of the script reaches it only with a higher `@version`.

## Use

Pick a session and press Attach. An attach outlives a reconnect, a `/restart`
of the session and a reload of the page (the panel attaches again by name).
The view starts empty then; open approvals and questions come back.

| Part | What it does |
|---|---|
| planner | this page's chat URL, options, goal -> `/agent` or `/planner bridge:SITE` |
| Say, Close | `/agent say ID GOAL`, `/agent close ID` |
| view | the main model's answers, tool calls, approvals and command output |
| asks | one box per open approval or question, with the session's own choices |
| message | a prompt or any `/command` for the session; Enter sends |
| Stop | `/stop`: the request, the queue and the sub-agents |
| mode, model | `/mode NAME`, `/model NAME` |
| Diff, Queue, Agents, Compact, Undo | the command of that name; Undo takes two clicks |

### Planner line

- With a goal: `/planner bridge:SITE ... GOAL`. Without: `/agent bridge:SITE ...`.
- A site's start page (`/`, `/app`, `/chat`) is sent as `chat=new`, any other
  URL as `chat=URL`. The bridge's browser must be logged in to the same
  account to find that chat.
- chat-bridge has to run (`127.0.0.1:8089`).
- `429 ... limit reached` is the site's own quota: Stop, Close, pick another.
- `input box holds text the bridge did not type`: empty that site's input box
  in the bridge's browser.

## Test

`qjsm tests/test-phalanx-overlay.js` covers the line building, the websocket
handling and the relay, with a fake socket and fake storage. The panel is
checked by hand on a chat site.
