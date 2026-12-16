#!/bin/sh
set -eu

# Migration plan for repl.js from a plan spec (15 steps, order as listed)
# Usage: $0 [rollback|comments [--yes]]

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
STATE_DIR="$SCRIPT_DIR/.migration-state"
STATE_FILE="$STATE_DIR/state.env"
BACKUP_DIR="$STATE_DIR/backups"
PLAN_ID_NOW="$(cksum < "$0" | cut -d" " -f1)"
SRC_FILE="repl.js"

shquote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\''/g")"; }
escape_sed() { printf '%s' "$1" | sed 's/[&|\\]/\\&/g'; }

log()  { printf "\033[36m[migrate]\033[0m %s\n" "$*"; }
warn() { printf "\033[33m[migrate]\033[0m %s\n" "$*" >&2; }
fail() { printf "\033[31m[migrate]\033[0m %s\n" "$*" >&2; exit 1; }

init_state() {
  if [ -f "$STATE_FILE" ]; then
    . "$STATE_FILE"
    [ "${PLAN_ID:-}" = "$PLAN_ID_NOW" ] || fail "$STATE_FILE belongs to another plan (steps ${TOTAL_STEPS:-?}, base ${BASE_COMMIT:-none}): move $STATE_DIR away to start this one"
    log "Resuming migration (base=${BASE_COMMIT:-none}, step=${STEP_DONE:-0}/${TOTAL_STEPS:-?})"
    return 0
  fi
  mkdir -p "$BACKUP_DIR"
  BASE_COMMIT="$(git rev-parse HEAD 2>/dev/null || echo none)"
  STEP_DONE=0
  MADE_COMMITS=0
  TOTAL_STEPS=15
  printf 'BASE_COMMIT=%s\nSTEP_DONE=%s\nMADE_COMMITS=%s\nTOTAL_STEPS=%s\nPLAN_ID=%s\n' "$(shquote "$BASE_COMMIT")" "$STEP_DONE" "$MADE_COMMITS" "$TOTAL_STEPS" "$PLAN_ID_NOW" > "$STATE_FILE"
  log "Init state: base=$BASE_COMMIT, steps=$TOTAL_STEPS"
}

save_state() {
  printf 'BASE_COMMIT=%s\nSTEP_DONE=%s\nMADE_COMMITS=%s\nTOTAL_STEPS=%s\nPLAN_ID=%s\n' "$(shquote "$BASE_COMMIT")" "$STEP_DONE" "$MADE_COMMITS" "$TOTAL_STEPS" "$PLAN_ID_NOW" > "$STATE_FILE"
}

backup_file() {
  local f="$1" slot="$2"
  local dest="$BACKUP_DIR/step-${slot}-$(echo "$f" | tr '/' '_')"
  mkdir -p "$(dirname "$dest")"
  [ -f "$f" ] && cp -p "$f" "$dest" || true
}

restore_backup() {
  local f="$1" slot="$2"
  local src="$BACKUP_DIR/step-${slot}-$(echo "$f" | tr '/' '_')"
  if [ -f "$src" ]; then cp -p "$src" "$f"; return 0; fi
  return 1
}

run_smoke() {
  local file="$1" name="$2" dest="$3"
  local cmd="bash smoke.sh"
  if [ -z "$cmd" ]; then log "smoke: (disabled)"; return 0; fi
  cmd=$(printf '%s' "$cmd" | sed -e "s|%F|$(escape_sed "$file")|g" -e "s|%N|$(escape_sed "$name")|g" -e "s|%D|$(escape_sed "$dest")|g")
  log "smoke: $cmd"
  if ! eval "$cmd"; then
    warn "smoke test FAILED for $name"
    return 1
  fi
  return 0
}

rollback() {
  if [ ! -f "$STATE_FILE" ]; then
    fail "no state file at $STATE_FILE; nothing to roll back"
  fi
  . "$STATE_FILE"
  log "Rolling back ${STEP_DONE:-0} step(s) (base=${BASE_COMMIT:-none}, commits=${MADE_COMMITS:-0})"
  s=1
  while [ "$s" -le "${STEP_DONE:-0}" ]; do
    restore_backup "$SRC_FILE" "$s" || true
    s=$((s + 1))
  done
  rm -f "$STATE_FILE"
  log "Rollback complete."
  if [ -n "$(git status --porcelain 2>/dev/null || true)" ]; then
    warn "working tree is dirty after rollback; review with: git status"
  fi
}

