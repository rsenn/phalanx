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
- Gemini, ChatGPT and Mistral forbid the frame (CSP `frame-src`). There `⧉`
  opens the view in its own window; it is connected the same way.
- `console.html?view=chat` without `embed` is a normal console page, logged in
  like the console.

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

## Install

1. Tampermonkey: Utilities, "Import from file" (or paste into a new script).
   Chrome also needs "Allow User Scripts" on the extension's details page.
2. Open the console, log in, leave the tab open.
3. Open a chat site; the folded box is at the top right. Click `□`.

Tampermonkey updates the script from `main` on GitHub (`@updateURL`). A change
of the script reaches it only with a higher `@version`.

## Test

`qjsm tests/test-phalanx-overlay.js` covers the command lines, the prompts, the
relay and the port socket, with a fake websocket and fake storage. The box is
checked by hand on a chat site.
