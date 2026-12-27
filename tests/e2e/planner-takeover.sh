#!/bin/bash
# A planner takes over, by title, a chat it did not make: the real chat-bridge against its fake site in a
# throwaway headless Chrome.
#
#   tests/e2e/planner-takeover.sh            CHAT_BRIDGE=DIR  a chat-bridge checkout other than the usual one
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
CB="${CHAT_BRIDGE:-$HOME/Sources/qjs-lws/examples/chat-bridge}"
CDP="${CDP_PORT:-9345}" SITE="${SITE_PORT:-18195}" BRIDGE="${BRIDGE_PORT:-18196}"
W="$(mktemp -d)"
PIDS=()
BPID=
cleanup() {
  for p in $BPID "${PIDS[@]}"; do kill "$p" 2>/dev/null; done
  wait 2>/dev/null
  for _ in 1 2 3 4 5; do rm -rf "$W" 2>/dev/null && break; sleep 1; done
}
trap cleanup EXIT

URL="http://127.0.0.4:$SITE"
cat > "$W/sites.json" <<JSON
{ "\$replace": true,
  "fakename": { "host": "127.0.0.4:$SITE", "home": "$URL/?names=1", "input": "textarea", "reply": ".reply, .answer", "user": ".user", "rename": true, "chat": "$URL/c/{id}" } }
JSON
REAL_HOME=$HOME
export HOME="$W/home" CHAT_BRIDGE_STATE="$W/state.json" CHAT_BRIDGE_SITES="$W/sites.json"
mkdir -p "$HOME"

wait_port() { for _ in $(seq 100); do (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && return 0; sleep 0.2; done; echo "nothing on port $1" >&2; return 1; }
start_bridge() {
  qjsm "$CB/chat-bridge.js" --attach --port "$CDP" --listen "$BRIDGE" --idle 1 --timeout 8 serve >>"$W/bridge.log" 2>&1 </dev/null &
  BPID=$!
  wait_port "$BRIDGE" || { cat "$W/bridge.log"; exit 2; }
}
page() { qjsm "$CB/chat-bridge.js" --attach --port "$CDP" --site fakename eval "$1"; }

"${CHROME:-google-chrome}" --headless=new --remote-debugging-port="$CDP" --user-data-dir="$W/p" --no-first-run about:blank >"$W/chrome.log" 2>&1 &
PIDS+=($!)
qjsm "$CB/test/fake-chats-server.js" "$SITE" "$CB/test" >"$W/site.log" 2>&1 </dev/null &
PIDS+=($!)
wait_port "$CDP" && wait_port "$SITE" || exit 2
start_bridge

# a chat with one exchange; then the bridge forgets it, as if a person had made it
CHAT=$(curl -s -m 60 -D - -o /dev/null "http://127.0.0.1:$BRIDGE/v1/chat/completions" -H 'x-chat-bridge-chat: new' \
  -d '{"model":"fakename","stream":true,"messages":[{"role":"user","content":"our old discussion"}]}' | tr -d '\r' | sed -n 's/^x-chat-bridge-chat-url: //Ip')
[ -n "$CHAT" ] || CHAT=$(page 'location.href' | tr -d '"')
kill "$BPID"; wait "$BPID" 2>/dev/null; BPID=
rm -f "$HOME/.cache/chat-bridge/chats.json"
start_bridge
# the title comes from a record, the only source a site on an address without its name has
mkdir -p "$HOME/.cache/chat-bridge"
printf '[{"site":"fakename","url":"%s","title":"Phalanx harness"}]' "$CHAT" >"$HOME/.cache/chat-bridge/chats.json"

OUT=$(HOME=$REAL_HOME qjsm "$HERE/takeover.js" 'phalanx Harness' "http://127.0.0.1:$BRIDGE/v1" 2>&1)
TYPED=$(page "[...document.querySelectorAll('.user')].map(e => e.innerText)")

rc=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; rc=1; fi; }
check "found by title" 'grep -qF "chat: $CHAT" <<<"$OUT"'
check "taken over" 'grep -q "^log: taking over" <<<"$OUT"'
check "both replies" 'grep -q "reply: echo: the opening message" <<<"$OUT" && grep -q "reply: echo: the second message" <<<"$OUT"'
check "same chat, nothing typed twice" '[ "$(jq -c . <<<"$TYPED")" = "[\"our old discussion\",\"the opening message\",\"the second message\"]" ]'
[ $rc = 0 ] || { printf '%s\n%s\n' "$OUT" "$TYPED"; tail -20 "$W/bridge.log"; }
exit $rc