case "${1:-}" in
  rollback)
    rollback
    exit 0
    ;;
  comments)
    shift
    bun '/home/roman/Sources/phalanx/tools/extract-js.js' 'repl.js' --no-semantic --no-color --all '--grep=/^(tightestLimitModel|providerText|rollbackTurn|retryMs|isExhaustedError|isUpstreamFailure|waitUntil|backoff|omitToolsFor|parentPid|fgHex|callText|oneLine|formatElapsed|compactTable|pickClipboardTool|normalizePath|resolveDir|gitIgnoredTopLevel|isQuickJsProject)$/' --apply-comment "$@"
    exit 0
    ;;
  "")
    init_state
    ;;
  *)
    echo "Usage: $0 [rollback|comments [--yes]]" >&2
    exit 2
    ;;
esac

log "Starting migration plan (15 steps)"

# ---- step 1/15: tightestLimitModel (function) -> lib/gateway/headroom.js ----
if [ "${STEP_DONE:-0}" -lt 1 ]; then
  log "Step 1/15: tightestLimitModel -> lib/gateway/headroom.js"
  backup_file "$SRC_FILE" 1
  backup_file '/home/roman/Sources/phalanx/lib/gateway/headroom.js' 1 || true
  bun './tools/move-function.js' 'repl.js' 'tightestLimitModel:lib/gateway/headroom.js' '--move'
  if ! run_smoke "$SRC_FILE" 'tightestLimitModel' '/home/roman/Sources/phalanx/lib/gateway/headroom.js'; then
    warn "rolling back step 1..."
    restore_backup "$SRC_FILE" 1 || true
    restore_backup '/home/roman/Sources/phalanx/lib/gateway/headroom.js' 1 || true
    save_state
    fail "smoke test failed at step 1 (tightestLimitModel); aborted"
  fi
  STEP_DONE=1
  save_state
fi

# ---- step 2/15: providerText (function) -> lib/gateway/model-status.js ----
if [ "${STEP_DONE:-0}" -lt 2 ]; then
  log "Step 2/15: providerText -> lib/gateway/model-status.js"
  backup_file "$SRC_FILE" 2
  backup_file '/home/roman/Sources/phalanx/lib/gateway/model-status.js' 2 || true
  bun './tools/move-function.js' 'repl.js' 'providerText:lib/gateway/model-status.js' '--move'
  if ! run_smoke "$SRC_FILE" 'providerText' '/home/roman/Sources/phalanx/lib/gateway/model-status.js'; then
    warn "rolling back step 2..."
    restore_backup "$SRC_FILE" 2 || true
    restore_backup '/home/roman/Sources/phalanx/lib/gateway/model-status.js' 2 || true
    save_state
    fail "smoke test failed at step 2 (providerText); aborted"
  fi
  STEP_DONE=2
  save_state
fi

# ---- step 3/15: rollbackTurn (function) -> lib/failover/turn-repair.js ----
if [ "${STEP_DONE:-0}" -lt 3 ]; then
  log "Step 3/15: rollbackTurn -> lib/failover/turn-repair.js"
  backup_file "$SRC_FILE" 3
  backup_file '/home/roman/Sources/phalanx/lib/failover/turn-repair.js' 3 || true
  bun './tools/move-function.js' 'repl.js' 'rollbackTurn:lib/failover/turn-repair.js' '--move'
  if ! run_smoke "$SRC_FILE" 'rollbackTurn' '/home/roman/Sources/phalanx/lib/failover/turn-repair.js'; then
    warn "rolling back step 3..."
    restore_backup "$SRC_FILE" 3 || true
    restore_backup '/home/roman/Sources/phalanx/lib/failover/turn-repair.js' 3 || true
    save_state
    fail "smoke test failed at step 3 (rollbackTurn); aborted"
  fi
  STEP_DONE=3
  save_state
fi

