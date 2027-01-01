# web/ index (read this first; paths relative to repo root)
server.js 745 — HTTP+WS proxy; /login /upload /quota.json /ws; session scan/attach/follow; Shell harness LLM proxy
app.js 2469 — console client: ws dispatch, rendering, completion, uploads, queue, telemetry, reconnect, update check
backlog.js — processed / unprocessed replies of a web chat, from chat-bridge
chat-view.js — `?view=chat`: the middle pane alone with actions for a web chat and the agent switch (setupForm); websocket over a MessagePort
pop.html, pop.js — the bookmarklet and console command that open `?view=chat` from a chat page
console.html — console DOM: 3 panes, modal, input bar, right tabs
login.html — token login form (POST /login JSON {token,path})
index.html — Shell harness demo UI (trace / AST / execution)
bridge-tabs.js — chatTabs, activate: the chat tabs of the browsers, over CDP
auth.js — COOKIE=phalanx_auth, parseCookies, safeEqual, cookiePath, randomToken, loadToken
upload.js — MAX_IMAGE=5MiB, uploadDir, safeName, saveUpload, isUpload
dashboard-token.js — dashboardTokens, fetchWithTokens: the gateway session tokens /quota.json tries
history.js — HISTORY_KEEP=200, LOG_KEEP=400, TEXT_MAX=20000, FRAME_MAX=1500000, loadHistory
commands.js — SLASH completion table
(command forms above the composer: lib/form/web.js, served at /lib/)
image-ui.js — pictures: result cards, job lines, mask painter, picture panel
image-lines.js — imageLine, retryLine: the `/image` line the page writes
pictures.js — readPictures, maySee: history and which files /picture serves
sw.js — service worker cache phalanx-shell-11
manifest.webmanifest — PWA manifest
icon-app.svg — app and tab icon; icon-app-192.png, icon-app-512.png are made from it
style.css — styles
