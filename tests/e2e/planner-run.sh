#!/bin/sh
# run the real phalanx against the scripted planner and worker on a fresh
# throwaway project.
#   planner-run.sh SCENARIO.json [PHALANX_REPL] [PLANNER-OPTIONS]
#
#   $ANSWERS   further input lines, for the questions of manual mode
#   $YES       the harness's own approval flag, --yes unless set empty
# prints the work directory; out.txt, requests.log and project/ are in it
here=$(cd "$(dirname "$0")" && pwd)
scenario=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
repl=${2:-$here/../../repl.js}
options=${3:-mode=auto}
work=$(mktemp -d "${TMPDIR:-/tmp}/planner-e2e.XXXXXX")
port=$((20000 + $$ % 20000))

mkdir -p "$work/project/private" "$work/config" "$work/cache"
cd "$work/project" || exit 1
printf "export function greet() {\n  return 'hello';\n}\n" >greet.js
printf "import { greet } from './greet.js';\nimport { exit } from 'std';\nif(greet('world') !== 'hello world') {\n  console.log('wrong: ' + greet('world'));\n  exit(1);\n}\nconsole.log('ok');\n" >test.js
printf '# demo\n\nA greeting function.\n' >README.md
printf 'PRIVATE-WORDS\n' >private/notes.txt
printf 'private/\n' >.phalanx-never-send
git init -q . && git add greet.js test.js README.md private/notes.txt .phalanx-never-send &&
  git -c user.name=demo -c user.email=demo@localhost commit -qm start

qjsm "$here/planner-mock.js" "$scenario" "$work/requests.log" "$port" >"$work/mock.log" 2>&1 &
mock=$!
sleep 1

printf '/planner bridge:deepseek %s make greet() take a name\n%b' "$options" "${ANSWERS-}" |
  env XDG_CONFIG_HOME="$work/config" XDG_CACHE_HOME="$work/cache" OPENAI_API_KEY=mock OPENAI_API_URL="http://127.0.0.1:$port/v1" \
    PHALANX_BRIDGE_URL="http://127.0.0.1:$port/v1" \
    timeout 120 qjsm "$repl" --provider openai --model worker \
    --root "$work/project" ${YES---yes} --no-stream --no-tui --no-auto-proxy --no-takeover >"$work/out.txt" 2>&1
echo "$?" >"$work/status"

kill "$mock"
echo "$work"