# ---- step 4/15: retryMs (function) -> lib/failover/retry-gate.js ----
if [ "${STEP_DONE:-0}" -lt 4 ]; then
  log "Step 4/15: retryMs -> lib/failover/retry-gate.js"
  backup_file "$SRC_FILE" 4
  backup_file '/home/roman/Sources/phalanx/lib/failover/retry-gate.js' 4 || true
  bun './tools/move-function.js' 'repl.js' 'retryMs:lib/failover/retry-gate.js' '--move'
  if ! run_smoke "$SRC_FILE" 'retryMs' '/home/roman/Sources/phalanx/lib/failover/retry-gate.js'; then
    warn "rolling back step 4..."
    restore_backup "$SRC_FILE" 4 || true
    restore_backup '/home/roman/Sources/phalanx/lib/failover/retry-gate.js' 4 || true
    save_state
    fail "smoke test failed at step 4 (retryMs); aborted"
  fi
  STEP_DONE=4
  save_state
fi

# ---- step 5/15: isExhaustedError+isUpstreamFailure (group) -> lib/failover/cause-of-status.js ----
if [ "${STEP_DONE:-0}" -lt 5 ]; then
  log "Step 5/15: isExhaustedError+isUpstreamFailure -> lib/failover/cause-of-status.js"
  backup_file "$SRC_FILE" 5
  backup_file '/home/roman/Sources/phalanx/lib/failover/cause-of-status.js' 5 || true
  bun './tools/move-function.js' 'repl.js' 'isExhaustedError:lib/failover/cause-of-status.js' 'isUpstreamFailure:lib/failover/cause-of-status.js' '--move'
  if ! run_smoke "$SRC_FILE" 'isExhaustedError+isUpstreamFailure' '/home/roman/Sources/phalanx/lib/failover/cause-of-status.js'; then
    warn "rolling back step 5..."
    restore_backup "$SRC_FILE" 5 || true
    restore_backup '/home/roman/Sources/phalanx/lib/failover/cause-of-status.js' 5 || true
    save_state
    fail "smoke test failed at step 5 (isExhaustedError+isUpstreamFailure); aborted"
  fi
  STEP_DONE=5
  save_state
fi

# ---- step 6/15: waitUntil+backoff (group) -> lib/failover/wait.js ----
if [ "${STEP_DONE:-0}" -lt 6 ]; then
  log "Step 6/15: waitUntil+backoff -> lib/failover/wait.js"
  backup_file "$SRC_FILE" 6
  backup_file '/home/roman/Sources/phalanx/lib/failover/wait.js' 6 || true
  bun './tools/move-function.js' 'repl.js' 'waitUntil:lib/failover/wait.js' 'backoff:lib/failover/wait.js' '--move'
  if ! run_smoke "$SRC_FILE" 'waitUntil+backoff' '/home/roman/Sources/phalanx/lib/failover/wait.js'; then
    warn "rolling back step 6..."
    restore_backup "$SRC_FILE" 6 || true
    restore_backup '/home/roman/Sources/phalanx/lib/failover/wait.js' 6 || true
    save_state
    fail "smoke test failed at step 6 (waitUntil+backoff); aborted"
  fi
  STEP_DONE=6
  save_state
fi

# ---- step 7/15: omitToolsFor (function) -> lib/agent/edit-check.js ----
if [ "${STEP_DONE:-0}" -lt 7 ]; then
  log "Step 7/15: omitToolsFor -> lib/agent/edit-check.js"
  backup_file "$SRC_FILE" 7
  backup_file '/home/roman/Sources/phalanx/lib/agent/edit-check.js' 7 || true
  bun './tools/move-function.js' 'repl.js' 'omitToolsFor:lib/agent/edit-check.js' '--move'
  if ! run_smoke "$SRC_FILE" 'omitToolsFor' '/home/roman/Sources/phalanx/lib/agent/edit-check.js'; then
    warn "rolling back step 7..."
    restore_backup "$SRC_FILE" 7 || true
    restore_backup '/home/roman/Sources/phalanx/lib/agent/edit-check.js' 7 || true
    save_state
    fail "smoke test failed at step 7 (omitToolsFor); aborted"
  fi
  STEP_DONE=7
  save_state
fi

# ---- step 8/15: parentPid (function) -> lib/agent/peer.js ----
if [ "${STEP_DONE:-0}" -lt 8 ]; then
  log "Step 8/15: parentPid -> lib/agent/peer.js"
  backup_file "$SRC_FILE" 8
  backup_file '/home/roman/Sources/phalanx/lib/agent/peer.js' 8 || true
  bun './tools/move-function.js' 'repl.js' 'parentPid:lib/agent/peer.js' '--move'
  if ! run_smoke "$SRC_FILE" 'parentPid' '/home/roman/Sources/phalanx/lib/agent/peer.js'; then
    warn "rolling back step 8..."
    restore_backup "$SRC_FILE" 8 || true
    restore_backup '/home/roman/Sources/phalanx/lib/agent/peer.js' 8 || true
    save_state
    fail "smoke test failed at step 8 (parentPid); aborted"
  fi
  STEP_DONE=8
  save_state
fi

# ---- step 9/15: fgHex+callText (group) -> lib/tui/rawcolor.js ----
if [ "${STEP_DONE:-0}" -lt 9 ]; then
  log "Step 9/15: fgHex+callText -> lib/tui/rawcolor.js"
  backup_file "$SRC_FILE" 9
  backup_file '/home/roman/Sources/phalanx/lib/tui/rawcolor.js' 9 || true
  bun './tools/move-function.js' 'repl.js' 'fgHex:lib/tui/rawcolor.js' 'callText:lib/tui/rawcolor.js' '--move'
  if ! run_smoke "$SRC_FILE" 'fgHex+callText' '/home/roman/Sources/phalanx/lib/tui/rawcolor.js'; then
    warn "rolling back step 9..."
    restore_backup "$SRC_FILE" 9 || true
    restore_backup '/home/roman/Sources/phalanx/lib/tui/rawcolor.js' 9 || true
    save_state
    fail "smoke test failed at step 9 (fgHex+callText); aborted"
  fi
  STEP_DONE=9
  save_state
fi

# ---- step 10/15: oneLine (function) -> lib/tui/abbreviate.js ----
if [ "${STEP_DONE:-0}" -lt 10 ]; then
  log "Step 10/15: oneLine -> lib/tui/abbreviate.js"
  backup_file "$SRC_FILE" 10
  backup_file '/home/roman/Sources/phalanx/lib/tui/abbreviate.js' 10 || true
  bun './tools/move-function.js' 'repl.js' 'oneLine:lib/tui/abbreviate.js' '--move'
  if ! run_smoke "$SRC_FILE" 'oneLine' '/home/roman/Sources/phalanx/lib/tui/abbreviate.js'; then
    warn "rolling back step 10..."
    restore_backup "$SRC_FILE" 10 || true
    restore_backup '/home/roman/Sources/phalanx/lib/tui/abbreviate.js' 10 || true
    save_state
    fail "smoke test failed at step 10 (oneLine); aborted"
  fi
  STEP_DONE=10
  save_state
fi

# ---- step 11/15: formatElapsed+compactTable (group) -> lib/session/usage-stats.js ----
if [ "${STEP_DONE:-0}" -lt 11 ]; then
  log "Step 11/15: formatElapsed+compactTable -> lib/session/usage-stats.js"
  backup_file "$SRC_FILE" 11
  backup_file '/home/roman/Sources/phalanx/lib/session/usage-stats.js' 11 || true
  bun './tools/move-function.js' 'repl.js' 'formatElapsed:lib/session/usage-stats.js' 'compactTable:lib/session/usage-stats.js' '--move'
  if ! run_smoke "$SRC_FILE" 'formatElapsed+compactTable' '/home/roman/Sources/phalanx/lib/session/usage-stats.js'; then
    warn "rolling back step 11..."
    restore_backup "$SRC_FILE" 11 || true
    restore_backup '/home/roman/Sources/phalanx/lib/session/usage-stats.js' 11 || true
    save_state
    fail "smoke test failed at step 11 (formatElapsed+compactTable); aborted"
  fi
  STEP_DONE=11
  save_state
fi

# ---- step 12/15: pickClipboardTool (function) -> lib/attach/clipboard.js ----
if [ "${STEP_DONE:-0}" -lt 12 ]; then
  log "Step 12/15: pickClipboardTool -> lib/attach/clipboard.js"
  backup_file "$SRC_FILE" 12
  backup_file '/home/roman/Sources/phalanx/lib/attach/clipboard.js' 12 || true
  bun './tools/move-function.js' 'repl.js' 'pickClipboardTool:lib/attach/clipboard.js' '--move'
  if ! run_smoke "$SRC_FILE" 'pickClipboardTool' '/home/roman/Sources/phalanx/lib/attach/clipboard.js'; then
    warn "rolling back step 12..."
    restore_backup "$SRC_FILE" 12 || true
    restore_backup '/home/roman/Sources/phalanx/lib/attach/clipboard.js' 12 || true
    save_state
    fail "smoke test failed at step 12 (pickClipboardTool); aborted"
  fi
  STEP_DONE=12
  save_state
fi

# ---- step 13/15: normalizePath+resolveDir (group) -> lib/paths.js ----
if [ "${STEP_DONE:-0}" -lt 13 ]; then
  log "Step 13/15: normalizePath+resolveDir -> lib/paths.js"
  backup_file "$SRC_FILE" 13
  backup_file '/home/roman/Sources/phalanx/lib/paths.js' 13 || true
  bun './tools/move-function.js' 'repl.js' 'normalizePath:lib/paths.js' 'resolveDir:lib/paths.js' '--move'
  if ! run_smoke "$SRC_FILE" 'normalizePath+resolveDir' '/home/roman/Sources/phalanx/lib/paths.js'; then
    warn "rolling back step 13..."
    restore_backup "$SRC_FILE" 13 || true
    restore_backup '/home/roman/Sources/phalanx/lib/paths.js' 13 || true
    save_state
    fail "smoke test failed at step 13 (normalizePath+resolveDir); aborted"
  fi
  STEP_DONE=13
  save_state
fi

# ---- step 14/15: gitIgnoredTopLevel (function) -> lib/project/project-brief.js ----
if [ "${STEP_DONE:-0}" -lt 14 ]; then
  log "Step 14/15: gitIgnoredTopLevel -> lib/project/project-brief.js"
  backup_file "$SRC_FILE" 14
  backup_file '/home/roman/Sources/phalanx/lib/project/project-brief.js' 14 || true
  bun './tools/move-function.js' 'repl.js' 'gitIgnoredTopLevel:lib/project/project-brief.js' '--move'
  if ! run_smoke "$SRC_FILE" 'gitIgnoredTopLevel' '/home/roman/Sources/phalanx/lib/project/project-brief.js'; then
    warn "rolling back step 14..."
    restore_backup "$SRC_FILE" 14 || true
    restore_backup '/home/roman/Sources/phalanx/lib/project/project-brief.js' 14 || true
    save_state
    fail "smoke test failed at step 14 (gitIgnoredTopLevel); aborted"
  fi
  STEP_DONE=14
  save_state
fi

# ---- step 15/15: isQuickJsProject (function) -> lib/project/reference-files.js ----
if [ "${STEP_DONE:-0}" -lt 15 ]; then
  log "Step 15/15: isQuickJsProject -> lib/project/reference-files.js"
  backup_file "$SRC_FILE" 15
  backup_file '/home/roman/Sources/phalanx/lib/project/reference-files.js' 15 || true
  bun './tools/move-function.js' 'repl.js' 'isQuickJsProject:lib/project/reference-files.js' '--move'
  if ! run_smoke "$SRC_FILE" 'isQuickJsProject' '/home/roman/Sources/phalanx/lib/project/reference-files.js'; then
    warn "rolling back step 15..."
    restore_backup "$SRC_FILE" 15 || true
    restore_backup '/home/roman/Sources/phalanx/lib/project/reference-files.js' 15 || true
    save_state
    fail "smoke test failed at step 15 (isQuickJsProject); aborted"
  fi
  STEP_DONE=15
  save_state
fi

log "Migration complete: $STEP_DONE/15 steps"
log "Rollback with: $0 rollback"

