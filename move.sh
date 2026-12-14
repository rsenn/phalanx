#!/usr/bin/env bash
set -euo pipefail

# Migration plan for repl.js up to 25% of extractable lines (cheapest first, dependency-ordered)
# Target: 2440 / 9760 lines | Selected: 117 items (7829 lines, 80.2%)
# Usage: $0 [rollback]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="$SCRIPT_DIR/.migration-state"
STATE_FILE="$STATE_DIR/state.env"
BACKUP_DIR="$STATE_DIR/backups"
SRC_FILE="repl.js"

log()  { printf "\033[36m[migrate]\033[0m %s\n" "$*"; }
warn() { printf "\033[33m[migrate]\033[0m %s\n" "$*" >&2; }
fail() { printf "\033[31m[migrate]\033[0m %s\n" "$*" >&2; exit 1; }

init_state() {
  if [[ -f "$STATE_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$STATE_FILE"
    log "Resuming migration (base=${BASE_COMMIT:-none}, step=${STEP_DONE:-0}/${TOTAL_STEPS:-?})"
    return 0
  fi
  mkdir -p "$BACKUP_DIR"
  BASE_COMMIT="$(git rev-parse HEAD 2>/dev/null || echo none)"
  STEP_DONE=0
  MADE_COMMITS=0
  TOTAL_STEPS=117
  printf 'BASE_COMMIT=%q\nSTEP_DONE=%q\nMADE_COMMITS=%q\nTOTAL_STEPS=%q\n' "$BASE_COMMIT" "$STEP_DONE" "$MADE_COMMITS" "$TOTAL_STEPS" > "$STATE_FILE"
  log "Init state: base=$BASE_COMMIT, steps=$TOTAL_STEPS"
}

save_state() {
  printf 'BASE_COMMIT=%q\nSTEP_DONE=%q\nMADE_COMMITS=%q\nTOTAL_STEPS=%q\n' "$BASE_COMMIT" "$STEP_DONE" "$MADE_COMMITS" "$TOTAL_STEPS" > "$STATE_FILE"
}

backup_file() {
  local f="$1" slot="$2"
  local dest="$BACKUP_DIR/step-${slot}-$(echo "$f" | tr '/' '_')"
  mkdir -p "$(dirname "$dest")"
  [[ -f "$f" ]] && cp -p "$f" "$dest" || true
}

restore_backup() {
  local f="$1" slot="$2"
  local src="$BACKUP_DIR/step-${slot}-$(echo "$f" | tr '/' '_')"
  if [[ -f "$src" ]]; then cp -p "$src" "$f"; return 0; fi
  return 1
}

run_smoke() {
  local file="$1" name="$2" dest="$3"
  local cmd=""
  if [[ -z "$cmd" ]]; then log "smoke: (disabled)"; return 0; fi
  cmd="${cmd//%F/$file}"
  cmd="${cmd//%N/$name}"
  cmd="${cmd//%D/$dest}"
  log "smoke: $cmd"
  if ! eval "$cmd"; then
    warn "smoke test FAILED for $name"
    return 1
  fi
  return 0
}

# ---- step 1/117: proxyText (cost=0.5 | dest=agent/tool-requests (ex) | bias: caller majority (2/2) [runLineNow] | no closures | 35L, gain=1.30) ----
if [[ "${STEP_DONE:-0}" -lt 1 ]]; then
  log "Step 1/117: proxyText -> agent/tool-requests (ex)"
  backup_file "$SRC_FILE" 1
  backup_file "lib/agent/tool-requests.js" 1 || true
  bun ./tools/move-function.js "repl.js" "proxyText" --move
  git add -- "$SRC_FILE" "lib/agent/tool-requests.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: proxyText  repl.js -> agent/tool-requests (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: proxyText (35L, cost 0.5, gain 1.30)\n  from repl.js:914-948\n  to   lib/agent/tool-requests.js (existing)\n\nLifted along: none\n\nImports touched: fmtMs, formatTable, proxied, proxyLatency, readUsage\nTop-level deps: proxyInfo, signedMs, median, gatewayRef
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 1"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "proxyText" "lib/agent/tool-requests.js"; then
    warn "rolling back step 1..."
    restore_backup "$SRC_FILE" 1 || true
    restore_backup "lib/agent/tool-requests.js" 1 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 1 (proxyText); aborted"
  fi
  STEP_DONE=1
  save_state
fi

# ---- step 2/117: modelInfo (cost=0.5 | dest=gateway/key-models (ex) | no closures | 29L, gain=3.71) ----
if [[ "${STEP_DONE:-0}" -lt 2 ]]; then
  log "Step 2/117: modelInfo -> gateway/key-models (ex)"
  backup_file "$SRC_FILE" 2
  backup_file "lib/gateway/key-models.js" 2 || true
  bun ./tools/move-function.js "repl.js" "modelInfo" --move
  git add -- "$SRC_FILE" "lib/gateway/key-models.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: modelInfo  repl.js -> gateway/key-models (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: modelInfo (29L, cost 0.5, gain 3.71)\n  from repl.js:3440-3468\n  to   lib/gateway/key-models.js (existing)\n\nLifted along: none\n\nImports touched: groupId\nTop-level deps: gatewayRef, infoIndex
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 2"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "modelInfo" "lib/gateway/key-models.js"; then
    warn "rolling back step 2..."
    restore_backup "$SRC_FILE" 2 || true
    restore_backup "lib/gateway/key-models.js" 2 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 2 (modelInfo); aborted"
  fi
  STEP_DONE=2
  save_state
fi

# ---- step 3/117: diagnoseModel (cost=0.5 | dest=agent/loop-control (ex) | closures: gateway->state, makeExploreClient->state | 26L, gain=1.03) ----
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - makeExploreClient: state (no local call sites with var in scope -> export as state)
if [[ "${STEP_DONE:-0}" -lt 3 ]]; then
  log "Step 3/117: diagnoseModel -> agent/loop-control (ex)"
  backup_file "$SRC_FILE" 3
  backup_file "lib/agent/loop-control.js" 3 || true
  bun ./tools/move-function.js "repl.js" "diagnoseModel" --lift-state="diagnoseModel:gateway,makeExploreClient" --move
  git add -- "$SRC_FILE" "lib/agent/loop-control.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: diagnoseModel  repl.js -> agent/loop-control (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: diagnoseModel (26L, cost 0.5, gain 1.03)\n  from repl.js:4872-4897\n  to   lib/agent/loop-control.js (existing)\n\nLifted along:\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - makeExploreClient (state): no local call sites with var in scope -> export as state\n\nImports touched: diagnose, setTimeout, clearTimeout\nTop-level deps: availability
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 3"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "diagnoseModel" "lib/agent/loop-control.js"; then
    warn "rolling back step 3..."
    restore_backup "$SRC_FILE" 3 || true
    restore_backup "lib/agent/loop-control.js" 3 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 3 (diagnoseModel); aborted"
  fi
  STEP_DONE=3
  save_state
fi

# ---- step 4/117: netRoute (cost=0.5 | dest=gateway/proxy-probe (ex) | no closures | 18L, gain=2.50) ----
if [[ "${STEP_DONE:-0}" -lt 4 ]]; then
  log "Step 4/117: netRoute -> gateway/proxy-probe (ex)"
  backup_file "$SRC_FILE" 4
  backup_file "lib/gateway/proxy-probe.js" 4 || true
  bun ./tools/move-function.js "repl.js" "netRoute" --move
  git add -- "$SRC_FILE" "lib/gateway/proxy-probe.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: netRoute  repl.js -> gateway/proxy-probe (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: netRoute (18L, cost 0.5, gain 2.50)\n  from repl.js:1109-1126\n  to   lib/gateway/proxy-probe.js (existing)\n\nLifted along: none\n\nImports touched: proxied\nTop-level deps: proxyInfo, gatewayRef
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 4"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "netRoute" "lib/gateway/proxy-probe.js"; then
    warn "rolling back step 4..."
    restore_backup "$SRC_FILE" 4 || true
    restore_backup "lib/gateway/proxy-probe.js" 4 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 4 (netRoute); aborted"
  fi
  STEP_DONE=4
  save_state
fi

# ---- step 5/117: providerFallback (cost=0.5 | dest=clients/provider-fallback (ex) | no closures | 18L, gain=2.50) ----
if [[ "${STEP_DONE:-0}" -lt 5 ]]; then
  log "Step 5/117: providerFallback -> clients/provider-fallback (ex)"
  backup_file "$SRC_FILE" 5
  backup_file "lib/clients/provider-fallback.js" 5 || true
  bun ./tools/move-function.js "repl.js" "providerFallback" --move
  git add -- "$SRC_FILE" "lib/clients/provider-fallback.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: providerFallback  repl.js -> clients/provider-fallback (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: providerFallback (18L, cost 0.5, gain 2.50)\n  from repl.js:1651-1668\n  to   lib/clients/provider-fallback.js (existing)\n\nLifted along: none\n\nImports touched: classify, emit\nTop-level deps: providerHook
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 5"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "providerFallback" "lib/clients/provider-fallback.js"; then
    warn "rolling back step 5..."
    restore_backup "$SRC_FILE" 5 || true
    restore_backup "lib/clients/provider-fallback.js" 5 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 5 (providerFallback); aborted"
  fi
  STEP_DONE=5
  save_state
fi

# ---- step 6/117: sessionsCommand (cost=0.5 | dest=session/session-cache (ex) | no closures | 21L, gain=0.93) ----
if [[ "${STEP_DONE:-0}" -lt 6 ]]; then
  log "Step 6/117: sessionsCommand -> session/session-cache (ex)"
  backup_file "$SRC_FILE" 6
  backup_file "lib/session/session-cache.js" 6 || true
  bun ./tools/move-function.js "repl.js" "sessionsCommand" --move
  git add -- "$SRC_FILE" "lib/session/session-cache.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: sessionsCommand  repl.js -> session/session-cache (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: sessionsCommand (21L, cost 0.5, gain 0.93)\n  from repl.js:4073-4093\n  to   lib/session/session-cache.js (existing)\n\nLifted along: none\n\nImports touched: listSessions, sessionKey, pruneSessions, listSavedSessions, getenv, formatTable, ageText
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 6"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "sessionsCommand" "lib/session/session-cache.js"; then
    warn "rolling back step 6..."
    restore_backup "$SRC_FILE" 6 || true
    restore_backup "lib/session/session-cache.js" 6 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 6 (sessionsCommand); aborted"
  fi
  STEP_DONE=6
  save_state
fi

# ---- step 7/117: attachFiles (cost=0.5 | dest=project/file-refs (ex) | no closures | 18L, gain=1.13) ----
if [[ "${STEP_DONE:-0}" -lt 7 ]]; then
  log "Step 7/117: attachFiles -> project/file-refs (ex)"
  backup_file "$SRC_FILE" 7
  backup_file "lib/project/file-refs.js" 7 || true
  bun ./tools/move-function.js "repl.js" "attachFiles" --move
  git add -- "$SRC_FILE" "lib/project/file-refs.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: attachFiles  repl.js -> project/file-refs (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: attachFiles (18L, cost 0.5, gain 1.13)\n  from repl.js:595-612\n  to   lib/project/file-refs.js (existing)\n\nLifted along: none\n\nImports touched: extractFileRefs, attachLimits, note, formatFileBlocks, formatFileRefs
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 7"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "attachFiles" "lib/project/file-refs.js"; then
    warn "rolling back step 7..."
    restore_backup "$SRC_FILE" 7 || true
    restore_backup "lib/project/file-refs.js" 7 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 7 (attachFiles); aborted"
  fi
  STEP_DONE=7
  save_state
fi

# ---- step 8/117: loadProxy (cost=0.5 | dest=gateway/proxy-probe (ex) | closures: gateway->state | 16L, gain=0.85) ----
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
if [[ "${STEP_DONE:-0}" -lt 8 ]]; then
  log "Step 8/117: loadProxy -> gateway/proxy-probe (ex)"
  backup_file "$SRC_FILE" 8
  backup_file "lib/gateway/proxy-probe.js" 8 || true
  bun ./tools/move-function.js "repl.js" "loadProxy" --lift-state="loadProxy:gateway" --move
  git add -- "$SRC_FILE" "lib/gateway/proxy-probe.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: loadProxy  repl.js -> gateway/proxy-probe (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: loadProxy (16L, cost 0.5, gain 0.85)\n  from repl.js:4230-4245\n  to   lib/gateway/proxy-probe.js (existing)\n\nLifted along:\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n\nImports touched: proxySettings, measure\nTop-level deps: proxyInfo, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 8"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "loadProxy" "lib/gateway/proxy-probe.js"; then
    warn "rolling back step 8..."
    restore_backup "$SRC_FILE" 8 || true
    restore_backup "lib/gateway/proxy-probe.js" 8 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 8 (loadProxy); aborted"
  fi
  STEP_DONE=8
  save_state
fi

# ---- step 9/117: purgeSnapshots (cost=0.5 | dest=agent/control-socket (ex) | no closures | 13L, gain=0.58) ----
if [[ "${STEP_DONE:-0}" -lt 9 ]]; then
  log "Step 9/117: purgeSnapshots -> agent/control-socket (ex)"
  backup_file "$SRC_FILE" 9
  backup_file "lib/agent/control-socket.js" 9 || true
  bun ./tools/move-function.js "repl.js" "purgeSnapshots" --move
  git add -- "$SRC_FILE" "lib/agent/control-socket.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: purgeSnapshots  repl.js -> agent/control-socket (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: purgeSnapshots (13L, cost 0.5, gain 0.58)\n  from repl.js:2119-2131\n  to   lib/agent/control-socket.js (existing)\n\nLifted along: none\n\nImports touched: controlDir, readdir, getpid, kill, rmSync\nTop-level deps: harness
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 9"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "purgeSnapshots" "lib/agent/control-socket.js"; then
    warn "rolling back step 9..."
    restore_backup "$SRC_FILE" 9 || true
    restore_backup "lib/agent/control-socket.js" 9 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 9 (purgeSnapshots); aborted"
  fi
  STEP_DONE=9
  save_state
fi

# ---- step 10/117: asksForChange (cost=0.5 | dest=agent/loop-control (ex) | no closures | 8L, gain=1.50) ----
if [[ "${STEP_DONE:-0}" -lt 10 ]]; then
  log "Step 10/117: asksForChange -> agent/loop-control (ex)"
  backup_file "$SRC_FILE" 10
  backup_file "lib/agent/loop-control.js" 10 || true
  bun ./tools/move-function.js "repl.js" "asksForChange" --move
  git add -- "$SRC_FILE" "lib/agent/loop-control.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: asksForChange  repl.js -> agent/loop-control (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: asksForChange (8L, cost 0.5, gain 1.50)\n  from repl.js:550-557\n  to   lib/agent/loop-control.js (existing)\n\nLifted along: none\n\nImports touched: wantsChange\nTop-level deps: NUDGE
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 10"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "asksForChange" "lib/agent/loop-control.js"; then
    warn "rolling back step 10..."
    restore_backup "$SRC_FILE" 10 || true
    restore_backup "lib/agent/loop-control.js" 10 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 10 (asksForChange); aborted"
  fi
  STEP_DONE=10
  save_state
fi

# ---- step 11/117: applyFileBlocks (cost=0.5 | dest=project/file-blocks (ex) | no closures | 8L, gain=0.77) ----
if [[ "${STEP_DONE:-0}" -lt 11 ]]; then
  log "Step 11/117: applyFileBlocks -> project/file-blocks (ex)"
  backup_file "$SRC_FILE" 11
  backup_file "lib/project/file-blocks.js" 11 || true
  bun ./tools/move-function.js "repl.js" "applyFileBlocks" --move
  git add -- "$SRC_FILE" "lib/project/file-blocks.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: applyFileBlocks  repl.js -> project/file-blocks (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: applyFileBlocks (8L, cost 0.5, gain 0.77)\n  from repl.js:615-622\n  to   lib/project/file-blocks.js (existing)\n\nLifted along: none\n\nImports touched: saveAllBlocks, green, red
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 11"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "applyFileBlocks" "lib/project/file-blocks.js"; then
    warn "rolling back step 11..."
    restore_backup "$SRC_FILE" 11 || true
    restore_backup "lib/project/file-blocks.js" 11 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 11 (applyFileBlocks); aborted"
  fi
  STEP_DONE=11
  save_state
fi

# ---- step 12/117: normalizePath (cost=0.5 | dest=agent/tool-requests (ex) | no closures | 5L, gain=10.00) ----
if [[ "${STEP_DONE:-0}" -lt 12 ]]; then
  log "Step 12/117: normalizePath -> agent/tool-requests (ex)"
  backup_file "$SRC_FILE" 12
  backup_file "lib/agent/tool-requests.js" 12 || true
  bun ./tools/move-function.js "repl.js" "normalizePath" --move
  git add -- "$SRC_FILE" "lib/agent/tool-requests.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: normalizePath  repl.js -> agent/tool-requests (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: normalizePath (5L, cost 0.5, gain 10.00)\n  from repl.js:2139-2143\n  to   lib/agent/tool-requests.js (existing)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 12"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "normalizePath" "lib/agent/tool-requests.js"; then
    warn "rolling back step 12..."
    restore_backup "$SRC_FILE" 12 || true
    restore_backup "lib/agent/tool-requests.js" 12 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 12 (normalizePath); aborted"
  fi
  STEP_DONE=12
  save_state
fi

# ---- step 13/117: logUsage (cost=0.5 | dest=session/session-log (ex) | no closures | 7L, gain=0.67) ----
if [[ "${STEP_DONE:-0}" -lt 13 ]]; then
  log "Step 13/117: logUsage -> session/session-log (ex)"
  backup_file "$SRC_FILE" 13
  backup_file "lib/session/session-log.js" 13 || true
  bun ./tools/move-function.js "repl.js" "logUsage" --move
  git add -- "$SRC_FILE" "lib/session/session-log.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: logUsage  repl.js -> session/session-log (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: logUsage (7L, cost 0.5, gain 0.67)\n  from repl.js:1061-1067\n  to   lib/session/session-log.js (existing)\n\nLifted along: none\n\nImports touched: appendUsage\nTop-level deps: gatewayRef, usageProvider
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 13"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "logUsage" "lib/session/session-log.js"; then
    warn "rolling back step 13..."
    restore_backup "$SRC_FILE" 13 || true
    restore_backup "lib/session/session-log.js" 13 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 13 (logUsage); aborted"
  fi
  STEP_DONE=13
  save_state
fi

# ---- step 14/117: flushState (cost=0.5 | dest=session/persist (ex) | no closures | 7L, gain=0.67) ----
if [[ "${STEP_DONE:-0}" -lt 14 ]]; then
  log "Step 14/117: flushState -> session/persist (ex)"
  backup_file "$SRC_FILE" 14
  backup_file "lib/session/persist.js" 14 || true
  bun ./tools/move-function.js "repl.js" "flushState" --move
  git add -- "$SRC_FILE" "lib/session/persist.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: flushState  repl.js -> session/persist (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: flushState (7L, cost 0.5, gain 0.67)\n  from repl.js:2337-2343\n  to   lib/session/persist.js (existing)\n\nLifted along: none\n\nImports touched: flushPersist, saveCooldowns\nTop-level deps: ratings
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 14"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "flushState" "lib/session/persist.js"; then
    warn "rolling back step 14..."
    restore_backup "$SRC_FILE" 14 || true
    restore_backup "lib/session/persist.js" 14 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 14 (flushState); aborted"
  fi
  STEP_DONE=14
  save_state
fi

# ---- step 15/117: omitToolsFor (cost=0.5 | dest=agent/edit-check (ex) | no closures | 3L, gain=1.00) ----
if [[ "${STEP_DONE:-0}" -lt 15 ]]; then
  log "Step 15/117: omitToolsFor -> agent/edit-check (ex)"
  backup_file "$SRC_FILE" 15
  backup_file "lib/agent/edit-check.js" 15 || true
  bun ./tools/move-function.js "repl.js" "omitToolsFor" --move
  git add -- "$SRC_FILE" "lib/agent/edit-check.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: omitToolsFor  repl.js -> agent/edit-check (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: omitToolsFor (3L, cost 0.5, gain 1.00)\n  from repl.js:564-566\n  to   lib/agent/edit-check.js (existing)\n\nLifted along: none\n\nImports touched: isCommentOnly
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 15"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "omitToolsFor" "lib/agent/edit-check.js"; then
    warn "rolling back step 15..."
    restore_backup "$SRC_FILE" 15 || true
    restore_backup "lib/agent/edit-check.js" 15 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 15 (omitToolsFor); aborted"
  fi
  STEP_DONE=15
  save_state
fi

# ---- step 16/117: withAvailability (cost=0.5 | dest=gateway/availability (ex) | no closures | 5L, gain=0.33) ----
if [[ "${STEP_DONE:-0}" -lt 16 ]]; then
  log "Step 16/117: withAvailability -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 16
  backup_file "lib/gateway/availability.js" 16 || true
  bun ./tools/move-function.js "repl.js" "withAvailability" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: withAvailability  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: withAvailability (5L, cost 0.5, gain 0.33)\n  from repl.js:3530-3534\n  to   lib/gateway/availability.js (existing)\n\nLifted along: none\n\nImports touched: loadAvailability\nTop-level deps: gatewayRef, availability
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 16"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "withAvailability" "lib/gateway/availability.js"; then
    warn "rolling back step 16..."
    restore_backup "$SRC_FILE" 16 || true
    restore_backup "lib/gateway/availability.js" 16 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 16 (withAvailability); aborted"
  fi
  STEP_DONE=16
  save_state
fi

# ---- step 17/117: quotaNote (cost=0.5 | dest=gateway/availability (ex) | no closures | 4L, gain=0.44) ----
if [[ "${STEP_DONE:-0}" -lt 17 ]]; then
  log "Step 17/117: quotaNote -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 17
  backup_file "lib/gateway/availability.js" 17 || true
  bun ./tools/move-function.js "repl.js" "quotaNote" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: quotaNote  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: quotaNote (4L, cost 0.5, gain 0.44)\n  from repl.js:4617-4620\n  to   lib/gateway/availability.js (existing)\n\nLifted along: none\n\nImports touched: tightestLimit\nTop-level deps: availability
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 17"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "quotaNote" "lib/gateway/availability.js"; then
    warn "rolling back step 17..."
    restore_backup "$SRC_FILE" 17 || true
    restore_backup "lib/gateway/availability.js" 17 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 17 (quotaNote); aborted"
  fi
  STEP_DONE=17
  save_state
fi

# ---- step 18/117: picks (cost=0.5 | dest=gateway/availability (ex) | bias: caller majority (2/2) [showLikelyRoutes,text] | closures: pool->state, limit->state | 6L, gain=0.06) ----
#   - pool: state (not in scope at all call sites -> export as state)
#   - limit: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 18 ]]; then
  log "Step 18/117: picks -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 18
  backup_file "lib/gateway/availability.js" 18 || true
  bun ./tools/move-function.js "repl.js" "picks" --lift-state="picks:pool,limit" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: picks  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: picks (6L, cost 0.5, gain 0.06)\n  from repl.js:4811-4816\n  to   lib/gateway/availability.js (existing)\n\nLifted along:\n  - pool (state): not in scope at all call sites -> export as state\n  - limit (state): not in scope at all call sites -> export as state\n\nImports touched: sortByRating\nTop-level deps: inKeyScope, exploration
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 18"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "picks" "lib/gateway/availability.js"; then
    warn "rolling back step 18..."
    restore_backup "$SRC_FILE" 18 || true
    restore_backup "lib/gateway/availability.js" 18 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 18 (picks); aborted"
  fi
  STEP_DONE=18
  save_state
fi

# ---- step 19/117: approveWrite (cost=1.8 | dest=look (ex) | closures: opts->arg, approve->state | 6L, gain=0.06) ----
#   - opts: arg (read-only closure available at call sites -> clean parameter)
#   - approve: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 19 ]]; then
  log "Step 19/117: approveWrite -> look (ex)"
  backup_file "$SRC_FILE" 19
  backup_file "lib/look.js" 19 || true
  bun ./tools/move-function.js "repl.js" "approveWrite" --lift-arg="approveWrite:opts" --lift-state="approveWrite:approve" --move
  git add -- "$SRC_FILE" "lib/look.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: approveWrite  repl.js -> look (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: approveWrite (6L, cost 1.8, gain 0.06)\n  from repl.js:5531-5536\n  to   lib/look.js (existing)\n\nLifted along:\n  - opts (arg): read-only closure available at call sites -> clean parameter\n  - approve (state): not in scope at all call sites -> export as state\n\nImports touched: numberedDiff, loadFile\nTop-level deps: tui, underRoot
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 19"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "approveWrite" "lib/look.js"; then
    warn "rolling back step 19..."
    restore_backup "$SRC_FILE" 19 || true
    restore_backup "lib/look.js" 19 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 19 (approveWrite); aborted"
  fi
  STEP_DONE=19
  save_state
fi

# ---- step 20/117: waitUntil (cost=4.8 | dest=agent/loop-control (ex) | bias: caller majority (2/2) [chatRound] | no closures | 13L, gain=2.00) ----
if [[ "${STEP_DONE:-0}" -lt 20 ]]; then
  log "Step 20/117: waitUntil -> agent/loop-control (ex)"
  backup_file "$SRC_FILE" 20
  backup_file "lib/agent/loop-control.js" 20 || true
  bun ./tools/move-function.js "repl.js" "waitUntil" --move
  git add -- "$SRC_FILE" "lib/agent/loop-control.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: waitUntil  repl.js -> agent/loop-control (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: waitUntil (13L, cost 4.8, gain 2.00)\n  from repl.js:1671-1683\n  to   lib/agent/loop-control.js (existing)\n\nLifted along: none\n\nImports touched: clearTimeout, setTimeout
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 20"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "waitUntil" "lib/agent/loop-control.js"; then
    warn "rolling back step 20..."
    restore_backup "$SRC_FILE" 20 || true
    restore_backup "lib/agent/loop-control.js" 20 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 20 (waitUntil); aborted"
  fi
  STEP_DONE=20
  save_state
fi

# ---- step 21/117: providerText (cost=4.8 | dest=gateway/availability (ex) | bias: caller majority (2/2) [getFilteredModelsNow,statusLinesNow] | no closures | 5L, gain=10.00) ----
if [[ "${STEP_DONE:-0}" -lt 21 ]]; then
  log "Step 21/117: providerText -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 21
  backup_file "lib/gateway/availability.js" 21 || true
  bun ./tools/move-function.js "repl.js" "providerText" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: providerText  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: providerText (5L, cost 4.8, gain 10.00)\n  from repl.js:3537-3541\n  to   lib/gateway/availability.js (existing)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 21"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "providerText" "lib/gateway/availability.js"; then
    warn "rolling back step 21..."
    restore_backup "$SRC_FILE" 21 || true
    restore_backup "lib/gateway/availability.js" 21 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 21 (providerText); aborted"
  fi
  STEP_DONE=21
  save_state
fi

# ---- step 22/117: isUpstreamFailure (cost=5.3 | dest=agent/tool-requests (ex) | bias: caller majority (2/3) [runLineNow] | no closures | 3L, gain=6.00) ----
if [[ "${STEP_DONE:-0}" -lt 22 ]]; then
  log "Step 22/117: isUpstreamFailure -> agent/tool-requests (ex)"
  backup_file "$SRC_FILE" 22
  backup_file "lib/agent/tool-requests.js" 22 || true
  bun ./tools/move-function.js "repl.js" "isUpstreamFailure" --move
  git add -- "$SRC_FILE" "lib/agent/tool-requests.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: isUpstreamFailure  repl.js -> agent/tool-requests (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: isUpstreamFailure (3L, cost 5.3, gain 6.00)\n  from repl.js:3638-3640\n  to   lib/agent/tool-requests.js (existing)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 22"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "isUpstreamFailure" "lib/agent/tool-requests.js"; then
    warn "rolling back step 22..."
    restore_backup "$SRC_FILE" 22 || true
    restore_backup "lib/agent/tool-requests.js" 22 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 22 (isUpstreamFailure); aborted"
  fi
  STEP_DONE=22
  save_state
fi

# ---- step 23/117: refreshExplored (cost=6.0 | dest=gateway/model-status (ex) | closures: gateway->state, agent->state, explored->state | 17L, gain=0.50) ----
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - agent: state (not in scope at all call sites -> export as state)
#   - explored: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 23 ]]; then
  log "Step 23/117: refreshExplored -> gateway/model-status (ex)"
  backup_file "$SRC_FILE" 23
  backup_file "lib/gateway/model-status.js" 23 || true
  bun ./tools/move-function.js "repl.js" "refreshExplored" --lift-state="refreshExplored:gateway,agent,explored" --move
  git add -- "$SRC_FILE" "lib/gateway/model-status.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: refreshExplored  repl.js -> gateway/model-status (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: refreshExplored (17L, cost 6.0, gain 0.50)\n  from repl.js:4412-4428\n  to   lib/gateway/model-status.js (existing)\n\nLifted along:\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - agent (state): not in scope at all call sites -> export as state\n  - explored (state): not in scope at all call sites -> export as state\n\nImports touched: runCommand\nTop-level deps: exploration
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 23"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "refreshExplored" "lib/gateway/model-status.js"; then
    warn "rolling back step 23..."
    restore_backup "$SRC_FILE" 23 || true
    restore_backup "lib/gateway/model-status.js" 23 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 23 (refreshExplored); aborted"
  fi
  STEP_DONE=23
  save_state
fi

# ---- step 24/117: compactTable (cost=6.5 | dest=+tui/compact-table.js | no closures | 18L, gain=18.00) ----
if [[ "${STEP_DONE:-0}" -lt 24 ]]; then
  log "Step 24/117: compactTable -> +tui/compact-table.js"
  backup_file "$SRC_FILE" 24
  backup_file "lib/tui/compact-table.js" 24 || true
  bun ./tools/move-function.js "repl.js" "compactTable" --move
  git add -- "$SRC_FILE" "lib/tui/compact-table.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: compactTable  repl.js -> +tui/compact-table.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: compactTable (18L, cost 6.5, gain 18.00)\n  from repl.js:3727-3744\n  to   lib/tui/compact-table.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 24"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "compactTable" "lib/tui/compact-table.js"; then
    warn "rolling back step 24..."
    restore_backup "$SRC_FILE" 24 || true
    restore_backup "lib/tui/compact-table.js" 24 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 24 (compactTable); aborted"
  fi
  STEP_DONE=24
  save_state
fi

# ---- step 25/117: wrapTask (cost=7.0 | dest=+tui/wrap-task.js | no closures | 14L, gain=28.00) ----
if [[ "${STEP_DONE:-0}" -lt 25 ]]; then
  log "Step 25/117: wrapTask -> +tui/wrap-task.js"
  backup_file "$SRC_FILE" 25
  backup_file "lib/tui/wrap-task.js" 25 || true
  bun ./tools/move-function.js "repl.js" "wrapTask" --move
  git add -- "$SRC_FILE" "lib/tui/wrap-task.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: wrapTask  repl.js -> +tui/wrap-task.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: wrapTask (14L, cost 7.0, gain 28.00)\n  from repl.js:1189-1202\n  to   lib/tui/wrap-task.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 25"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "wrapTask" "lib/tui/wrap-task.js"; then
    warn "rolling back step 25..."
    restore_backup "$SRC_FILE" 25 || true
    restore_backup "lib/tui/wrap-task.js" 25 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 25 (wrapTask); aborted"
  fi
  STEP_DONE=25
  save_state
fi

# ---- step 26/117: renderExport (cost=7.3 | dest=+clients/render-export.js | no closures | 13L, gain=26.00) ----
if [[ "${STEP_DONE:-0}" -lt 26 ]]; then
  log "Step 26/117: renderExport -> +clients/render-export.js"
  backup_file "$SRC_FILE" 26
  backup_file "lib/clients/render-export.js" 26 || true
  bun ./tools/move-function.js "repl.js" "renderExport" --move
  git add -- "$SRC_FILE" "lib/clients/render-export.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: renderExport  repl.js -> +clients/render-export.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: renderExport (13L, cost 7.3, gain 26.00)\n  from repl.js:3164-3176\n  to   lib/clients/render-export.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 26"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "renderExport" "lib/clients/render-export.js"; then
    warn "rolling back step 26..."
    restore_backup "$SRC_FILE" 26 || true
    restore_backup "lib/clients/render-export.js" 26 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 26 (renderExport); aborted"
  fi
  STEP_DONE=26
  save_state
fi

# ---- step 27/117: modelGlobRe (cost=7.3 | dest=+tui/model-glob-re.js | no closures | 13L, gain=26.00) ----
if [[ "${STEP_DONE:-0}" -lt 27 ]]; then
  log "Step 27/117: modelGlobRe -> +tui/model-glob-re.js"
  backup_file "$SRC_FILE" 27
  backup_file "lib/tui/model-glob-re.js" 27 || true
  bun ./tools/move-function.js "repl.js" "modelGlobRe" --move
  git add -- "$SRC_FILE" "lib/tui/model-glob-re.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: modelGlobRe  repl.js -> +tui/model-glob-re.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: modelGlobRe (13L, cost 7.3, gain 26.00)\n  from repl.js:3378-3390\n  to   lib/tui/model-glob-re.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 27"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "modelGlobRe" "lib/tui/model-glob-re.js"; then
    warn "rolling back step 27..."
    restore_backup "$SRC_FILE" 27 || true
    restore_backup "lib/tui/model-glob-re.js" 27 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 27 (modelGlobRe); aborted"
  fi
  STEP_DONE=27
  save_state
fi

# ---- step 28/117: tightestLimitModel (cost=8.3 | dest=+gateway/tightest-limit-model.js | no closures | 11L, gain=11.00) ----
if [[ "${STEP_DONE:-0}" -lt 28 ]]; then
  log "Step 28/117: tightestLimitModel -> +gateway/tightest-limit-model.js"
  backup_file "$SRC_FILE" 28
  backup_file "lib/gateway/tightest-limit-model.js" 28 || true
  bun ./tools/move-function.js "repl.js" "tightestLimitModel" --move
  git add -- "$SRC_FILE" "lib/gateway/tightest-limit-model.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: tightestLimitModel  repl.js -> +gateway/tightest-limit-model.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: tightestLimitModel (11L, cost 8.3, gain 11.00)\n  from repl.js:1318-1328\n  to   lib/gateway/tightest-limit-model.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 28"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "tightestLimitModel" "lib/gateway/tightest-limit-model.js"; then
    warn "rolling back step 28..."
    restore_backup "$SRC_FILE" 28 || true
    restore_backup "lib/gateway/tightest-limit-model.js" 28 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 28 (tightestLimitModel); aborted"
  fi
  STEP_DONE=28
  save_state
fi

# ---- step 29/117: deliverBackground (cost=8.3 | dest=agent/loop-control (ex) | bias: caller majority (2/2) [runToolLoop] | no closures | 11L, gain=2.00) ----
if [[ "${STEP_DONE:-0}" -lt 29 ]]; then
  log "Step 29/117: deliverBackground -> agent/loop-control (ex)"
  backup_file "$SRC_FILE" 29
  backup_file "lib/agent/loop-control.js" 29 || true
  bun ./tools/move-function.js "repl.js" "deliverBackground" --move
  git add -- "$SRC_FILE" "lib/agent/loop-control.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: deliverBackground  repl.js -> agent/loop-control (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: deliverBackground (11L, cost 8.3, gain 2.00)\n  from repl.js:2456-2466\n  to   lib/agent/loop-control.js (existing)\n\nLifted along: none\n\nImports touched: note\nTop-level deps: bgAgents
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 29"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "deliverBackground" "lib/agent/loop-control.js"; then
    warn "rolling back step 29..."
    restore_backup "$SRC_FILE" 29 || true
    restore_backup "lib/agent/loop-control.js" 29 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 29 (deliverBackground); aborted"
  fi
  STEP_DONE=29
  save_state
fi

# ---- step 30/117: listWidth (cost=8.5 | dest=agent/tool-requests (ex) | bias: caller majority (2/2) [showModelList,runLineNow] | no closures | 10L, gain=1.78) ----
if [[ "${STEP_DONE:-0}" -lt 30 ]]; then
  log "Step 30/117: listWidth -> agent/tool-requests (ex)"
  backup_file "$SRC_FILE" 30
  backup_file "lib/agent/tool-requests.js" 30 || true
  bun ./tools/move-function.js "repl.js" "listWidth" --move
  git add -- "$SRC_FILE" "lib/agent/tool-requests.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: listWidth  repl.js -> agent/tool-requests (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: listWidth (10L, cost 8.5, gain 1.78)\n  from repl.js:3693-3702\n  to   lib/agent/tool-requests.js (existing)\n\nLifted along: none\n\nImports touched: ttyGetWinSize\nTop-level deps: tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 30"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "listWidth" "lib/agent/tool-requests.js"; then
    warn "rolling back step 30..."
    restore_backup "$SRC_FILE" 30 || true
    restore_backup "lib/agent/tool-requests.js" 30 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 30 (listWidth); aborted"
  fi
  STEP_DONE=30
  save_state
fi

# ---- step 31/117: thinkNote (cost=8.5 | dest=+tui/think-note.js | no closures | 8L, gain=16.00) ----
if [[ "${STEP_DONE:-0}" -lt 31 ]]; then
  log "Step 31/117: thinkNote -> +tui/think-note.js"
  backup_file "$SRC_FILE" 31
  backup_file "lib/tui/think-note.js" 31 || true
  bun ./tools/move-function.js "repl.js" "thinkNote" --move
  git add -- "$SRC_FILE" "lib/tui/think-note.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: thinkNote  repl.js -> +tui/think-note.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: thinkNote (8L, cost 8.5, gain 16.00)\n  from repl.js:3986-3993\n  to   lib/tui/think-note.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 31"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "thinkNote" "lib/tui/think-note.js"; then
    warn "rolling back step 31..."
    restore_backup "$SRC_FILE" 31 || true
    restore_backup "lib/tui/think-note.js" 31 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 31 (thinkNote); aborted"
  fi
  STEP_DONE=31
  save_state
fi

# ---- step 32/117: callText (cost=8.8 | dest=+tui/call-text.js | no closures | 18L, gain=5.67) ----
if [[ "${STEP_DONE:-0}" -lt 32 ]]; then
  log "Step 32/117: callText -> +tui/call-text.js"
  backup_file "$SRC_FILE" 32
  backup_file "lib/tui/call-text.js" 32 || true
  bun ./tools/move-function.js "repl.js" "callText" --move
  git add -- "$SRC_FILE" "lib/tui/call-text.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: callText  repl.js -> +tui/call-text.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: callText (18L, cost 8.8, gain 5.67)\n  from repl.js:1608-1625\n  to   lib/tui/call-text.js (new)\n\nLifted along: none\n\nImports touched: colorJson
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 32"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "callText" "lib/tui/call-text.js"; then
    warn "rolling back step 32..."
    restore_backup "$SRC_FILE" 32 || true
    restore_backup "lib/tui/call-text.js" 32 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 32 (callText); aborted"
  fi
  STEP_DONE=32
  save_state
fi

# ---- step 33/117: resolveDir (cost=9.0 | dest=agent/tool-requests (ex) | bias: caller majority (2/2) [runLineNow] | no closures | 15L, gain=2.00) ----
if [[ "${STEP_DONE:-0}" -lt 33 ]]; then
  log "Step 33/117: resolveDir -> agent/tool-requests (ex)"
  backup_file "$SRC_FILE" 33
  backup_file "lib/agent/tool-requests.js" 33 || true
  bun ./tools/move-function.js "repl.js" "resolveDir" --move
  git add -- "$SRC_FILE" "lib/agent/tool-requests.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: resolveDir  repl.js -> agent/tool-requests (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: resolveDir (15L, cost 9.0, gain 2.00)\n  from repl.js:569-583\n  to   lib/agent/tool-requests.js (existing)\n\nLifted along: none\n\nImports touched: expandHome, unquote, getcwd
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 33"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "resolveDir" "lib/agent/tool-requests.js"; then
    warn "rolling back step 33..."
    restore_backup "$SRC_FILE" 33 || true
    restore_backup "lib/agent/tool-requests.js" 33 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 33 (resolveDir); aborted"
  fi
  STEP_DONE=33
  save_state
fi

# ---- step 34/117: mitigateDeadKeys (cost=9.0 | dest=gateway/proxy-probe (ex) | closures: opts->state, gateway->state, loadProxy->state | 17L, gain=0.38) ----
#   - opts: state (not in scope at all call sites -> export as state)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - loadProxy: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 34 ]]; then
  log "Step 34/117: mitigateDeadKeys -> gateway/proxy-probe (ex)"
  backup_file "$SRC_FILE" 34
  backup_file "lib/gateway/proxy-probe.js" 34 || true
  bun ./tools/move-function.js "repl.js" "mitigateDeadKeys" --lift-state="mitigateDeadKeys:opts,gateway,loadProxy" --move
  git add -- "$SRC_FILE" "lib/gateway/proxy-probe.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: mitigateDeadKeys  repl.js -> gateway/proxy-probe (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: mitigateDeadKeys (17L, cost 9.0, gain 0.38)\n  from repl.js:4598-4614\n  to   lib/gateway/proxy-probe.js (existing)\n\nLifted along:\n  - opts (state): not in scope at all call sites -> export as state\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - loadProxy (state): not in scope at all call sites -> export as state\n\nImports touched: setKeyProxy, clearCooldowns, emit\nTop-level deps: proxyInfo
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 34"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "mitigateDeadKeys" "lib/gateway/proxy-probe.js"; then
    warn "rolling back step 34..."
    restore_backup "$SRC_FILE" 34 || true
    restore_backup "lib/gateway/proxy-probe.js" 34 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 34 (mitigateDeadKeys); aborted"
  fi
  STEP_DONE=34
  save_state
fi

# ---- step 35/117: rollbackTurn (cost=9.0 | dest=+failover/rollback-turn.js | no closures | 4L, gain=8.00) ----
if [[ "${STEP_DONE:-0}" -lt 35 ]]; then
  log "Step 35/117: rollbackTurn -> +failover/rollback-turn.js"
  backup_file "$SRC_FILE" 35
  backup_file "lib/failover/rollback-turn.js" 35 || true
  bun ./tools/move-function.js "repl.js" "rollbackTurn" --move
  git add -- "$SRC_FILE" "lib/failover/rollback-turn.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: rollbackTurn  repl.js -> +failover/rollback-turn.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: rollbackTurn (4L, cost 9.0, gain 8.00)\n  from repl.js:902-905\n  to   lib/failover/rollback-turn.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 35"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "rollbackTurn" "lib/failover/rollback-turn.js"; then
    warn "rolling back step 35..."
    restore_backup "$SRC_FILE" 35 || true
    restore_backup "lib/failover/rollback-turn.js" 35 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 35 (rollbackTurn); aborted"
  fi
  STEP_DONE=35
  save_state
fi

# ---- step 36/117: isModelGlob (cost=9.3 | dest=+gateway/is-model-glob.js | no closures | 3L, gain=6.00) ----
if [[ "${STEP_DONE:-0}" -lt 36 ]]; then
  log "Step 36/117: isModelGlob -> +gateway/is-model-glob.js"
  backup_file "$SRC_FILE" 36
  backup_file "lib/gateway/is-model-glob.js" 36 || true
  bun ./tools/move-function.js "repl.js" "isModelGlob" --move
  git add -- "$SRC_FILE" "lib/gateway/is-model-glob.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: isModelGlob  repl.js -> +gateway/is-model-glob.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: isModelGlob (3L, cost 9.3, gain 6.00)\n  from repl.js:3372-3374\n  to   lib/gateway/is-model-glob.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 36"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "isModelGlob" "lib/gateway/is-model-glob.js"; then
    warn "rolling back step 36..."
    restore_backup "$SRC_FILE" 36 || true
    restore_backup "lib/gateway/is-model-glob.js" 36 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 36 (isModelGlob); aborted"
  fi
  STEP_DONE=36
  save_state
fi

# ---- step 37/117: isExhaustedError (cost=9.3 | dest=+agent/is-exhausted-error.js | no closures | 3L, gain=6.00) ----
if [[ "${STEP_DONE:-0}" -lt 37 ]]; then
  log "Step 37/117: isExhaustedError -> +agent/is-exhausted-error.js"
  backup_file "$SRC_FILE" 37
  backup_file "lib/agent/is-exhausted-error.js" 37 || true
  bun ./tools/move-function.js "repl.js" "isExhaustedError" --move
  git add -- "$SRC_FILE" "lib/agent/is-exhausted-error.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: isExhaustedError  repl.js -> +agent/is-exhausted-error.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: isExhaustedError (3L, cost 9.3, gain 6.00)\n  from repl.js:3633-3635\n  to   lib/agent/is-exhausted-error.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 37"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "isExhaustedError" "lib/agent/is-exhausted-error.js"; then
    warn "rolling back step 37..."
    restore_backup "$SRC_FILE" 37 || true
    restore_backup "lib/agent/is-exhausted-error.js" 37 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 37 (isExhaustedError); aborted"
  fi
  STEP_DONE=37
  save_state
fi

# ---- step 38/117: exhaustedPlatforms (cost=0.5 | dest=gateway/ip-fix (ex) | no closures | 5L, gain=0.80) ----
#   deps (moved earlier in this plan): isExhaustedError
if [[ "${STEP_DONE:-0}" -lt 38 ]]; then
  log "Step 38/117: exhaustedPlatforms -> gateway/ip-fix (ex)"
  backup_file "$SRC_FILE" 38
  backup_file "lib/gateway/ip-fix.js" 38 || true
  bun ./tools/move-function.js "repl.js" "exhaustedPlatforms" --move
  git add -- "$SRC_FILE" "lib/gateway/ip-fix.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: exhaustedPlatforms  repl.js -> gateway/ip-fix (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: exhaustedPlatforms (5L, cost 0.5, gain 0.80)\n  from repl.js:3642-3646\n  to   lib/gateway/ip-fix.js (existing)\n\nLifted along: none\nTop-level deps: isExhaustedError
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 38"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "exhaustedPlatforms" "lib/gateway/ip-fix.js"; then
    warn "rolling back step 38..."
    restore_backup "$SRC_FILE" 38 || true
    restore_backup "lib/gateway/ip-fix.js" 38 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 38 (exhaustedPlatforms); aborted"
  fi
  STEP_DONE=38
  save_state
fi

# ---- step 39/117: parentPid (cost=9.8 | dest=+tui/parent-pid.js | no closures | 10L, gain=4.50) ----
if [[ "${STEP_DONE:-0}" -lt 39 ]]; then
  log "Step 39/117: parentPid -> +tui/parent-pid.js"
  backup_file "$SRC_FILE" 39
  backup_file "lib/tui/parent-pid.js" 39 || true
  bun ./tools/move-function.js "repl.js" "parentPid" --move
  git add -- "$SRC_FILE" "lib/tui/parent-pid.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: parentPid  repl.js -> +tui/parent-pid.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: parentPid (10L, cost 9.8, gain 4.50)\n  from repl.js:2376-2385\n  to   lib/tui/parent-pid.js (new)\n\nLifted along: none\n\nImports touched: fopen
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 39"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "parentPid" "lib/tui/parent-pid.js"; then
    warn "rolling back step 39..."
    restore_backup "$SRC_FILE" 39 || true
    restore_backup "lib/tui/parent-pid.js" 39 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 39 (parentPid); aborted"
  fi
  STEP_DONE=39
  save_state
fi

# ---- step 40/117: totalChars (cost=9.8 | dest=+tui/total-chars.js | no closures | 3L, gain=6.00) ----
if [[ "${STEP_DONE:-0}" -lt 40 ]]; then
  log "Step 40/117: totalChars -> +tui/total-chars.js"
  backup_file "$SRC_FILE" 40
  backup_file "lib/tui/total-chars.js" 40 || true
  bun ./tools/move-function.js "repl.js" "totalChars" --move
  git add -- "$SRC_FILE" "lib/tui/total-chars.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: totalChars  repl.js -> +tui/total-chars.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: totalChars (3L, cost 9.8, gain 6.00)\n  from repl.js:3193-3195\n  to   lib/tui/total-chars.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 40"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "totalChars" "lib/tui/total-chars.js"; then
    warn "rolling back step 40..."
    restore_backup "$SRC_FILE" 40 || true
    restore_backup "lib/tui/total-chars.js" 40 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 40 (totalChars); aborted"
  fi
  STEP_DONE=40
  save_state
fi

# ---- step 41/117: pickClipboardTool (cost=10.0 | dest=+agent/pick-clipboard-tool.js | no closures | 9L, gain=4.00) ----
if [[ "${STEP_DONE:-0}" -lt 41 ]]; then
  log "Step 41/117: pickClipboardTool -> +agent/pick-clipboard-tool.js"
  backup_file "$SRC_FILE" 41
  backup_file "lib/agent/pick-clipboard-tool.js" 41 || true
  bun ./tools/move-function.js "repl.js" "pickClipboardTool" --move
  git add -- "$SRC_FILE" "lib/agent/pick-clipboard-tool.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: pickClipboardTool  repl.js -> +agent/pick-clipboard-tool.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: pickClipboardTool (9L, cost 10.0, gain 4.00)\n  from repl.js:3183-3191\n  to   lib/agent/pick-clipboard-tool.js (new)\n\nLifted along: none\n\nImports touched: popen
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 41"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "pickClipboardTool" "lib/agent/pick-clipboard-tool.js"; then
    warn "rolling back step 41..."
    restore_backup "$SRC_FILE" 41 || true
    restore_backup "lib/agent/pick-clipboard-tool.js" 41 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 41 (pickClipboardTool); aborted"
  fi
  STEP_DONE=41
  save_state
fi

# ---- step 42/117: retryMs (cost=10.0 | dest=+failover/retry-ms.js | no closures | 4L, gain=4.00) ----
if [[ "${STEP_DONE:-0}" -lt 42 ]]; then
  log "Step 42/117: retryMs -> +failover/retry-ms.js"
  backup_file "$SRC_FILE" 42
  backup_file "lib/failover/retry-ms.js" 42 || true
  bun ./tools/move-function.js "repl.js" "retryMs" --move
  git add -- "$SRC_FILE" "lib/failover/retry-ms.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: retryMs  repl.js -> +failover/retry-ms.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: retryMs (4L, cost 10.0, gain 4.00)\n  from repl.js:3626-3629\n  to   lib/failover/retry-ms.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 42"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "retryMs" "lib/failover/retry-ms.js"; then
    warn "rolling back step 42..."
    restore_backup "$SRC_FILE" 42 || true
    restore_backup "lib/failover/retry-ms.js" 42 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 42 (retryMs); aborted"
  fi
  STEP_DONE=42
  save_state
fi

# ---- step 43/117: prepareRestart (cost=10.5 | dest=+tui/prepare-restart.js | no closures | 73L, gain=5.44) ----
if [[ "${STEP_DONE:-0}" -lt 43 ]]; then
  log "Step 43/117: prepareRestart -> +tui/prepare-restart.js"
  backup_file "$SRC_FILE" 43
  backup_file "lib/tui/prepare-restart.js" 43 || true
  bun ./tools/move-function.js "repl.js" "prepareRestart" --move
  git add -- "$SRC_FILE" "lib/tui/prepare-restart.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: prepareRestart  repl.js -> +tui/prepare-restart.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: prepareRestart (73L, cost 10.5, gain 5.44)\n  from repl.js:2260-2332\n  to   lib/tui/prepare-restart.js (new)\n\nLifted along: none\n\nImports touched: runCommand, getenv, fopen\nTop-level deps: harness, skippedModels
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 43"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "prepareRestart" "lib/tui/prepare-restart.js"; then
    warn "rolling back step 43..."
    restore_backup "$SRC_FILE" 43 || true
    restore_backup "lib/tui/prepare-restart.js" 43 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 43 (prepareRestart); aborted"
  fi
  STEP_DONE=43
  save_state
fi

# ---- step 44/117: phaseTextBase (cost=10.5 | dest=+clients/phase-text-base.js | no closures | 29L, gain=3.71) ----
if [[ "${STEP_DONE:-0}" -lt 44 ]]; then
  log "Step 44/117: phaseTextBase -> +clients/phase-text-base.js"
  backup_file "$SRC_FILE" 44
  backup_file "lib/clients/phase-text-base.js" 44 || true
  bun ./tools/move-function.js "repl.js" "phaseTextBase" --move
  git add -- "$SRC_FILE" "lib/clients/phase-text-base.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: phaseTextBase  repl.js -> +clients/phase-text-base.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: phaseTextBase (29L, cost 10.5, gain 3.71)\n  from repl.js:741-769\n  to   lib/clients/phase-text-base.js (new)\n\nLifted along: none\nTop-level deps: phase, fmtBytes, proxyInfo
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 44"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "phaseTextBase" "lib/clients/phase-text-base.js"; then
    warn "rolling back step 44..."
    restore_backup "$SRC_FILE" 44 || true
    restore_backup "lib/clients/phase-text-base.js" 44 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 44 (phaseTextBase); aborted"
  fi
  STEP_DONE=44
  save_state
fi

# ---- step 45/117: gitIgnoredTopLevel (cost=10.5 | dest=+tui/git-ignored-top-level.js | no closures | 11L, gain=3.33) ----
if [[ "${STEP_DONE:-0}" -lt 45 ]]; then
  log "Step 45/117: gitIgnoredTopLevel -> +tui/git-ignored-top-level.js"
  backup_file "$SRC_FILE" 45
  backup_file "lib/tui/git-ignored-top-level.js" 45 || true
  bun ./tools/move-function.js "repl.js" "gitIgnoredTopLevel" --move
  git add -- "$SRC_FILE" "lib/tui/git-ignored-top-level.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: gitIgnoredTopLevel  repl.js -> +tui/git-ignored-top-level.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: gitIgnoredTopLevel (11L, cost 10.5, gain 3.33)\n  from repl.js:3097-3107\n  to   lib/tui/git-ignored-top-level.js (new)\n\nLifted along: none\n\nImports touched: runCommand
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 45"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "gitIgnoredTopLevel" "lib/tui/git-ignored-top-level.js"; then
    warn "rolling back step 45..."
    restore_backup "$SRC_FILE" 45 || true
    restore_backup "lib/tui/git-ignored-top-level.js" 45 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 45 (gitIgnoredTopLevel); aborted"
  fi
  STEP_DONE=45
  save_state
fi

# ---- step 46/117: gatherProjectContext (cost=0.5 | dest=project/file-refs (ex) | no closures | 26L, gain=0.50) ----
#   deps (moved earlier in this plan): gitIgnoredTopLevel
if [[ "${STEP_DONE:-0}" -lt 46 ]]; then
  log "Step 46/117: gatherProjectContext -> project/file-refs (ex)"
  backup_file "$SRC_FILE" 46
  backup_file "lib/project/file-refs.js" 46 || true
  bun ./tools/move-function.js "repl.js" "gatherProjectContext" --move
  git add -- "$SRC_FILE" "lib/project/file-refs.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: gatherProjectContext  repl.js -> project/file-refs (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: gatherProjectContext (26L, cost 0.5, gain 0.50)\n  from repl.js:3133-3158\n  to   lib/project/file-refs.js (existing)\n\nLifted along: none\n\nImports touched: readdir, SKIP_DIRS, fileMode, S_IFDIR, SOURCE_EXT, toRelativePath, loadFile\nTop-level deps: gitIgnoredTopLevel
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 46"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "gatherProjectContext" "lib/project/file-refs.js"; then
    warn "rolling back step 46..."
    restore_backup "$SRC_FILE" 46 || true
    restore_backup "lib/project/file-refs.js" 46 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 46 (gatherProjectContext); aborted"
  fi
  STEP_DONE=46
  save_state
fi

# ---- step 47/117: isQuickJsProject (cost=10.5 | dest=+tui/is-quick-js-project.js | no closures | 7L, gain=3.00) ----
if [[ "${STEP_DONE:-0}" -lt 47 ]]; then
  log "Step 47/117: isQuickJsProject -> +tui/is-quick-js-project.js"
  backup_file "$SRC_FILE" 47
  backup_file "lib/tui/is-quick-js-project.js" 47 || true
  bun ./tools/move-function.js "repl.js" "isQuickJsProject" --move
  git add -- "$SRC_FILE" "lib/tui/is-quick-js-project.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: isQuickJsProject  repl.js -> +tui/is-quick-js-project.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: isQuickJsProject (7L, cost 10.5, gain 3.00)\n  from repl.js:586-592\n  to   lib/tui/is-quick-js-project.js (new)\n\nLifted along: none\n\nImports touched: loadFile
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 47"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "isQuickJsProject" "lib/tui/is-quick-js-project.js"; then
    warn "rolling back step 47..."
    restore_backup "$SRC_FILE" 47 || true
    restore_backup "lib/tui/is-quick-js-project.js" 47 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 47 (isQuickJsProject); aborted"
  fi
  STEP_DONE=47
  save_state
fi

# ---- step 48/117: ollamaModels (cost=10.8 | dest=+gateway/ollama-models.js | no closures | 8L, gain=2.80) ----
if [[ "${STEP_DONE:-0}" -lt 48 ]]; then
  log "Step 48/117: ollamaModels -> +gateway/ollama-models.js"
  backup_file "$SRC_FILE" 48
  backup_file "lib/gateway/ollama-models.js" 48 || true
  bun ./tools/move-function.js "repl.js" "ollamaModels" --move
  git add -- "$SRC_FILE" "lib/gateway/ollama-models.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: ollamaModels  repl.js -> +gateway/ollama-models.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: ollamaModels (8L, cost 10.8, gain 2.80)\n  from repl.js:3279-3286\n  to   lib/gateway/ollama-models.js (new)\n\nLifted along: none\n\nImports touched: popen
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 48"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "ollamaModels" "lib/gateway/ollama-models.js"; then
    warn "rolling back step 48..."
    restore_backup "$SRC_FILE" 48 || true
    restore_backup "lib/gateway/ollama-models.js" 48 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 48 (ollamaModels); aborted"
  fi
  STEP_DONE=48
  save_state
fi

# ---- step 49/117: catalogId (cost=11.5 | dest=+gateway/catalog-id.js | no closures | 5L, gain=1.60) ----
if [[ "${STEP_DONE:-0}" -lt 49 ]]; then
  log "Step 49/117: catalogId -> +gateway/catalog-id.js"
  backup_file "$SRC_FILE" 49
  backup_file "lib/gateway/catalog-id.js" 49 || true
  bun ./tools/move-function.js "repl.js" "catalogId" --move
  git add -- "$SRC_FILE" "lib/gateway/catalog-id.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: catalogId  repl.js -> +gateway/catalog-id.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: catalogId (5L, cost 11.5, gain 1.60)\n  from repl.js:3427-3431\n  to   lib/gateway/catalog-id.js (new)\n\nLifted along: none\nTop-level deps: gatewayRef
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 49"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "catalogId" "lib/gateway/catalog-id.js"; then
    warn "rolling back step 49..."
    restore_backup "$SRC_FILE" 49 || true
    restore_backup "lib/gateway/catalog-id.js" 49 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 49 (catalogId); aborted"
  fi
  STEP_DONE=49
  save_state
fi

# ---- step 50/117: startSpinner (cost=11.5 | dest=+tui/start-spinner.js | no closures | 3L, gain=1.00) ----
if [[ "${STEP_DONE:-0}" -lt 50 ]]; then
  log "Step 50/117: startSpinner -> +tui/start-spinner.js"
  backup_file "$SRC_FILE" 50
  backup_file "lib/tui/start-spinner.js" 50 || true
  bun ./tools/move-function.js "repl.js" "startSpinner" --move
  git add -- "$SRC_FILE" "lib/tui/start-spinner.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: startSpinner  repl.js -> +tui/start-spinner.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: startSpinner (3L, cost 11.5, gain 1.00)\n  from repl.js:698-700\n  to   lib/tui/start-spinner.js (new)\n\nLifted along: none\nTop-level deps: spinners
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 50"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "startSpinner" "lib/tui/start-spinner.js"; then
    warn "rolling back step 50..."
    restore_backup "$SRC_FILE" 50 || true
    restore_backup "lib/tui/start-spinner.js" 50 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 50 (startSpinner); aborted"
  fi
  STEP_DONE=50
  save_state
fi

# ---- step 51/117: inKind (cost=11.5 | dest=+tui/in-kind.js | no closures | 3L, gain=1.00) ----
if [[ "${STEP_DONE:-0}" -lt 51 ]]; then
  log "Step 51/117: inKind -> +tui/in-kind.js"
  backup_file "$SRC_FILE" 51
  backup_file "lib/tui/in-kind.js" 51 || true
  bun ./tools/move-function.js "repl.js" "inKind" --move
  git add -- "$SRC_FILE" "lib/tui/in-kind.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: inKind  repl.js -> +tui/in-kind.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: inKind (3L, cost 11.5, gain 1.00)\n  from repl.js:1590-1592\n  to   lib/tui/in-kind.js (new)\n\nLifted along: none\nTop-level deps: tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 51"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "inKind" "lib/tui/in-kind.js"; then
    warn "rolling back step 51..."
    restore_backup "$SRC_FILE" 51 || true
    restore_backup "lib/tui/in-kind.js" 51 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 51 (inKind); aborted"
  fi
  STEP_DONE=51
  save_state
fi

# ---- step 52/117: SELF_NOTES (cost=11.5 | dest=+agent/self-notes.js | no closures | 3L, gain=1.00) ----
if [[ "${STEP_DONE:-0}" -lt 52 ]]; then
  log "Step 52/117: SELF_NOTES -> +agent/self-notes.js"
  backup_file "$SRC_FILE" 52
  backup_file "lib/agent/self-notes.js" 52 || true
  bun ./tools/move-function.js "repl.js" "SELF_NOTES" --move
  git add -- "$SRC_FILE" "lib/agent/self-notes.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: SELF_NOTES  repl.js -> +agent/self-notes.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: SELF_NOTES (3L, cost 11.5, gain 1.00)\n  from repl.js:2161-2163\n  to   lib/agent/self-notes.js (new)\n\nLifted along: none\nTop-level deps: harness
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 52"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "SELF_NOTES" "lib/agent/self-notes.js"; then
    warn "rolling back step 52..."
    restore_backup "$SRC_FILE" 52 || true
    restore_backup "lib/agent/self-notes.js" 52 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 52 (SELF_NOTES); aborted"
  fi
  STEP_DONE=52
  save_state
fi

# ---- step 53/117: routingLines (cost=11.8 | dest=agent/tool-requests (ex) | bias: caller majority (2/2) [paneLinesNow,statusPane] | no closures | 15L, gain=1.29) ----
if [[ "${STEP_DONE:-0}" -lt 53 ]]; then
  log "Step 53/117: routingLines -> agent/tool-requests (ex)"
  backup_file "$SRC_FILE" 53
  backup_file "lib/agent/tool-requests.js" 53 || true
  bun ./tools/move-function.js "repl.js" "routingLines" --move
  git add -- "$SRC_FILE" "lib/agent/tool-requests.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: routingLines  repl.js -> agent/tool-requests (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: routingLines (15L, cost 11.8, gain 1.29)\n  from repl.js:1241-1255\n  to   lib/agent/tool-requests.js (existing)\n\nLifted along: none\n\nImports touched: quotaMark\nTop-level deps: routeQueue, head, statsRef
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 53"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "routingLines" "lib/agent/tool-requests.js"; then
    warn "rolling back step 53..."
    restore_backup "$SRC_FILE" 53 || true
    restore_backup "lib/agent/tool-requests.js" 53 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 53 (routingLines); aborted"
  fi
  STEP_DONE=53
  save_state
fi

# ---- step 54/117: onPing (cost=11.8 | dest=+tui/on-ping.js | no closures | 6L, gain=1.67) ----
if [[ "${STEP_DONE:-0}" -lt 54 ]]; then
  log "Step 54/117: onPing -> +tui/on-ping.js"
  backup_file "$SRC_FILE" 54
  backup_file "lib/tui/on-ping.js" 54 || true
  bun ./tools/move-function.js "repl.js" "onPing" --move
  git add -- "$SRC_FILE" "lib/tui/on-ping.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: onPing  repl.js -> +tui/on-ping.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: onPing (6L, cost 11.8, gain 1.67)\n  from repl.js:7822-7827\n  to   lib/tui/on-ping.js (new)\n\nLifted along: none\n\nImports touched: note
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 54"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "onPing" "lib/tui/on-ping.js"; then
    warn "rolling back step 54..."
    restore_backup "$SRC_FILE" 54 || true
    restore_backup "lib/tui/on-ping.js" 54 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 54 (onPing); aborted"
  fi
  STEP_DONE=54
  save_state
fi

# ---- step 55/117: prepareSwitch (cost=12.3 | dest=+clients/prepare-switch.js | no closures | 20L, gain=2.62) ----
if [[ "${STEP_DONE:-0}" -lt 55 ]]; then
  log "Step 55/117: prepareSwitch -> +clients/prepare-switch.js"
  backup_file "$SRC_FILE" 55
  backup_file "lib/clients/prepare-switch.js" 55 || true
  bun ./tools/move-function.js "repl.js" "prepareSwitch" --move
  git add -- "$SRC_FILE" "lib/clients/prepare-switch.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: prepareSwitch  repl.js -> +clients/prepare-switch.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: prepareSwitch (20L, cost 12.3, gain 2.62)\n  from repl.js:2351-2370\n  to   lib/clients/prepare-switch.js (new)\n\nLifted along: none\n\nImports touched: getenv, getpid\nTop-level deps: harness
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 55"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "prepareSwitch" "lib/clients/prepare-switch.js"; then
    warn "rolling back step 55..."
    restore_backup "$SRC_FILE" 55 || true
    restore_backup "lib/clients/prepare-switch.js" 55 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 55 (prepareSwitch); aborted"
  fi
  STEP_DONE=55
  save_state
fi

# ---- step 56/117: findSourceTree (cost=12.3 | dest=+session/find-source-tree.js | no closures | 9L, gain=1.75) ----
if [[ "${STEP_DONE:-0}" -lt 56 ]]; then
  log "Step 56/117: findSourceTree -> +session/find-source-tree.js"
  backup_file "$SRC_FILE" 56
  backup_file "lib/session/find-source-tree.js" 56 || true
  bun ./tools/move-function.js "repl.js" "findSourceTree" --move
  git add -- "$SRC_FILE" "lib/session/find-source-tree.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: findSourceTree  repl.js -> +session/find-source-tree.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: findSourceTree (9L, cost 12.3, gain 1.75)\n  from repl.js:2072-2080\n  to   lib/session/find-source-tree.js (new)\n\nLifted along: none\n\nImports touched: realpath\nTop-level deps: isSourceTree
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 56"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "findSourceTree" "lib/session/find-source-tree.js"; then
    warn "rolling back step 56..."
    restore_backup "$SRC_FILE" 56 || true
    restore_backup "lib/session/find-source-tree.js" 56 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 56 (findSourceTree); aborted"
  fi
  STEP_DONE=56
  save_state
fi

# ---- step 57/117: backoff (cost=12.5 | dest=+tui/backoff.js | no closures | 10L, gain=1.78) ----
if [[ "${STEP_DONE:-0}" -lt 57 ]]; then
  log "Step 57/117: backoff -> +tui/backoff.js"
  backup_file "$SRC_FILE" 57
  backup_file "lib/tui/backoff.js" 57 || true
  bun ./tools/move-function.js "repl.js" "backoff" --move
  git add -- "$SRC_FILE" "lib/tui/backoff.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: backoff  repl.js -> +tui/backoff.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: backoff (10L, cost 12.5, gain 1.78)\n  from repl.js:1688-1697\n  to   lib/tui/backoff.js (new)\n\nLifted along: none\n\nImports touched: clearTimeout, setTimeout
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 57"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "backoff" "lib/tui/backoff.js"; then
    warn "rolling back step 57..."
    restore_backup "$SRC_FILE" 57 || true
    restore_backup "lib/tui/backoff.js" 57 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 57 (backoff); aborted"
  fi
  STEP_DONE=57
  save_state
fi

# ---- step 58/117: checkStop (cost=12.5 | dest=+agent/check-stop.js | no closures | 3L, gain=0.67) ----
if [[ "${STEP_DONE:-0}" -lt 58 ]]; then
  log "Step 58/117: checkStop -> +agent/check-stop.js"
  backup_file "$SRC_FILE" 58
  backup_file "lib/agent/check-stop.js" 58 || true
  bun ./tools/move-function.js "repl.js" "checkStop" --move
  git add -- "$SRC_FILE" "lib/agent/check-stop.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: checkStop  repl.js -> +agent/check-stop.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: checkStop (3L, cost 12.5, gain 0.67)\n  from repl.js:848-850\n  to   lib/agent/check-stop.js (new)\n\nLifted along: none\nTop-level deps: stopRequested
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 58"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "checkStop" "lib/agent/check-stop.js"; then
    warn "rolling back step 58..."
    restore_backup "$SRC_FILE" 58 || true
    restore_backup "lib/agent/check-stop.js" 58 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 58 (checkStop); aborted"
  fi
  STEP_DONE=58
  save_state
fi

# ---- step 59/117: ingestRun (cost=0.5 | dest=agent/ingest (ex) | no closures | 23L, gain=1.60) ----
#   deps (moved earlier in this plan): checkStop
if [[ "${STEP_DONE:-0}" -lt 59 ]]; then
  log "Step 59/117: ingestRun -> agent/ingest (ex)"
  backup_file "$SRC_FILE" 59
  backup_file "lib/agent/ingest.js" 59 || true
  bun ./tools/move-function.js "repl.js" "ingestRun" --move
  git add -- "$SRC_FILE" "lib/agent/ingest.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: ingestRun  repl.js -> agent/ingest (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: ingestRun (23L, cost 0.5, gain 1.60)\n  from repl.js:2396-2418\n  to   lib/agent/ingest.js (existing)\n\nLifted along: none\n\nImports touched: collectIngestFiles, ingestPrompt, foldNotes\nTop-level deps: checkStop, subAgentInfo
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 59"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "ingestRun" "lib/agent/ingest.js"; then
    warn "rolling back step 59..."
    restore_backup "$SRC_FILE" 59 || true
    restore_backup "lib/agent/ingest.js" 59 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 59 (ingestRun); aborted"
  fi
  STEP_DONE=59
  save_state
fi

# ---- step 60/117: getFilteredModelsNow (cost=0.5 | dest=gateway/availability (ex) | no closures | 51L, gain=3.00) ----
#   deps (moved earlier in this plan): providerText
#   ! dep stays in source: modelStrength (mover must keep/rewrite import)
if [[ "${STEP_DONE:-0}" -lt 60 ]]; then
  log "Step 60/117: getFilteredModelsNow -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 60
  backup_file "lib/gateway/availability.js" 60 || true
  bun ./tools/move-function.js "repl.js" "getFilteredModelsNow" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: getFilteredModelsNow  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: getFilteredModelsNow (51L, cost 0.5, gain 3.00)\n  from repl.js:3545-3595\n  to   lib/gateway/availability.js (existing)\n\nLifted along: none\n\nImports touched: rateOf\nTop-level deps: skippedModels, inKeyScope, modelStrength, providerText
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 60"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "getFilteredModelsNow" "lib/gateway/availability.js"; then
    warn "rolling back step 60..."
    restore_backup "$SRC_FILE" 60 || true
    restore_backup "lib/gateway/availability.js" 60 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 60 (getFilteredModelsNow); aborted"
  fi
  STEP_DONE=60
  save_state
fi

# ---- step 61/117: taskDir (cost=13.0 | dest=+tui/task-dir.js | no closures | 17L, gain=2.15) ----
if [[ "${STEP_DONE:-0}" -lt 61 ]]; then
  log "Step 61/117: taskDir -> +tui/task-dir.js"
  backup_file "$SRC_FILE" 61
  backup_file "lib/tui/task-dir.js" 61 || true
  bun ./tools/move-function.js "repl.js" "taskDir" --move
  git add -- "$SRC_FILE" "lib/tui/task-dir.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: taskDir  repl.js -> +tui/task-dir.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: taskDir (17L, cost 13.0, gain 2.15)\n  from repl.js:2526-2542\n  to   lib/tui/task-dir.js (new)\n\nLifted along: none\n\nImports touched: expandHome, fileMode, S_IFDIR
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 61"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "taskDir" "lib/tui/task-dir.js"; then
    warn "rolling back step 61..."
    restore_backup "$SRC_FILE" 61 || true
    restore_backup "lib/tui/task-dir.js" 61 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 61 (taskDir); aborted"
  fi
  STEP_DONE=61
  save_state
fi

# ---- step 62/117: editsHarness (cost=13.0 | dest=+agent/edits-harness.js | no closures | 6L, gain=1.00) ----
if [[ "${STEP_DONE:-0}" -lt 62 ]]; then
  log "Step 62/117: editsHarness -> +agent/edits-harness.js"
  backup_file "$SRC_FILE" 62
  backup_file "lib/agent/edits-harness.js" 62 || true
  bun ./tools/move-function.js "repl.js" "editsHarness" --move
  git add -- "$SRC_FILE" "lib/agent/edits-harness.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: editsHarness  repl.js -> +agent/edits-harness.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: editsHarness (6L, cost 13.0, gain 1.00)\n  from repl.js:2154-2159\n  to   lib/agent/edits-harness.js (new)\n\nLifted along: none\n\nImports touched: realpath\nTop-level deps: harness
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 62"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "editsHarness" "lib/agent/edits-harness.js"; then
    warn "rolling back step 62..."
    restore_backup "$SRC_FILE" 62 || true
    restore_backup "lib/agent/edits-harness.js" 62 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 62 (editsHarness); aborted"
  fi
  STEP_DONE=62
  save_state
fi

# ---- step 63/117: servedVia (cost=13.0 | dest=+gateway/served-via.js | no closures | 6L, gain=1.00) ----
if [[ "${STEP_DONE:-0}" -lt 63 ]]; then
  log "Step 63/117: servedVia -> +gateway/served-via.js"
  backup_file "$SRC_FILE" 63
  backup_file "lib/gateway/served-via.js" 63 || true
  bun ./tools/move-function.js "repl.js" "servedVia" --move
  git add -- "$SRC_FILE" "lib/gateway/served-via.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: servedVia  repl.js -> +gateway/served-via.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: servedVia (6L, cost 13.0, gain 1.00)\n  from repl.js:3711-3716\n  to   lib/gateway/served-via.js (new)\n\nLifted along: none\nTop-level deps: statsRef, availability
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 63"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "servedVia" "lib/gateway/served-via.js"; then
    warn "rolling back step 63..."
    restore_backup "$SRC_FILE" 63 || true
    restore_backup "lib/gateway/served-via.js" 63 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 63 (servedVia); aborted"
  fi
  STEP_DONE=63
  save_state
fi

# ---- step 64/117: formatElapsed (cost=13.3 | dest=+tui/tick.js | bias: caller majority (2/3) [tick] | no closures | 5L, gain=10.00) ----
if [[ "${STEP_DONE:-0}" -lt 64 ]]; then
  log "Step 64/117: formatElapsed -> +tui/tick.js"
  backup_file "$SRC_FILE" 64
  backup_file "lib/tui/tick.js" 64 || true
  bun ./tools/move-function.js "repl.js" "formatElapsed" --move
  git add -- "$SRC_FILE" "lib/tui/tick.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: formatElapsed  repl.js -> +tui/tick.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: formatElapsed (5L, cost 13.3, gain 10.00)\n  from repl.js:635-639\n  to   lib/tui/tick.js (new)\n\nLifted along: none
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 64"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "formatElapsed" "lib/tui/tick.js"; then
    warn "rolling back step 64..."
    restore_backup "$SRC_FILE" 64 || true
    restore_backup "lib/tui/tick.js" 64 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 64 (formatElapsed); aborted"
  fi
  STEP_DONE=64
  save_state
fi

# ---- step 65/117: sessionName (cost=13.3 | dest=+agent/session-name.js | no closures | 7L, gain=1.11) ----
if [[ "${STEP_DONE:-0}" -lt 65 ]]; then
  log "Step 65/117: sessionName -> +agent/session-name.js"
  backup_file "$SRC_FILE" 65
  backup_file "lib/agent/session-name.js" 65 || true
  bun ./tools/move-function.js "repl.js" "sessionName" --move
  git add -- "$SRC_FILE" "lib/agent/session-name.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: sessionName  repl.js -> +agent/session-name.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: sessionName (7L, cost 13.3, gain 1.11)\n  from repl.js:3977-3983\n  to   lib/agent/session-name.js (new)\n\nLifted along: none\n\nImports touched: listSessions, getpid
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 65"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "sessionName" "lib/agent/session-name.js"; then
    warn "rolling back step 65..."
    restore_backup "$SRC_FILE" 65 || true
    restore_backup "lib/agent/session-name.js" 65 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 65 (sessionName); aborted"
  fi
  STEP_DONE=65
  save_state
fi

# ---- step 66/117: requestWindow (cost=13.3 | dest=+gateway/request-window.js | no closures | 5L, gain=0.75) ----
if [[ "${STEP_DONE:-0}" -lt 66 ]]; then
  log "Step 66/117: requestWindow -> +gateway/request-window.js"
  backup_file "$SRC_FILE" 66
  backup_file "lib/gateway/request-window.js" 66 || true
  bun ./tools/move-function.js "repl.js" "requestWindow" --move
  git add -- "$SRC_FILE" "lib/gateway/request-window.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: requestWindow  repl.js -> +gateway/request-window.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: requestWindow (5L, cost 13.3, gain 0.75)\n  from repl.js:1232-1236\n  to   lib/gateway/request-window.js (new)\n\nLifted along: none\nTop-level deps: routeMeta, gatewayRef
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 66"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "requestWindow" "lib/gateway/request-window.js"; then
    warn "rolling back step 66..."
    restore_backup "$SRC_FILE" 66 || true
    restore_backup "lib/gateway/request-window.js" 66 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 66 (requestWindow); aborted"
  fi
  STEP_DONE=66
  save_state
fi

# ---- step 67/117: setVerbose (cost=13.5 | dest=+tui/set-verbose.js | no closures | 4L, gain=0.50) ----
if [[ "${STEP_DONE:-0}" -lt 67 ]]; then
  log "Step 67/117: setVerbose -> +tui/set-verbose.js"
  backup_file "$SRC_FILE" 67
  backup_file "lib/tui/set-verbose.js" 67 || true
  bun ./tools/move-function.js "repl.js" "setVerbose" --move
  git add -- "$SRC_FILE" "lib/tui/set-verbose.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: setVerbose  repl.js -> +tui/set-verbose.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: setVerbose (4L, cost 13.5, gain 0.50)\n  from repl.js:1595-1598\n  to   lib/tui/set-verbose.js (new)\n\nLifted along: none\nTop-level deps: ui, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 67"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "setVerbose" "lib/tui/set-verbose.js"; then
    warn "rolling back step 67..."
    restore_backup "$SRC_FILE" 67 || true
    restore_backup "lib/tui/set-verbose.js" 67 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 67 (setVerbose); aborted"
  fi
  STEP_DONE=67
  save_state
fi

# ---- step 68/117: removeSnapshot (cost=13.5 | dest=+agent/remove-snapshot.js | no closures | 4L, gain=0.50) ----
if [[ "${STEP_DONE:-0}" -lt 68 ]]; then
  log "Step 68/117: removeSnapshot -> +agent/remove-snapshot.js"
  backup_file "$SRC_FILE" 68
  backup_file "lib/agent/remove-snapshot.js" 68 || true
  bun ./tools/move-function.js "repl.js" "removeSnapshot" --move
  git add -- "$SRC_FILE" "lib/agent/remove-snapshot.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: removeSnapshot  repl.js -> +agent/remove-snapshot.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: removeSnapshot (4L, cost 13.5, gain 0.50)\n  from repl.js:2133-2136\n  to   lib/agent/remove-snapshot.js (new)\n\nLifted along: none\n\nImports touched: rmSync\nTop-level deps: harness
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 68"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "removeSnapshot" "lib/agent/remove-snapshot.js"; then
    warn "rolling back step 68..."
    restore_backup "$SRC_FILE" 68 || true
    restore_backup "lib/agent/remove-snapshot.js" 68 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 68 (removeSnapshot); aborted"
  fi
  STEP_DONE=68
  save_state
fi

# ---- step 69/117: onStop (cost=13.5 | dest=+tui/on-stop.js | no closures | 4L, gain=0.50) ----
if [[ "${STEP_DONE:-0}" -lt 69 ]]; then
  log "Step 69/117: onStop -> +tui/on-stop.js"
  backup_file "$SRC_FILE" 69
  backup_file "lib/tui/on-stop.js" 69 || true
  bun ./tools/move-function.js "repl.js" "onStop" --move
  git add -- "$SRC_FILE" "lib/tui/on-stop.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: onStop  repl.js -> +tui/on-stop.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: onStop (4L, cost 13.5, gain 0.50)\n  from repl.js:7875-7878\n  to   lib/tui/on-stop.js (new)\n\nLifted along: none\nTop-level deps: stopRequested, stopKeys
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 69"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "onStop" "lib/tui/on-stop.js"; then
    warn "rolling back step 69..."
    restore_backup "$SRC_FILE" 69 || true
    restore_backup "lib/tui/on-stop.js" 69 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 69 (onStop); aborted"
  fi
  STEP_DONE=69
  save_state
fi

# ---- step 70/117: skipModel (cost=13.8 | dest=+tui/skip-model.js | no closures | 7L, gain=1.00) ----
if [[ "${STEP_DONE:-0}" -lt 70 ]]; then
  log "Step 70/117: skipModel -> +tui/skip-model.js"
  backup_file "$SRC_FILE" 70
  backup_file "lib/tui/skip-model.js" 70 || true
  bun ./tools/move-function.js "repl.js" "skipModel" --move
  git add -- "$SRC_FILE" "lib/tui/skip-model.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: skipModel  repl.js -> +tui/skip-model.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: skipModel (7L, cost 13.8, gain 1.00)\n  from repl.js:3616-3622\n  to   lib/tui/skip-model.js (new)\n\nLifted along: none\n\nImports touched: emit\nTop-level deps: skippedModels
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 70"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "skipModel" "lib/tui/skip-model.js"; then
    warn "rolling back step 70..."
    restore_backup "$SRC_FILE" 70 || true
    restore_backup "lib/tui/skip-model.js" 70 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 70 (skipModel); aborted"
  fi
  STEP_DONE=70
  save_state
fi

# ---- step 71/117: tuiSpinner (cost=10.0 | dest=tui/net-activity (ex) | no closures | 42L, gain=0.83) ----
#   deps (moved earlier in this plan): formatElapsed
#   ! dep stays in source: phaseText (mover must keep/rewrite import)
if [[ "${STEP_DONE:-0}" -lt 71 ]]; then
  log "Step 71/117: tuiSpinner -> tui/net-activity (ex)"
  backup_file "$SRC_FILE" 71
  backup_file "lib/tui/net-activity.js" 71 || true
  bun ./tools/move-function.js "repl.js" "tuiSpinner" --move
  git add -- "$SRC_FILE" "lib/tui/net-activity.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: tuiSpinner  repl.js -> tui/net-activity (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: tuiSpinner (42L, cost 10.0, gain 0.83)\n  from repl.js:772-813\n  to   lib/tui/net-activity.js (existing)\n\nLifted along: none\n\nImports touched: slotQuip, setTimeout, clearTimeout\nTop-level deps: phaseText, phase, formatElapsed, SPINNER_FRAMES, SPINNER_MS, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 71"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "tuiSpinner" "lib/tui/net-activity.js"; then
    warn "rolling back step 71..."
    restore_backup "$SRC_FILE" 71 || true
    restore_backup "lib/tui/net-activity.js" 71 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 71 (tuiSpinner); aborted"
  fi
  STEP_DONE=71
  save_state
fi

# ---- step 72/117: resetExploreLanes (cost=14.3 | dest=+tui/reset-explore-lanes.js | closures: exploreLanes->state | 4L, gain=0.60) ----
#   - exploreLanes: state (mutated inside function -> needs shared state export)
if [[ "${STEP_DONE:-0}" -lt 72 ]]; then
  log "Step 72/117: resetExploreLanes -> +tui/reset-explore-lanes.js"
  backup_file "$SRC_FILE" 72
  backup_file "lib/tui/reset-explore-lanes.js" 72 || true
  bun ./tools/move-function.js "repl.js" "resetExploreLanes" --lift-state="resetExploreLanes:exploreLanes" --move
  git add -- "$SRC_FILE" "lib/tui/reset-explore-lanes.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: resetExploreLanes  repl.js -> +tui/reset-explore-lanes.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: resetExploreLanes (4L, cost 14.3, gain 0.60)\n  from repl.js:4347-4350\n  to   lib/tui/reset-explore-lanes.js (new)\n\nLifted along:\n  - exploreLanes (state): mutated inside function -> needs shared state export
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 72"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "resetExploreLanes" "lib/tui/reset-explore-lanes.js"; then
    warn "rolling back step 72..."
    restore_backup "$SRC_FILE" 72 || true
    restore_backup "lib/tui/reset-explore-lanes.js" 72 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 72 (resetExploreLanes); aborted"
  fi
  STEP_DONE=72
  save_state
fi

# ---- step 73/117: completeArgs (cost=3.0 | dest=agent/tool-requests (ex) | no closures | 128L, gain=1.33) ----
#   ! dep stays in source: completionModels, localOllamaModels (mover must keep/rewrite import)
if [[ "${STEP_DONE:-0}" -lt 73 ]]; then
  log "Step 73/117: completeArgs -> agent/tool-requests (ex)"
  backup_file "$SRC_FILE" 73
  backup_file "lib/agent/tool-requests.js" 73 || true
  bun ./tools/move-function.js "repl.js" "completeArgs" --move
  git add -- "$SRC_FILE" "lib/agent/tool-requests.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: completeArgs  repl.js -> agent/tool-requests (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: completeArgs (128L, cost 3.0, gain 1.33)\n  from repl.js:3759-3886\n  to   lib/agent/tool-requests.js (existing)\n\nLifted along: none\n\nImports touched: MODES, KINDS, loadKeyData, SETTINGS, listSkills\nTop-level deps: completionModels, gatewayRef, keyIdsCache, ROUTE_AXES, bgAgents, HELP_TEXT, localOllamaModels, panels
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 73"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "completeArgs" "lib/agent/tool-requests.js"; then
    warn "rolling back step 73..."
    restore_backup "$SRC_FILE" 73 || true
    restore_backup "lib/agent/tool-requests.js" 73 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 73 (completeArgs); aborted"
  fi
  STEP_DONE=73
  save_state
fi

# ---- step 74/117: flushLive (cost=14.8 | dest=+tui/flush-live.js | no closures | 8L, gain=0.83) ----
if [[ "${STEP_DONE:-0}" -lt 74 ]]; then
  log "Step 74/117: flushLive -> +tui/flush-live.js"
  backup_file "$SRC_FILE" 74
  backup_file "lib/tui/flush-live.js" 74 || true
  bun ./tools/move-function.js "repl.js" "flushLive" --move
  git add -- "$SRC_FILE" "lib/tui/flush-live.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: flushLive  repl.js -> +tui/flush-live.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: flushLive (8L, cost 14.8, gain 0.83)\n  from repl.js:1425-1432\n  to   lib/tui/flush-live.js (new)\n\nLifted along: none\nTop-level deps: livePending, control, journal
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 74"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "flushLive" "lib/tui/flush-live.js"; then
    warn "rolling back step 74..."
    restore_backup "$SRC_FILE" 74 || true
    restore_backup "lib/tui/flush-live.js" 74 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 74 (flushLive); aborted"
  fi
  STEP_DONE=74
  save_state
fi

# ---- step 75/117: recheckAfterIpChange (cost=15.0 | dest=gateway/ip-fix (ex) | closures: gateway->state, ipExploreTimer->state, exploreKeylessAgain->state | 11L, gain=0.07) ----
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - ipExploreTimer: state (mutated inside function -> needs shared state export)
#   - exploreKeylessAgain: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 75 ]]; then
  log "Step 75/117: recheckAfterIpChange -> gateway/ip-fix (ex)"
  backup_file "$SRC_FILE" 75
  backup_file "lib/gateway/ip-fix.js" 75 || true
  bun ./tools/move-function.js "repl.js" "recheckAfterIpChange" --lift-state="recheckAfterIpChange:gateway,ipExploreTimer,exploreKeylessAgain" --move
  git add -- "$SRC_FILE" "lib/gateway/ip-fix.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: recheckAfterIpChange  repl.js -> gateway/ip-fix (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: recheckAfterIpChange (11L, cost 15.0, gain 0.07)\n  from repl.js:4506-4516\n  to   lib/gateway/ip-fix.js (existing)\n\nLifted along:\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - ipExploreTimer (state): mutated inside function -> needs shared state export\n  - exploreKeylessAgain (state): not in scope at all call sites -> export as state\n\nImports touched: setTimeout, loadAvailability, clearTimeout, emit\nTop-level deps: availability, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 75"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "recheckAfterIpChange" "lib/gateway/ip-fix.js"; then
    warn "rolling back step 75..."
    restore_backup "$SRC_FILE" 75 || true
    restore_backup "lib/gateway/ip-fix.js" 75 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 75 (recheckAfterIpChange); aborted"
  fi
  STEP_DONE=75
  save_state
fi

# ---- step 76/117: mirrorLive (cost=15.3 | dest=+tui/mirror-live.js | no closures | 15L, gain=1.38) ----
if [[ "${STEP_DONE:-0}" -lt 76 ]]; then
  log "Step 76/117: mirrorLive -> +tui/mirror-live.js"
  backup_file "$SRC_FILE" 76
  backup_file "lib/tui/mirror-live.js" 76 || true
  bun ./tools/move-function.js "repl.js" "mirrorLive" --move
  git add -- "$SRC_FILE" "lib/tui/mirror-live.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: mirrorLive  repl.js -> +tui/mirror-live.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: mirrorLive (15L, cost 15.3, gain 1.38)\n  from repl.js:1408-1422\n  to   lib/tui/mirror-live.js (new)\n\nLifted along: none\n\nImports touched: setTimeout\nTop-level deps: panelEvent, livePending, control
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 76"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "mirrorLive" "lib/tui/mirror-live.js"; then
    warn "rolling back step 76..."
    restore_backup "$SRC_FILE" 76 || true
    restore_backup "lib/tui/mirror-live.js" 76 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 76 (mirrorLive); aborted"
  fi
  STEP_DONE=76
  save_state
fi

# ---- step 77/117: livePanel (cost=11.5 | dest=tui/session-browser (ex) | no closures | 52L, gain=0.84) ----
#   deps (moved earlier in this plan): mirrorLive
if [[ "${STEP_DONE:-0}" -lt 77 ]]; then
  log "Step 77/117: livePanel -> tui/session-browser (ex)"
  backup_file "$SRC_FILE" 77
  backup_file "lib/tui/session-browser.js" 77 || true
  bun ./tools/move-function.js "repl.js" "livePanel" --move
  git add -- "$SRC_FILE" "lib/tui/session-browser.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: livePanel  repl.js -> tui/session-browser (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: livePanel (52L, cost 11.5, gain 0.84)\n  from repl.js:1536-1587\n  to   lib/tui/session-browser.js (existing)\n\nLifted along: none\n\nImports touched: panel, fg, HINT, stripAnsi\nTop-level deps: keepPanel, tui, processTag, panelSeq, mirrorLive, panels
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 77"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "livePanel" "lib/tui/session-browser.js"; then
    warn "rolling back step 77..."
    restore_backup "$SRC_FILE" 77 || true
    restore_backup "lib/tui/session-browser.js" 77 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 77 (livePanel); aborted"
  fi
  STEP_DONE=77
  save_state
fi

# ---- step 78/117: mirrorPanel (cost=15.5 | dest=+tui/mirror-panel.js | no closures | 5L, gain=0.33) ----
if [[ "${STEP_DONE:-0}" -lt 78 ]]; then
  log "Step 78/117: mirrorPanel -> +tui/mirror-panel.js"
  backup_file "$SRC_FILE" 78
  backup_file "lib/tui/mirror-panel.js" 78 || true
  bun ./tools/move-function.js "repl.js" "mirrorPanel" --move
  git add -- "$SRC_FILE" "lib/tui/mirror-panel.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: mirrorPanel  repl.js -> +tui/mirror-panel.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: mirrorPanel (5L, cost 15.5, gain 0.33)\n  from repl.js:1401-1405\n  to   lib/tui/mirror-panel.js (new)\n\nLifted along: none\nTop-level deps: panelEvent, control, journal
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 78"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "mirrorPanel" "lib/tui/mirror-panel.js"; then
    warn "rolling back step 78..."
    restore_backup "$SRC_FILE" 78 || true
    restore_backup "lib/tui/mirror-panel.js" 78 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 78 (mirrorPanel); aborted"
  fi
  STEP_DONE=78
  save_state
fi

# ---- step 79/117: onTyped (cost=15.5 | dest=+tui/on-typed.js | no closures | 5L, gain=0.33) ----
if [[ "${STEP_DONE:-0}" -lt 79 ]]; then
  log "Step 79/117: onTyped -> +tui/on-typed.js"
  backup_file "$SRC_FILE" 79
  backup_file "lib/tui/on-typed.js" 79 || true
  bun ./tools/move-function.js "repl.js" "onTyped" --move
  git add -- "$SRC_FILE" "lib/tui/on-typed.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: onTyped  repl.js -> +tui/on-typed.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: onTyped (5L, cost 15.5, gain 0.33)\n  from repl.js:7426-7430\n  to   lib/tui/on-typed.js (new)\n\nLifted along: none\nTop-level deps: journalN, control, journal
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 79"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "onTyped" "lib/tui/on-typed.js"; then
    warn "rolling back step 79..."
    restore_backup "$SRC_FILE" 79 || true
    restore_backup "lib/tui/on-typed.js" 79 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 79 (onTyped); aborted"
  fi
  STEP_DONE=79
  save_state
fi

# ---- step 80/117: keep (cost=15.8 | dest=+tui/keep.js | closures: attachStore->state | 9L, gain=0.93) ----
#   - attachStore: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 80 ]]; then
  log "Step 80/117: keep -> +tui/keep.js"
  backup_file "$SRC_FILE" 80
  backup_file "lib/tui/keep.js" 80 || true
  bun ./tools/move-function.js "repl.js" "keep" --lift-state="keep:attachStore" --move
  git add -- "$SRC_FILE" "lib/tui/keep.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: keep  repl.js -> +tui/keep.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: keep (9L, cost 15.8, gain 0.93)\n  from repl.js:7347-7355\n  to   lib/tui/keep.js (new)\n\nLifted along:\n  - attachStore (state): not in scope at all call sites -> export as state\n\nImports touched: note
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 80"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "keep" "lib/tui/keep.js"; then
    warn "rolling back step 80..."
    restore_backup "$SRC_FILE" 80 || true
    restore_backup "lib/tui/keep.js" 80 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 80 (keep); aborted"
  fi
  STEP_DONE=80
  save_state
fi

# ---- step 81/117: onPrefillChange (cost=15.8 | dest=+tui/on-prefill-change.js | closures: suggestFile->state | 7L, gain=0.71) ----
#   - suggestFile: state (no local call sites with var in scope -> export as state)
if [[ "${STEP_DONE:-0}" -lt 81 ]]; then
  log "Step 81/117: onPrefillChange -> +tui/on-prefill-change.js"
  backup_file "$SRC_FILE" 81
  backup_file "lib/tui/on-prefill-change.js" 81 || true
  bun ./tools/move-function.js "repl.js" "onPrefillChange" --lift-state="onPrefillChange:suggestFile" --move
  git add -- "$SRC_FILE" "lib/tui/on-prefill-change.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: onPrefillChange  repl.js -> +tui/on-prefill-change.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: onPrefillChange (7L, cost 15.8, gain 0.71)\n  from repl.js:7362-7368\n  to   lib/tui/on-prefill-change.js (new)\n\nLifted along:\n  - suggestFile (state): no local call sites with var in scope -> export as state\n\nImports touched: fopen
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 81"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "onPrefillChange" "lib/tui/on-prefill-change.js"; then
    warn "rolling back step 81..."
    restore_backup "$SRC_FILE" 81 || true
    restore_backup "lib/tui/on-prefill-change.js" 81 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 81 (onPrefillChange); aborted"
  fi
  STEP_DONE=81
  save_state
fi

# ---- step 82/117: subAgentDir (cost=15.8 | dest=+tui/sub-agent-dir.js | no closures | 6L, gain=0.46) ----
if [[ "${STEP_DONE:-0}" -lt 82 ]]; then
  log "Step 82/117: subAgentDir -> +tui/sub-agent-dir.js"
  backup_file "$SRC_FILE" 82
  backup_file "lib/tui/sub-agent-dir.js" 82 || true
  bun ./tools/move-function.js "repl.js" "subAgentDir" --move
  git add -- "$SRC_FILE" "lib/tui/sub-agent-dir.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: subAgentDir  repl.js -> +tui/sub-agent-dir.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: subAgentDir (6L, cost 15.8, gain 0.46)\n  from repl.js:2505-2510\n  to   lib/tui/sub-agent-dir.js (new)\n\nLifted along: none\n\nImports touched: expandHome, fileMode, S_IFDIR
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 82"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "subAgentDir" "lib/tui/sub-agent-dir.js"; then
    warn "rolling back step 82..."
    restore_backup "$SRC_FILE" 82 || true
    restore_backup "lib/tui/sub-agent-dir.js" 82 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 82 (subAgentDir); aborted"
  fi
  STEP_DONE=82
  save_state
fi

# ---- step 83/117: run (cost=16.0 | dest=+tui/run.js | no closures | 5L, gain=0.31) ----
if [[ "${STEP_DONE:-0}" -lt 83 ]]; then
  log "Step 83/117: run -> +tui/run.js"
  backup_file "$SRC_FILE" 83
  backup_file "lib/tui/run.js" 83 || true
  bun ./tools/move-function.js "repl.js" "run" --move
  git add -- "$SRC_FILE" "lib/tui/run.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: run  repl.js -> +tui/run.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: run (5L, cost 16.0, gain 0.31)\n  from repl.js:719-723\n  to   lib/tui/run.js (new)\n\nLifted along: none\nTop-level deps: paneTimer, paneAt, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 83"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "run" "lib/tui/run.js"; then
    warn "rolling back step 83..."
    restore_backup "$SRC_FILE" 83 || true
    restore_backup "lib/tui/run.js" 83 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 83 (run); aborted"
  fi
  STEP_DONE=83
  save_state
fi

# ---- step 84/117: disarm (cost=16.5 | dest=+gateway/disarm.js | closures: watchdog->state | 4L, gain=0.29) ----
#   - watchdog: state (mutated inside function -> needs shared state export)
if [[ "${STEP_DONE:-0}" -lt 84 ]]; then
  log "Step 84/117: disarm -> +gateway/disarm.js"
  backup_file "$SRC_FILE" 84
  backup_file "lib/gateway/disarm.js" 84 || true
  bun ./tools/move-function.js "repl.js" "disarm" --lift-state="disarm:watchdog" --move
  git add -- "$SRC_FILE" "lib/gateway/disarm.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: disarm  repl.js -> +gateway/disarm.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: disarm (4L, cost 16.5, gain 0.29)\n  from repl.js:1956-1959\n  to   lib/gateway/disarm.js (new)\n\nLifted along:\n  - watchdog (state): mutated inside function -> needs shared state export\n\nImports touched: clearTimeout
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 84"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "disarm" "lib/gateway/disarm.js"; then
    warn "rolling back step 84..."
    restore_backup "$SRC_FILE" 84 || true
    restore_backup "lib/gateway/disarm.js" 84 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 84 (disarm); aborted"
  fi
  STEP_DONE=84
  save_state
fi

# ---- step 85/117: puts (cost=16.5 | dest=+agent/puts.js | closures: puts->state | 4L, gain=0.29) ----
#   - puts: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 85 ]]; then
  log "Step 85/117: puts -> +agent/puts.js"
  backup_file "$SRC_FILE" 85
  backup_file "lib/agent/puts.js" 85 || true
  bun ./tools/move-function.js "repl.js" "puts" --lift-state="puts:puts" --move
  git add -- "$SRC_FILE" "lib/agent/puts.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: puts  repl.js -> +agent/puts.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: puts (4L, cost 16.5, gain 0.29)\n  from repl.js:7445-7448\n  to   lib/agent/puts.js (new)\n\nLifted along:\n  - puts (state): not in scope at all call sites -> export as state\nTop-level deps: control
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 85"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "puts" "lib/agent/puts.js"; then
    warn "rolling back step 85..."
    restore_backup "$SRC_FILE" 85 || true
    restore_backup "lib/agent/puts.js" 85 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 85 (puts); aborted"
  fi
  STEP_DONE=85
  save_state
fi

# ---- step 86/117: refreshGit (cost=16.8 | dest=agent/tool-requests (ex) | bias: caller majority (3/3) [runLineNow,pushNet] | closures: opts->state | 5L, gain=0.09) ----
#   - opts: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 86 ]]; then
  log "Step 86/117: refreshGit -> agent/tool-requests (ex)"
  backup_file "$SRC_FILE" 86
  backup_file "lib/agent/tool-requests.js" 86 || true
  bun ./tools/move-function.js "repl.js" "refreshGit" --lift-state="refreshGit:opts" --move
  git add -- "$SRC_FILE" "lib/agent/tool-requests.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: refreshGit  repl.js -> agent/tool-requests (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: refreshGit (5L, cost 16.8, gain 0.09)\n  from repl.js:7304-7308\n  to   lib/agent/tool-requests.js (existing)\n\nLifted along:\n  - opts (state): not in scope at all call sites -> export as state\n\nImports touched: runCommand\nTop-level deps: split, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 86"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "refreshGit" "lib/agent/tool-requests.js"; then
    warn "rolling back step 86..."
    restore_backup "$SRC_FILE" 86 || true
    restore_backup "lib/agent/tool-requests.js" 86 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 86 (refreshGit); aborted"
  fi
  STEP_DONE=86
  save_state
fi

# ---- step 87/117: abortSubAgents (cost=17.3 | dest=+agent/abort-sub-agents.js | no closures | 25L, gain=1.58) ----
if [[ "${STEP_DONE:-0}" -lt 87 ]]; then
  log "Step 87/117: abortSubAgents -> +agent/abort-sub-agents.js"
  backup_file "$SRC_FILE" 87
  backup_file "lib/agent/abort-sub-agents.js" 87 || true
  bun ./tools/move-function.js "repl.js" "abortSubAgents" --move
  git add -- "$SRC_FILE" "lib/agent/abort-sub-agents.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: abortSubAgents  repl.js -> +agent/abort-sub-agents.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: abortSubAgents (25L, cost 17.3, gain 1.58)\n  from repl.js:2426-2450\n  to   lib/agent/abort-sub-agents.js (new)\n\nLifted along: none\nTop-level deps: activePeerHandles, activeSubClients, bgAgents, stoppedAgents, delegateLocks, subAgentInfo
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 87"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "abortSubAgents" "lib/agent/abort-sub-agents.js"; then
    warn "rolling back step 87..."
    restore_backup "$SRC_FILE" 87 || true
    restore_backup "lib/agent/abort-sub-agents.js" 87 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 87 (abortSubAgents); aborted"
  fi
  STEP_DONE=87
  save_state
fi

# ---- step 88/117: resolveModel (cost=14.0 | dest=+gateway/resolve-model.js | no closures | 16L, gain=1.33) ----
#   deps (moved earlier in this plan): isModelGlob
#   ! dep stays in source: modelsForGlob (mover must keep/rewrite import)
if [[ "${STEP_DONE:-0}" -lt 88 ]]; then
  log "Step 88/117: resolveModel -> +gateway/resolve-model.js"
  backup_file "$SRC_FILE" 88
  backup_file "lib/gateway/resolve-model.js" 88 || true
  bun ./tools/move-function.js "repl.js" "resolveModel" --move
  git add -- "$SRC_FILE" "lib/gateway/resolve-model.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: resolveModel  repl.js -> +gateway/resolve-model.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: resolveModel (16L, cost 14.0, gain 1.33)\n  from repl.js:3598-3613\n  to   lib/gateway/resolve-model.js (new)\n\nLifted along: none\nTop-level deps: getFilteredModels, isModelGlob, modelsForGlob
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 88"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "resolveModel" "lib/gateway/resolve-model.js"; then
    warn "rolling back step 88..."
    restore_backup "$SRC_FILE" 88 || true
    restore_backup "lib/gateway/resolve-model.js" 88 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 88 (resolveModel); aborted"
  fi
  STEP_DONE=88
  save_state
fi

# ---- step 89/117: setMode (cost=18.5 | dest=+tui/set-mode.js | closures: opts->state | 5L, gain=0.22) ----
#   - opts: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 89 ]]; then
  log "Step 89/117: setMode -> +tui/set-mode.js"
  backup_file "$SRC_FILE" 89
  backup_file "lib/tui/set-mode.js" 89 || true
  bun ./tools/move-function.js "repl.js" "setMode" --lift-state="setMode:opts" --move
  git add -- "$SRC_FILE" "lib/tui/set-mode.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: setMode  repl.js -> +tui/set-mode.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: setMode (5L, cost 18.5, gain 0.22)\n  from repl.js:5506-5510\n  to   lib/tui/set-mode.js (new)\n\nLifted along:\n  - opts (state): not in scope at all call sites -> export as state\nTop-level deps: control, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 89"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "setMode" "lib/tui/set-mode.js"; then
    warn "rolling back step 89..."
    restore_backup "$SRC_FILE" 89 || true
    restore_backup "lib/tui/set-mode.js" 89 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 89 (setMode); aborted"
  fi
  STEP_DONE=89
  save_state
fi

# ---- step 90/117: keyNote (cost=18.8 | dest=+tui/key-note.js | closures: repl->state | 6L, gain=0.32) ----
#   - repl: state (mutated outside function -> shared mutable state across scopes)
if [[ "${STEP_DONE:-0}" -lt 90 ]]; then
  log "Step 90/117: keyNote -> +tui/key-note.js"
  backup_file "$SRC_FILE" 90
  backup_file "lib/tui/key-note.js" 90 || true
  bun ./tools/move-function.js "repl.js" "keyNote" --lift-state="keyNote:repl" --move
  git add -- "$SRC_FILE" "lib/tui/key-note.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: keyNote  repl.js -> +tui/key-note.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: keyNote (6L, cost 18.8, gain 0.32)\n  from repl.js:7418-7423\n  to   lib/tui/key-note.js (new)\n\nLifted along:\n  - repl (state): mutated outside function -> shared mutable state across scopes\n\nImports touched: dim\nTop-level deps: tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 90"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "keyNote" "lib/tui/key-note.js"; then
    warn "rolling back step 90..."
    restore_backup "$SRC_FILE" 90 || true
    restore_backup "lib/tui/key-note.js" 90 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 90 (keyNote); aborted"
  fi
  STEP_DONE=90
  save_state
fi

# ---- step 91/117: contextLines (cost=19.0 | dest=session/usage-stats (ex) | no closures | 23L, gain=0.11) ----
#   deps (moved earlier in this plan): totalChars
if [[ "${STEP_DONE:-0}" -lt 91 ]]; then
  log "Step 91/117: contextLines -> session/usage-stats (ex)"
  backup_file "$SRC_FILE" 91
  backup_file "lib/session/usage-stats.js" 91 || true
  bun ./tools/move-function.js "repl.js" "contextLines" --move
  git add -- "$SRC_FILE" "lib/session/usage-stats.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: contextLines  repl.js -> session/usage-stats (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: contextLines (23L, cost 19.0, gain 0.11)\n  from repl.js:1161-1183\n  to   lib/session/usage-stats.js (existing)\n\nLifted along: none\n\nImports touched: meter, fmtNum, getpid, fmtMs, ERROR\nTop-level deps: paneAgent, ctxWindowNow, totalChars, head, num, toks, estimateTokens, paneOpts, usageSession, time, SESSION_T0, tint
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 91"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "contextLines" "lib/session/usage-stats.js"; then
    warn "rolling back step 91..."
    restore_backup "$SRC_FILE" 91 || true
    restore_backup "lib/session/usage-stats.js" 91 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 91 (contextLines); aborted"
  fi
  STEP_DONE=91
  save_state
fi

# ---- step 92/117: rateCacheFresh (cost=19.3 | dest=+gateway/rate-cache-fresh.js | no closures | 5L, gain=0.11) ----
if [[ "${STEP_DONE:-0}" -lt 92 ]]; then
  log "Step 92/117: rateCacheFresh -> +gateway/rate-cache-fresh.js"
  backup_file "$SRC_FILE" 92
  backup_file "lib/gateway/rate-cache-fresh.js" 92 || true
  bun ./tools/move-function.js "repl.js" "rateCacheFresh" --move
  git add -- "$SRC_FILE" "lib/gateway/rate-cache-fresh.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: rateCacheFresh  repl.js -> +gateway/rate-cache-fresh.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: rateCacheFresh (5L, cost 19.3, gain 0.11)\n  from repl.js:3489-3493\n  to   lib/gateway/rate-cache-fresh.js (new)\n\nLifted along: none\nTop-level deps: availability, ratings, gatewayRef, rateCache
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 92"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "rateCacheFresh" "lib/gateway/rate-cache-fresh.js"; then
    warn "rolling back step 92..."
    restore_backup "$SRC_FILE" 92 || true
    restore_backup "lib/gateway/rate-cache-fresh.js" 92 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 92 (rateCacheFresh); aborted"
  fi
  STEP_DONE=92
  save_state
fi

# ---- step 93/117: parseArgs (cost=20.5 | dest=session/session-cache (ex) | no closures | 128L, gain=0.49) ----
#   deps (moved earlier in this plan): ollamaModels
if [[ "${STEP_DONE:-0}" -lt 93 ]]; then
  log "Step 93/117: parseArgs -> session/session-cache (ex)"
  backup_file "$SRC_FILE" 93
  backup_file "lib/session/session-cache.js" 93 || true
  bun ./tools/move-function.js "repl.js" "parseArgs" --move
  git add -- "$SRC_FILE" "lib/session/session-cache.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: parseArgs  repl.js -> session/session-cache (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: parseArgs (128L, cost 20.5, gain 0.49)\n  from repl.js:275-402\n  to   lib/session/session-cache.js (existing)\n\nLifted along: none\n\nImports touched: loadEnvFile, DEFAULT_MODE, globalSettings, formatUsage, exit, resolveProvider, red, PROVIDERS, MODES, expandHome, getenv, FREELLM_URL\nTop-level deps: DEFAULT_MAX_ROUNDS, DEFAULT_MAX_STALE, THINK_VALUES, ui, USAGE, DIRECT_TOKEN_BUDGET, ollamaModels
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 93"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "parseArgs" "lib/session/session-cache.js"; then
    warn "rolling back step 93..."
    restore_backup "$SRC_FILE" 93 || true
    restore_backup "lib/session/session-cache.js" 93 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 93 (parseArgs); aborted"
  fi
  STEP_DONE=93
  save_state
fi

# ---- step 94/117: showBanner (cost=21.3 | dest=+tui/show-banner.js | closures: aboutRows->state | 5L, gain=0.09) ----
#   - aboutRows: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 94 ]]; then
  log "Step 94/117: showBanner -> +tui/show-banner.js"
  backup_file "$SRC_FILE" 94
  backup_file "lib/tui/show-banner.js" 94 || true
  bun ./tools/move-function.js "repl.js" "showBanner" --lift-state="showBanner:aboutRows" --move
  git add -- "$SRC_FILE" "lib/tui/show-banner.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: showBanner  repl.js -> +tui/show-banner.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: showBanner (5L, cost 21.3, gain 0.09)\n  from repl.js:5422-5426\n  to   lib/tui/show-banner.js (new)\n\nLifted along:\n  - aboutRows (state): not in scope at all call sites -> export as state\n\nImports touched: banner\nTop-level deps: tui, TIPS
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 94"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "showBanner" "lib/tui/show-banner.js"; then
    warn "rolling back step 94..."
    restore_backup "$SRC_FILE" 94 || true
    restore_backup "lib/tui/show-banner.js" 94 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 94 (showBanner); aborted"
  fi
  STEP_DONE=94
  save_state
fi

# ---- step 95/117: reportLine (cost=26.5 | dest=look (ex) | closures: runLine->state, gateway->state, gatewayView->state, backgroundReport->state | 31L, gain=0.31) ----
#   deps (moved earlier in this plan): mirrorPanel
#   - runLine: state (not in scope at all call sites -> export as state)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - gatewayView: state (not in scope at all call sites -> export as state)
#   - backgroundReport: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 95 ]]; then
  log "Step 95/117: reportLine -> look (ex)"
  backup_file "$SRC_FILE" 95
  backup_file "lib/look.js" 95 || true
  bun ./tools/move-function.js "repl.js" "reportLine" --lift-state="reportLine:runLine,gateway,gatewayView,backgroundReport" --move
  git add -- "$SRC_FILE" "lib/look.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: reportLine  repl.js -> look (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: reportLine (31L, cost 26.5, gain 0.31)\n  from repl.js:7312-7342\n  to   lib/look.js (existing)\n\nLifted along:\n  - runLine (state): not in scope at all call sites -> export as state\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - gatewayView (state): not in scope at all call sites -> export as state\n  - backgroundReport (state): not in scope at all call sites -> export as state\n\nImports touched: stdout, stripAnsi, reportPanel\nTop-level deps: tui, REPORT_COMMANDS, capturing, control, mirrorPanel, keepPanel
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 95"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "reportLine" "lib/look.js"; then
    warn "rolling back step 95..."
    restore_backup "$SRC_FILE" 95 || true
    restore_backup "lib/look.js" 95 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 95 (reportLine); aborted"
  fi
  STEP_DONE=95
  save_state
fi

# ---- step 96/117: askUser (cost=19.0 | dest=+tui/ask-user.js | closures: repl->state | 10L, gain=0.40) ----
#   ! dep stays in source: setPhase (mover must keep/rewrite import)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
if [[ "${STEP_DONE:-0}" -lt 96 ]]; then
  log "Step 96/117: askUser -> +tui/ask-user.js"
  backup_file "$SRC_FILE" 96
  backup_file "lib/tui/ask-user.js" 96 || true
  bun ./tools/move-function.js "repl.js" "askUser" --lift-state="askUser:repl" --move
  git add -- "$SRC_FILE" "lib/tui/ask-user.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: askUser  repl.js -> +tui/ask-user.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: askUser (10L, cost 19.0, gain 0.40)\n  from repl.js:5574-5583\n  to   lib/tui/ask-user.js (new)\n\nLifted along:\n  - repl (state): mutated outside function -> shared mutable state across scopes\nTop-level deps: phase, setPhase
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 96"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "askUser" "lib/tui/ask-user.js"; then
    warn "rolling back step 96..."
    restore_backup "$SRC_FILE" 96 || true
    restore_backup "lib/tui/ask-user.js" 96 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 96 (askUser); aborted"
  fi
  STEP_DONE=96
  save_state
fi

# ---- step 97/117: watchNet (cost=23.0 | dest=+tui/watch-net.js | no closures | 33L, gain=0.85) ----
#   deps (moved earlier in this plan): logUsage, startSpinner
#   ! dep stays in source: setPhase (mover must keep/rewrite import)
if [[ "${STEP_DONE:-0}" -lt 97 ]]; then
  log "Step 97/117: watchNet -> +tui/watch-net.js"
  backup_file "$SRC_FILE" 97
  backup_file "lib/tui/watch-net.js" 97 || true
  bun ./tools/move-function.js "repl.js" "watchNet" --move
  git add -- "$SRC_FILE" "lib/tui/watch-net.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: watchNet  repl.js -> +tui/watch-net.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: watchNet (33L, cost 23.0, gain 0.85)\n  from repl.js:1069-1101\n  to   lib/tui/watch-net.js (new)\n\nLifted along: none\nTop-level deps: logUsage, usageSession, net, tui, phase, setPhase, startSpinner, split
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 97"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "watchNet" "lib/tui/watch-net.js"; then
    warn "rolling back step 97..."
    restore_backup "$SRC_FILE" 97 || true
    restore_backup "lib/tui/watch-net.js" 97 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 97 (watchNet); aborted"
  fi
  STEP_DONE=97
  save_state
fi

# ---- step 98/117: pushModels (cost=31.0 | dest=gateway/model-status (ex) | closures: mine->state, client->state, opts->state, gateway->state, lastModels->state | 23L, gain=0.13) ----
#   - mine: state (not in scope at all call sites -> export as state)
#   - client: state (mutated outside function -> shared mutable state across scopes)
#   - opts: state (not in scope at all call sites -> export as state)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - lastModels: state (mutated inside function -> needs shared state export)
if [[ "${STEP_DONE:-0}" -lt 98 ]]; then
  log "Step 98/117: pushModels -> gateway/model-status (ex)"
  backup_file "$SRC_FILE" 98
  backup_file "lib/gateway/model-status.js" 98 || true
  bun ./tools/move-function.js "repl.js" "pushModels" --lift-state="pushModels:mine,client,opts,gateway,lastModels" --move
  git add -- "$SRC_FILE" "lib/gateway/model-status.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: pushModels  repl.js -> gateway/model-status (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: pushModels (23L, cost 31.0, gain 0.13)\n  from repl.js:7797-7819\n  to   lib/gateway/model-status.js (existing)\n\nLifted along:\n  - mine (state): not in scope at all call sites -> export as state\n  - client (state): mutated outside function -> shared mutable state across scopes\n  - opts (state): not in scope at all call sites -> export as state\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - lastModels (state): mutated inside function -> needs shared state export\n\nImports touched: setTimeout\nTop-level deps: control, getFilteredModels, ROUTE_AXES, modelScope, likelyModels
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 98"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "pushModels" "lib/gateway/model-status.js"; then
    warn "rolling back step 98..."
    restore_backup "$SRC_FILE" 98 || true
    restore_backup "lib/gateway/model-status.js" 98 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 98 (pushModels); aborted"
  fi
  STEP_DONE=98
  save_state
fi

# ---- step 99/117: directCheck (cost=31.3 | dest=gateway/ip-fix (ex) | closures: direct->arg, DIRECT_MIN_MS->state, directBlocked->state, DIRECT_RETRY_MS->state, setBypass->state, autoExitAt->state | 24L, gain=0.31) ----
#   - direct: arg (read-only closure available at call sites -> clean parameter)
#   - DIRECT_MIN_MS: state (not in scope at all call sites -> export as state)
#   - directBlocked: state (not in scope at all call sites -> export as state)
#   - DIRECT_RETRY_MS: state (not in scope at all call sites -> export as state)
#   - setBypass: state (not in scope at all call sites -> export as state)
#   - autoExitAt: state (mutated inside function -> needs shared state export)
if [[ "${STEP_DONE:-0}" -lt 99 ]]; then
  log "Step 99/117: directCheck -> gateway/ip-fix (ex)"
  backup_file "$SRC_FILE" 99
  backup_file "lib/gateway/ip-fix.js" 99 || true
  bun ./tools/move-function.js "repl.js" "directCheck" --lift-arg="directCheck:direct" --lift-state="directCheck:DIRECT_MIN_MS,directBlocked,DIRECT_RETRY_MS,setBypass,autoExitAt" --move
  git add -- "$SRC_FILE" "lib/gateway/ip-fix.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: directCheck  repl.js -> gateway/ip-fix (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: directCheck (24L, cost 31.3, gain 0.31)\n  from repl.js:4642-4665\n  to   lib/gateway/ip-fix.js (existing)\n\nLifted along:\n  - direct (arg): read-only closure available at call sites -> clean parameter\n  - DIRECT_MIN_MS (state): not in scope at all call sites -> export as state\n  - directBlocked (state): not in scope at all call sites -> export as state\n  - DIRECT_RETRY_MS (state): not in scope at all call sites -> export as state\n  - setBypass (state): not in scope at all call sites -> export as state\n  - autoExitAt (state): mutated inside function -> needs shared state export\n\nImports touched: keylessLimited, externalIp, emit\nTop-level deps: availability
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 99"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "directCheck" "lib/gateway/ip-fix.js"; then
    warn "rolling back step 99..."
    restore_backup "$SRC_FILE" 99 || true
    restore_backup "lib/gateway/ip-fix.js" 99 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 99 (directCheck); aborted"
  fi
  STEP_DONE=99
  save_state
fi

# ---- step 100/117: runLine (cost=31.5 | dest=+tui/run-line.js | closures: runLineNow->state, wasteSteps->state, persistState->state | 36L, gain=0.98) ----
#   - runLineNow: state (not in scope at all call sites -> export as state)
#   - wasteSteps: state (mutated inside function -> needs shared state export)
#   - persistState: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 100 ]]; then
  log "Step 100/117: runLine -> +tui/run-line.js"
  backup_file "$SRC_FILE" 100
  backup_file "lib/tui/run-line.js" 100 || true
  bun ./tools/move-function.js "repl.js" "runLine" --lift-state="runLine:runLineNow,wasteSteps,persistState" --move
  git add -- "$SRC_FILE" "lib/tui/run-line.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: runLine  repl.js -> +tui/run-line.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: runLine (36L, cost 31.5, gain 0.98)\n  from repl.js:5692-5727\n  to   lib/tui/run-line.js (new)\n\nLifted along:\n  - runLineNow (state): not in scope at all call sites -> export as state\n  - wasteSteps (state): mutated inside function -> needs shared state export\n  - persistState (state): not in scope at all call sites -> export as state\n\nImports touched: emit\nTop-level deps: stopRequested, routeMeta, projRoute, projTurns
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 100"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "runLine" "lib/tui/run-line.js"; then
    warn "rolling back step 100..."
    restore_backup "$SRC_FILE" 100 || true
    restore_backup "lib/tui/run-line.js" 100 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 100 (runLine); aborted"
  fi
  STEP_DONE=100
  save_state
fi

# ---- step 101/117: refreshStandby (cost=32.0 | dest=gateway/availability (ex) | closures: gateway->state, currentIds->state, agent->state, opts->state, makeClient->state | 58L, gain=0.73) ----
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - currentIds: state (not in scope at all call sites -> export as state)
#   - agent: state (not in scope at all call sites -> export as state)
#   - opts: state (not in scope at all call sites -> export as state)
#   - makeClient: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 101 ]]; then
  log "Step 101/117: refreshStandby -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 101
  backup_file "lib/gateway/availability.js" 101 || true
  bun ./tools/move-function.js "repl.js" "refreshStandby" --lift-state="refreshStandby:gateway,currentIds,agent,opts,makeClient" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: refreshStandby  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: refreshStandby (58L, cost 32.0, gain 0.73)\n  from repl.js:4256-4313\n  to   lib/gateway/availability.js (existing)\n\nLifted along:\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - currentIds (state): not in scope at all call sites -> export as state\n  - agent (state): not in scope at all call sites -> export as state\n  - opts (state): not in scope at all call sites -> export as state\n  - makeClient (state): not in scope at all call sites -> export as state\n\nImports touched: loadAvailability, pickNext, rateOf, emit, probeModel\nTop-level deps: standby, availability, STANDBY_TTL_MS, tui, inKeyScope, exploration
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 101"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "refreshStandby" "lib/gateway/availability.js"; then
    warn "rolling back step 101..."
    restore_backup "$SRC_FILE" 101 || true
    restore_backup "lib/gateway/availability.js" 101 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 101 (refreshStandby); aborted"
  fi
  STEP_DONE=101
  save_state
fi

# ---- step 102/117: plainSpinner (cost=33.8 | dest=+tui/plain-spinner.js | no closures | 42L, gain=0.94) ----
#   deps (moved earlier in this plan): formatElapsed
if [[ "${STEP_DONE:-0}" -lt 102 ]]; then
  log "Step 102/117: plainSpinner -> +tui/plain-spinner.js"
  backup_file "$SRC_FILE" 102
  backup_file "lib/tui/plain-spinner.js" 102 || true
  bun ./tools/move-function.js "repl.js" "plainSpinner" --move
  git add -- "$SRC_FILE" "lib/tui/plain-spinner.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: plainSpinner  repl.js -> +tui/plain-spinner.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: plainSpinner (42L, cost 33.8, gain 0.94)\n  from repl.js:652-693\n  to   lib/tui/plain-spinner.js (new)\n\nLifted along: none\n\nImports touched: slotQuip, stdout, setTimeout, clearTimeout\nTop-level deps: SPINNER_ELAPSED_THRESHOLD_MS, formatElapsed, SPINNER_FRAMES, SPINNER_MS, phase
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 102"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "plainSpinner" "lib/tui/plain-spinner.js"; then
    warn "rolling back step 102..."
    restore_backup "$SRC_FILE" 102 || true
    restore_backup "lib/tui/plain-spinner.js" 102 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 102 (plainSpinner); aborted"
  fi
  STEP_DONE=102
  save_state
fi

# ---- step 103/117: watchLive (cost=34.5 | dest=+gateway/watch-live.js | closures: gateway->state, repl->state, refreshExplored->state | 13L, gain=0.23) ----
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - refreshExplored: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 103 ]]; then
  log "Step 103/117: watchLive -> +gateway/watch-live.js"
  backup_file "$SRC_FILE" 103
  backup_file "lib/gateway/watch-live.js" 103 || true
  bun ./tools/move-function.js "repl.js" "watchLive" --lift-state="watchLive:gateway,repl,refreshExplored" --move
  git add -- "$SRC_FILE" "lib/gateway/watch-live.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: watchLive  repl.js -> +gateway/watch-live.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: watchLive (13L, cost 34.5, gain 0.23)\n  from repl.js:4431-4443\n  to   lib/gateway/watch-live.js (new)\n\nLifted along:\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - repl (state): mutated outside function -> shared mutable state across scopes\n  - refreshExplored (state): not in scope at all call sites -> export as state\n\nImports touched: setTimeout\nTop-level deps: exploration, availability, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 103"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "watchLive" "lib/gateway/watch-live.js"; then
    warn "rolling back step 103..."
    restore_backup "$SRC_FILE" 103 || true
    restore_backup "lib/gateway/watch-live.js" 103 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 103 (watchLive); aborted"
  fi
  STEP_DONE=103
  save_state
fi

# ---- step 104/117: setBypass (cost=35.5 | dest=+gateway/set-bypass.js | closures: gateway->state, bypassManaged->state, direct->state, loadProxy->state | 6L, gain=0.08) ----
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - bypassManaged: state (not in scope at all call sites -> export as state)
#   - direct: state (not in scope at all call sites -> export as state)
#   - loadProxy: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 104 ]]; then
  log "Step 104/117: setBypass -> +gateway/set-bypass.js"
  backup_file "$SRC_FILE" 104
  backup_file "lib/gateway/set-bypass.js" 104 || true
  bun ./tools/move-function.js "repl.js" "setBypass" --lift-state="setBypass:gateway,bypassManaged,direct,loadProxy" --move
  git add -- "$SRC_FILE" "lib/gateway/set-bypass.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: setBypass  repl.js -> +gateway/set-bypass.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: setBypass (6L, cost 35.5, gain 0.08)\n  from repl.js:4587-4592\n  to   lib/gateway/set-bypass.js (new)\n\nLifted along:\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - bypassManaged (state): not in scope at all call sites -> export as state\n  - direct (state): not in scope at all call sites -> export as state\n  - loadProxy (state): not in scope at all call sites -> export as state
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 104"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "setBypass" "lib/gateway/set-bypass.js"; then
    warn "rolling back step 104..."
    restore_backup "$SRC_FILE" 104 || true
    restore_backup "lib/gateway/set-bypass.js" 104 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 104 (setBypass); aborted"
  fi
  STEP_DONE=104
  save_state
fi

# ---- step 105/117: statusLinesNow (cost=36.8 | dest=gateway/availability (ex) | no closures | 64L, gain=0.49) ----
#   deps (moved earlier in this plan): providerText, totalChars
if [[ "${STEP_DONE:-0}" -lt 105 ]]; then
  log "Step 105/117: statusLinesNow -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 105
  backup_file "lib/gateway/availability.js" 105 || true
  bun ./tools/move-function.js "repl.js" "statusLinesNow" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: statusLinesNow  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: statusLinesNow (64L, cost 36.8, gain 0.49)\n  from repl.js:4003-4066\n  to   lib/gateway/availability.js (existing)\n\nLifted along: none\n\nImports touched: routeName, file, modeBadge, MODE_COLOR, shortPath, realpath, meter, fmtNum, paceWindows, recentRate, spanShort, dualMeter, fmtMs, routingHealth, gradientRule, statusBar\nTop-level deps: ui, providerText, availability, totalChars, routeMeta, proxyInfo, lastExit, signedMs, standby, skippedModels, keyScope, modelScope, exploration
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 105"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "statusLinesNow" "lib/gateway/availability.js"; then
    warn "rolling back step 105..."
    restore_backup "$SRC_FILE" 105 || true
    restore_backup "lib/gateway/availability.js" 105 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 105 (statusLinesNow); aborted"
  fi
  STEP_DONE=105
  save_state
fi

# ---- step 106/117: freeze (cost=37.3 | dest=+agent/freeze.js | closures: timer->state, running->state, est->state, lines->state | 8L, gain=0.11) ----
#   - timer: state (mutated inside function -> needs shared state export)
#   - running: state (mutated inside function -> needs shared state export)
#   - est: state (not in scope at all call sites -> export as state)
#   - lines: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 106 ]]; then
  log "Step 106/117: freeze -> +agent/freeze.js"
  backup_file "$SRC_FILE" 106
  backup_file "lib/agent/freeze.js" 106 || true
  bun ./tools/move-function.js "repl.js" "freeze" --lift-state="freeze:timer,running,est,lines" --move
  git add -- "$SRC_FILE" "lib/agent/freeze.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: freeze  repl.js -> +agent/freeze.js"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: freeze (8L, cost 37.3, gain 0.11)\n  from repl.js:983-990\n  to   lib/agent/freeze.js (new)\n\nLifted along:\n  - timer (state): mutated inside function -> needs shared state export\n  - running (state): mutated inside function -> needs shared state export\n  - est (state): not in scope at all call sites -> export as state\n  - lines (state): not in scope at all call sites -> export as state\n\nImports touched: clearTimeout
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 106"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "freeze" "lib/agent/freeze.js"; then
    warn "rolling back step 106..."
    restore_backup "$SRC_FILE" 106 || true
    restore_backup "lib/agent/freeze.js" 106 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 106 (freeze); aborted"
  fi
  STEP_DONE=106
  save_state
fi

# ---- step 107/117: persistState (cost=40.5 | dest=session/session-cache (ex) | closures: agent->state, opts->state, realRoot->state, startRoot->state, envNames->state, cacheKey->state | 23L, gain=0.17) ----
#   - agent: state (not in scope at all call sites -> export as state)
#   - opts: state (not in scope at all call sites -> export as state)
#   - realRoot: state (not in scope at all call sites -> export as state)
#   - startRoot: state (not in scope at all call sites -> export as state)
#   - envNames: state (not in scope at all call sites -> export as state)
#   - cacheKey: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 107 ]]; then
  log "Step 107/117: persistState -> session/session-cache (ex)"
  backup_file "$SRC_FILE" 107
  backup_file "lib/session/session-cache.js" 107 || true
  bun ./tools/move-function.js "repl.js" "persistState" --lift-state="persistState:agent,opts,realRoot,startRoot,envNames,cacheKey" --move
  git add -- "$SRC_FILE" "lib/session/session-cache.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: persistState  repl.js -> session/session-cache (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: persistState (23L, cost 40.5, gain 0.17)\n  from repl.js:5381-5403\n  to   lib/session/session-cache.js (existing)\n\nLifted along:\n  - agent (state): not in scope at all call sites -> export as state\n  - opts (state): not in scope at all call sites -> export as state\n  - realRoot (state): not in scope at all call sites -> export as state\n  - startRoot (state): not in scope at all call sites -> export as state\n  - envNames (state): not in scope at all call sites -> export as state\n  - cacheKey (state): not in scope at all call sites -> export as state\n\nImports touched: pickSettings, captureEnv, writeEnvRecord, saveSessionState\nTop-level deps: skippedModels, ui, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 107"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "persistState" "lib/session/session-cache.js"; then
    warn "rolling back step 107..."
    restore_backup "$SRC_FILE" 107 || true
    restore_backup "lib/session/session-cache.js" 107 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 107 (persistState); aborted"
  fi
  STEP_DONE=107
  save_state
fi

# ---- step 108/117: fixKeyless (cost=42.8 | dest=gateway/ip-fix (ex) | closures: repl->state, gateway->state, recheckAfterIpChange->state, makeExploreClient->state | 74L, gain=0.60) ----
#   ! dep stays in source: modelStrength (mover must keep/rewrite import)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - recheckAfterIpChange: state (not in scope at all call sites -> export as state)
#   - makeExploreClient: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 108 ]]; then
  log "Step 108/117: fixKeyless -> gateway/ip-fix (ex)"
  backup_file "$SRC_FILE" 108
  backup_file "lib/gateway/ip-fix.js" 108 || true
  bun ./tools/move-function.js "repl.js" "fixKeyless" --lift-state="fixKeyless:repl,gateway,recheckAfterIpChange,makeExploreClient" --move
  git add -- "$SRC_FILE" "lib/gateway/ip-fix.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: fixKeyless  repl.js -> gateway/ip-fix (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: fixKeyless (74L, cost 42.8, gain 0.60)\n  from repl.js:4921-4994\n  to   lib/gateway/ip-fix.js (existing)\n\nLifted along:\n  - repl (state): mutated outside function -> shared mutable state across scopes\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - recheckAfterIpChange (state): not in scope at all call sites -> export as state\n  - makeExploreClient (state): not in scope at all call sites -> export as state\n\nImports touched: waveNote, externalIp, red, note, setKeyProxy, newExit, torHost, PrintError, exitAfterNewnym, noteIpChange, emit, ipChangePanel, setTimeout, clearCooldowns, clearTimeout, loadAvailability, dim\nTop-level deps: tui, modelStrength, availability
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 108"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "fixKeyless" "lib/gateway/ip-fix.js"; then
    warn "rolling back step 108..."
    restore_backup "$SRC_FILE" 108 || true
    restore_backup "lib/gateway/ip-fix.js" 108 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 108 (fixKeyless); aborted"
  fi
  STEP_DONE=108
  save_state
fi

# ---- step 109/117: autoProxy (cost=50.5 | dest=gateway/ip-fix (ex) | closures: opts->state, autoProxyBusy->state, gateway->state, ipLimitedAt->state, loadProxy->state, direct->state, autoProxyUnreachable->state | 43L, gain=0.36) ----
#   - opts: state (not in scope at all call sites -> export as state)
#   - autoProxyBusy: state (mutated inside function -> needs shared state export)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - ipLimitedAt: state (not in scope at all call sites -> export as state)
#   - loadProxy: state (not in scope at all call sites -> export as state)
#   - direct: state (not in scope at all call sites -> export as state)
#   - autoProxyUnreachable: state (mutated inside function -> needs shared state export)
if [[ "${STEP_DONE:-0}" -lt 109 ]]; then
  log "Step 109/117: autoProxy -> gateway/ip-fix (ex)"
  backup_file "$SRC_FILE" 109
  backup_file "lib/gateway/ip-fix.js" 109 || true
  bun ./tools/move-function.js "repl.js" "autoProxy" --lift-state="autoProxy:opts,autoProxyBusy,gateway,ipLimitedAt,loadProxy,direct,autoProxyUnreachable" --move
  git add -- "$SRC_FILE" "lib/gateway/ip-fix.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: autoProxy  repl.js -> gateway/ip-fix (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: autoProxy (43L, cost 50.5, gain 0.36)\n  from repl.js:4459-4501\n  to   lib/gateway/ip-fix.js (existing)\n\nLifted along:\n  - opts (state): not in scope at all call sites -> export as state\n  - autoProxyBusy (state): mutated inside function -> needs shared state export\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - ipLimitedAt (state): not in scope at all call sites -> export as state\n  - loadProxy (state): not in scope at all call sites -> export as state\n  - direct (state): not in scope at all call sites -> export as state\n  - autoProxyUnreachable (state): mutated inside function -> needs shared state export\n\nImports touched: anonProxy, ipLimitedPlatforms, ipProxyReleases, setKeyProxy, emit, ipProxyTargets, proxied, runCommand\nTop-level deps: proxyInfo, availability
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 109"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "autoProxy" "lib/gateway/ip-fix.js"; then
    warn "rolling back step 109..."
    restore_backup "$SRC_FILE" 109 || true
    restore_backup "lib/gateway/ip-fix.js" 109 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 109 (autoProxy); aborted"
  fi
  STEP_DONE=109
  save_state
fi

# ---- step 110/117: keylessProxy (cost=50.5 | dest=gateway/ip-fix (ex) | closures: gateway->state, opts->state, fixKeyless->state, repl->state, loadProxy->state | 45L, gain=0.31) ----
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - opts: state (not in scope at all call sites -> export as state)
#   - fixKeyless: state (not in scope at all call sites -> export as state)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - loadProxy: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 110 ]]; then
  log "Step 110/117: keylessProxy -> gateway/ip-fix (ex)"
  backup_file "$SRC_FILE" 110
  backup_file "lib/gateway/ip-fix.js" 110 || true
  bun ./tools/move-function.js "repl.js" "keylessProxy" --lift-state="keylessProxy:gateway,opts,fixKeyless,repl,loadProxy" --move
  git add -- "$SRC_FILE" "lib/gateway/ip-fix.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: keylessProxy  repl.js -> gateway/ip-fix (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: keylessProxy (45L, cost 50.5, gain 0.31)\n  from repl.js:5002-5046\n  to   lib/gateway/ip-fix.js (existing)\n\nLifted along:\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - opts (state): not in scope at all call sites -> export as state\n  - fixKeyless (state): not in scope at all call sites -> export as state\n  - repl (state): mutated outside function -> shared mutable state across scopes\n  - loadProxy (state): not in scope at all call sites -> export as state\n\nImports touched: red, anonProxy, loadAvailability, routedAll, note, setKeyProxy, emit, ipCandidates, waveNote, fitTable, pctCell, untilText, dim, runCommand, clearCooldowns\nTop-level deps: proxyInfo, availability, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 110"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "keylessProxy" "lib/gateway/ip-fix.js"; then
    warn "rolling back step 110..."
    restore_backup "$SRC_FILE" 110 || true
    restore_backup "lib/gateway/ip-fix.js" 110 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 110 (keylessProxy); aborted"
  fi
  STEP_DONE=110
  save_state
fi

# ---- step 111/117: keyScopeCommand (cost=52.8 | dest=gateway/availability (ex) | closures: gateway->state, opts->state, client->state, repl->state, updateCtxWindow->state | 47L, gain=0.21) ----
#   ! dep stays in source: modelStrength (mover must keep/rewrite import)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - opts: state (not in scope at all call sites -> export as state)
#   - client: state (mutated outside function -> shared mutable state across scopes)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - updateCtxWindow: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 111 ]]; then
  log "Step 111/117: keyScopeCommand -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 111
  backup_file "lib/gateway/availability.js" 111 || true
  bun ./tools/move-function.js "repl.js" "keyScopeCommand" --lift-state="keyScopeCommand:gateway,opts,client,repl,updateCtxWindow" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: keyScopeCommand  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: keyScopeCommand (47L, cost 52.8, gain 0.21)\n  from repl.js:5054-5100\n  to   lib/gateway/availability.js (existing)\n\nLifted along:\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - opts (state): not in scope at all call sites -> export as state\n  - client (state): mutated outside function -> shared mutable state across scopes\n  - repl (state): mutated outside function -> shared mutable state across scopes\n  - updateCtxWindow (state): not in scope at all call sites -> export as state\n\nImports touched: red, parseKeyScope, note, loadKeyData, modelsOfKeys, loadAvailability, kindsText, waveNote, fitTable, probeBrief\nTop-level deps: keyScope, tui, keyIdsCache, availability, modelStrength, exploration, skippedModels, control
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 111"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "keyScopeCommand" "lib/gateway/availability.js"; then
    warn "rolling back step 111..."
    restore_backup "$SRC_FILE" 111 || true
    restore_backup "lib/gateway/availability.js" 111 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 111 (keyScopeCommand); aborted"
  fi
  STEP_DONE=111
  save_state
fi

# ---- step 112/117: exploreKeylessAgain (cost=55.5 | dest=gateway/availability (ex) | closures: gateway->state, refreshExplored->state, makeExploreClient->state, deepFor->state, diagnoseModel->state, exploreEvent->state, exploreLanes->state | 44L, gain=0.24) ----
#   ! dep stays in source: exploreOrder (mover must keep/rewrite import)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - refreshExplored: state (not in scope at all call sites -> export as state)
#   - makeExploreClient: state (not in scope at all call sites -> export as state)
#   - deepFor: state (not in scope at all call sites -> export as state)
#   - diagnoseModel: state (not in scope at all call sites -> export as state)
#   - exploreEvent: state (not in scope at all call sites -> export as state)
#   - exploreLanes: state (mutated inside function -> needs shared state export)
if [[ "${STEP_DONE:-0}" -lt 112 ]]; then
  log "Step 112/117: exploreKeylessAgain -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 112
  backup_file "lib/gateway/availability.js" 112 || true
  bun ./tools/move-function.js "repl.js" "exploreKeylessAgain" --lift-state="exploreKeylessAgain:gateway,refreshExplored,makeExploreClient,deepFor,diagnoseModel,exploreEvent,exploreLanes" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: exploreKeylessAgain  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: exploreKeylessAgain (44L, cost 55.5, gain 0.24)\n  from repl.js:4523-4566\n  to   lib/gateway/availability.js (existing)\n\nLifted along:\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - refreshExplored (state): not in scope at all call sites -> export as state\n  - makeExploreClient (state): not in scope at all call sites -> export as state\n  - deepFor (state): not in scope at all call sites -> export as state\n  - diagnoseModel (state): not in scope at all call sites -> export as state\n  - exploreEvent (state): not in scope at all call sites -> export as state\n  - exploreLanes (state): mutated inside function -> needs shared state export\n\nImports touched: loadAvailability, Exploration, Ratings, emit, isTransientProbe\nTop-level deps: availability, exploration, ratings, inKeyScope, exploreOrder, tui, lastExit
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 112"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "exploreKeylessAgain" "lib/gateway/availability.js"; then
    warn "rolling back step 112..."
    restore_backup "$SRC_FILE" 112 || true
    restore_backup "lib/gateway/availability.js" 112 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 112 (exploreKeylessAgain); aborted"
  fi
  STEP_DONE=112
  save_state
fi

# ---- step 113/117: considerTakeover (cost=88.3 | dest=agent/loop-control (ex) | closures: opts->state, takeover->state, repl->state, agent->state, makeClient->state, client->state, updateCtxWindow->state | 68L, gain=0.19) ----
#   ! dep stays in source: modelStrength, strengthColor (mover must keep/rewrite import)
#   - opts: state (not in scope at all call sites -> export as state)
#   - takeover: state (not in scope at all call sites -> export as state)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - agent: state (not in scope at all call sites -> export as state)
#   - makeClient: state (not in scope at all call sites -> export as state)
#   - client: state (mutated outside function -> shared mutable state across scopes)
#   - updateCtxWindow: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 113 ]]; then
  log "Step 113/117: considerTakeover -> agent/loop-control (ex)"
  backup_file "$SRC_FILE" 113
  backup_file "lib/agent/loop-control.js" 113 || true
  bun ./tools/move-function.js "repl.js" "considerTakeover" --lift-state="considerTakeover:opts,takeover,repl,agent,makeClient,client,updateCtxWindow" --move
  git add -- "$SRC_FILE" "lib/agent/loop-control.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: considerTakeover  repl.js -> agent/loop-control (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: considerTakeover (68L, cost 88.3, gain 0.19)\n  from repl.js:5105-5172\n  to   lib/agent/loop-control.js (existing)\n\nLifted along:\n  - opts (state): not in scope at all call sites -> export as state\n  - takeover (state): not in scope at all call sites -> export as state\n  - repl (state): mutated outside function -> shared mutable state across scopes\n  - agent (state): not in scope at all call sites -> export as state\n  - makeClient (state): not in scope at all call sites -> export as state\n  - client (state): mutated outside function -> shared mutable state across scopes\n  - updateCtxWindow (state): not in scope at all call sites -> export as state\n\nImports touched: betterReason, card, dim, ARROWS, ACCENT, WARN, buildHandoff, HANDOFF_MODEL, setTimeout, TOOLS, toolAllowed, stepText, clearTimeout, emit, ERROR, SPENT, OK, SLATE\nTop-level deps: inKeyScope, modelStrength, availability, bold, fgHex, strengthColor, tierOf, oneLine, control, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 113"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "considerTakeover" "lib/agent/loop-control.js"; then
    warn "rolling back step 113..."
    restore_backup "$SRC_FILE" 113 || true
    restore_backup "lib/agent/loop-control.js" 113 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 113 (considerTakeover); aborted"
  fi
  STEP_DONE=113
  save_state
fi

# ---- step 114/117: watchPace (cost=91.0 | dest=gateway/availability (ex) | closures: ipSeen->state, exhaustSeen->state, autoProxyBusy->state, paceTicks->state, autoProxy->state, mitigateDeadKeys->state, refreshRouteQueue->state, autoExit->state, paceSeen->state, gateway->state, repl->state, AVAILABILITY_REFRESH_MS->state | 42L, gain=0.18) ----
#   - ipSeen: state (not in scope at all call sites -> export as state)
#   - exhaustSeen: state (not in scope at all call sites -> export as state)
#   - autoProxyBusy: state (mutated outside function -> shared mutable state across scopes)
#   - paceTicks: state (mutated inside function -> needs shared state export)
#   - autoProxy: state (not in scope at all call sites -> export as state)
#   - mitigateDeadKeys: state (not in scope at all call sites -> export as state)
#   - refreshRouteQueue: state (not in scope at all call sites -> export as state)
#   - autoExit: state (not in scope at all call sites -> export as state)
#   - paceSeen: state (not in scope at all call sites -> export as state)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - AVAILABILITY_REFRESH_MS: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 114 ]]; then
  log "Step 114/117: watchPace -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 114
  backup_file "lib/gateway/availability.js" 114 || true
  bun ./tools/move-function.js "repl.js" "watchPace" --lift-state="watchPace:ipSeen,exhaustSeen,autoProxyBusy,paceTicks,autoProxy,mitigateDeadKeys,refreshRouteQueue,autoExit,paceSeen,gateway,repl,AVAILABILITY_REFRESH_MS" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: watchPace  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: watchPace (42L, cost 91.0, gain 0.18)\n  from repl.js:4755-4796\n  to   lib/gateway/availability.js (existing)\n\nLifted along:\n  - ipSeen (state): not in scope at all call sites -> export as state\n  - exhaustSeen (state): not in scope at all call sites -> export as state\n  - autoProxyBusy (state): mutated outside function -> shared mutable state across scopes\n  - paceTicks (state): mutated inside function -> needs shared state export\n  - autoProxy (state): not in scope at all call sites -> export as state\n  - mitigateDeadKeys (state): not in scope at all call sites -> export as state\n  - refreshRouteQueue (state): not in scope at all call sites -> export as state\n  - autoExit (state): not in scope at all call sites -> export as state\n  - paceSeen (state): not in scope at all call sites -> export as state\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - repl (state): mutated outside function -> shared mutable state across scopes\n  - AVAILABILITY_REFRESH_MS (state): not in scope at all call sites -> export as state\n\nImports touched: setTimeout, ipLimitedPlatforms, exhaustedByAddress, emit, kindsText, loadAvailability, untilText\nTop-level deps: availability, tui, exploration
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 114"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "watchPace" "lib/gateway/availability.js"; then
    warn "rolling back step 114..."
    restore_backup "$SRC_FILE" 114 || true
    restore_backup "lib/gateway/availability.js" 114 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 114 (watchPace); aborted"
  fi
  STEP_DONE=114
  save_state
fi

# ---- step 115/117: runToolLoop (cost=149.5 | dest=agent/loop-control (ex) | no closures | 362L, gain=0.14) ----
#   deps (moved earlier in this plan): checkStop, deliverBackground, requestWindow, livePanel, inKind, startSpinner, approveWrite
#   ! dep stays in source: chatRound, compactHook, touchesHarness, restartHook, setPhase, spawnAgent, approveSelf, confirmAst, showPanel (mover must keep/rewrite import)
if [[ "${STEP_DONE:-0}" -lt 115 ]]; then
  log "Step 115/117: runToolLoop -> agent/loop-control (ex)"
  backup_file "$SRC_FILE" 115
  backup_file "lib/agent/loop-control.js" 115 || true
  bun ./tools/move-function.js "repl.js" "runToolLoop" --move
  git add -- "$SRC_FILE" "lib/agent/loop-control.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: runToolLoop  repl.js -> agent/loop-control (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: runToolLoop (362L, cost 149.5, gain 0.14)\n  from repl.js:2725-3086\n  to   lib/agent/loop-control.js (existing)\n\nLifted along: none\n\nImports touched: agentConsole, agentLines, TOOLS, toolAllowed, harnessAvailable, writeCount, createProgress, profileFor, createCoverage, createStopGate, createReadStreak, stopLine, note, emit, fmtNum, elideToBudget, extractTextToolCalls, stripAnsi, toolCallLine, shouldNudge, dim, WRITE_TOOLS, needsApproval, fmtMs, colorArgs, colorResult, relPaths, ERROR, SHELL_VAR, toolLine, KINDS, editRejection, describeWrite, executeTool, toolLimits, capLines, numberedDiff, loadFile, toolResult, piped, colorContent, stopGateText, COMPACT_HINT_TOKENS, wantsChange\nTop-level deps: chatRound, DEFAULT_MAX_STALE, statsRef, checkStop, stoppedAgents, deliverBackground, takeoverHook, MAX_REPEAT_ROUNDS, spentTokens, requestWindow, chooseRef, compactHook, ctxWindowNow, shellLeft, ROUND_GRACE, tui, bgAgents, NUDGE, MAX_NUDGES, control, NEVER_CACHED, touchesHarness, livePanel, inKind, restartHook, setPhase, spawnAgent, startSpinner, approveSelf, approveWrite, shellRun, shellUi, confirmAst, changes, underRoot, split, showPanel, ui, prefillHook
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 115"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "runToolLoop" "lib/agent/loop-control.js"; then
    warn "rolling back step 115..."
    restore_backup "$SRC_FILE" 115 || true
    restore_backup "lib/agent/loop-control.js" 115 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 115 (runToolLoop); aborted"
  fi
  STEP_DONE=115
  save_state
fi

# ---- step 116/117: runLineNow (cost=772.0 | dest=agent/tool-requests (ex) | closures: opts->state, forEach->state, agent->state, saveSession->state, repl->state, refreshGit->state, gateway->state, loadProxy->state, autoProxy->state, keylessProxy->state, recheckAfterIpChange->state, showBanner->state, aboutRows->state, realRoot->state, startedAt->state, endpoint->state, setMode->state, startControl->state, cacheKey->state, envNames->state, gatewayView->state, keyScopeCommand->state, refreshExplored->state, makeExploreClient->state, diagnoseModel->state, exploreEvent->state, exploreLanes->state, backgroundReport->state, deepFor->state, rememberModel->state, updateCtxWindow->state, refreshStandby->state, runLine->state, gatewayHeaders->state, copyText->state, confirmRun->state, askUser->state, attachStore->state | 1566L, gain=0.23) ----
#   deps (moved earlier in this plan): flushState, proxyText, resolveDir, gatherProjectContext, setVerbose, sessionsCommand, ollamaModels, watchNet, requestWindow, modelInfo, exhaustedPlatforms, isExhaustedError, skipModel, isUpstreamFailure, servedVia, isModelGlob, thinkNote, listWidth, compactTable, totalChars, renderExport, pickClipboardTool, sessionName, runToolLoop, rollbackTurn, attachFiles, applyFileBlocks
#   ! dep stays in source: retargetHarness, restartHook, setPhase, showModelList, strengthColor, exploreOrder, skipModels, unskipModels, cleanupSkips, modelsForGlob, withDelegateNote, delegateCandidates, routeTarget, compactHook, stepLog, localTrace, handoffHook, chatRound (mover must keep/rewrite import)
#   - opts: state (not in scope at all call sites -> export as state)
#   - forEach: state (not in scope at all call sites -> export as state)
#   - agent: state (not in scope at all call sites -> export as state)
#   - saveSession: state (not in scope at all call sites -> export as state)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - refreshGit: state (not in scope at all call sites -> export as state)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - loadProxy: state (not in scope at all call sites -> export as state)
#   - autoProxy: state (not in scope at all call sites -> export as state)
#   - keylessProxy: state (not in scope at all call sites -> export as state)
#   - recheckAfterIpChange: state (not in scope at all call sites -> export as state)
#   - showBanner: state (not in scope at all call sites -> export as state)
#   - aboutRows: state (not in scope at all call sites -> export as state)
#   - realRoot: state (not in scope at all call sites -> export as state)
#   - startedAt: state (not in scope at all call sites -> export as state)
#   - endpoint: state (not in scope at all call sites -> export as state)
#   - setMode: state (not in scope at all call sites -> export as state)
#   - startControl: state (mutated outside function -> shared mutable state across scopes)
#   - cacheKey: state (not in scope at all call sites -> export as state)
#   - envNames: state (not in scope at all call sites -> export as state)
#   - gatewayView: state (not in scope at all call sites -> export as state)
#   - keyScopeCommand: state (not in scope at all call sites -> export as state)
#   - refreshExplored: state (not in scope at all call sites -> export as state)
#   - makeExploreClient: state (not in scope at all call sites -> export as state)
#   - diagnoseModel: state (not in scope at all call sites -> export as state)
#   - exploreEvent: state (not in scope at all call sites -> export as state)
#   - exploreLanes: state (mutated inside function -> needs shared state export)
#   - backgroundReport: state (not in scope at all call sites -> export as state)
#   - deepFor: state (not in scope at all call sites -> export as state)
#   - rememberModel: state (not in scope at all call sites -> export as state)
#   - updateCtxWindow: state (not in scope at all call sites -> export as state)
#   - refreshStandby: state (not in scope at all call sites -> export as state)
#   - runLine: state (not in scope at all call sites -> export as state)
#   - gatewayHeaders: state (not in scope at all call sites -> export as state)
#   - copyText: state (not in scope at all call sites -> export as state)
#   - confirmRun: state (not in scope at all call sites -> export as state)
#   - askUser: state (not in scope at all call sites -> export as state)
#   - attachStore: state (not in scope at all call sites -> export as state)
if [[ "${STEP_DONE:-0}" -lt 116 ]]; then
  log "Step 116/117: runLineNow -> agent/tool-requests (ex)"
  backup_file "$SRC_FILE" 116
  backup_file "lib/agent/tool-requests.js" 116 || true
  bun ./tools/move-function.js "repl.js" "runLineNow" --lift-state="runLineNow:opts,forEach,agent,saveSession,repl,refreshGit,gateway,loadProxy,autoProxy,keylessProxy,recheckAfterIpChange,showBanner,aboutRows,realRoot,startedAt,endpoint,setMode,startControl,cacheKey,envNames,gatewayView,keyScopeCommand,refreshExplored,makeExploreClient,diagnoseModel,exploreEvent,exploreLanes,backgroundReport,deepFor,rememberModel,updateCtxWindow,refreshStandby,runLine,gatewayHeaders,copyText,confirmRun,askUser,attachStore" --move
  git add -- "$SRC_FILE" "lib/agent/tool-requests.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: runLineNow  repl.js -> agent/tool-requests (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: runLineNow (1566L, cost 772.0, gain 0.23)\n  from repl.js:5736-7301\n  to   lib/agent/tool-requests.js (existing)\n\nLifted along:\n  - opts (state): not in scope at all call sites -> export as state\n  - forEach (state): not in scope at all call sites -> export as state\n  - agent (state): not in scope at all call sites -> export as state\n  - saveSession (state): not in scope at all call sites -> export as state\n  - repl (state): mutated outside function -> shared mutable state across scopes\n  - refreshGit (state): not in scope at all call sites -> export as state\n  - gateway (state): mutated outside function -> shared mutable state across scopes\n  - loadProxy (state): not in scope at all call sites -> export as state\n  - autoProxy (state): not in scope at all call sites -> export as state\n  - keylessProxy (state): not in scope at all call sites -> export as state\n  - recheckAfterIpChange (state): not in scope at all call sites -> export as state\n  - showBanner (state): not in scope at all call sites -> export as state\n  - aboutRows (state): not in scope at all call sites -> export as state\n  - realRoot (state): not in scope at all call sites -> export as state\n  - startedAt (state): not in scope at all call sites -> export as state\n  - endpoint (state): not in scope at all call sites -> export as state\n  - setMode (state): not in scope at all call sites -> export as state\n  - startControl (state): mutated outside function -> shared mutable state across scopes\n  - cacheKey (state): not in scope at all call sites -> export as state\n  - envNames (state): not in scope at all call sites -> export as state\n  - gatewayView (state): not in scope at all call sites -> export as state\n  - keyScopeCommand (state): not in scope at all call sites -> export as state\n  - refreshExplored (state): not in scope at all call sites -> export as state\n  - makeExploreClient (state): not in scope at all call sites -> export as state\n  - diagnoseModel (state): not in scope at all call sites -> export as state\n  - exploreEvent (state): not in scope at all call sites -> export as state\n  - exploreLanes (state): mutated inside function -> needs shared state export\n  - backgroundReport (state): not in scope at all call sites -> export as state\n  - deepFor (state): not in scope at all call sites -> export as state\n  - rememberModel (state): not in scope at all call sites -> export as state\n  - updateCtxWindow (state): not in scope at all call sites -> export as state\n  - refreshStandby (state): not in scope at all call sites -> export as state\n  - runLine (state): not in scope at all call sites -> export as state\n  - gatewayHeaders (state): not in scope at all call sites -> export as state\n  - copyText (state): not in scope at all call sites -> export as state\n  - confirmRun (state): not in scope at all call sites -> export as state\n  - askUser (state): not in scope at all call sites -> export as state\n  - attachStore (state): not in scope at all call sites -> export as state\n\nImports touched: resetJournal, runCommand, undoJournal, note, keysText, piped, ACCENT, keySectionTitles, panel, helpPanel, clearTimeout, ownSockets, annotateRates, setTimeout, pollDelay, red, setProxyEnabled, emit, noteIpChange, waveNote, exitIp, newExit, torHost, PrintError, exitAfterNewnym, ipChangePanel, externalIp, ipGroups, measure, fmtMs, getpid, keyValue, fileMode, S_IFDIR, addRoot, routeLine, fmtNum, MODES, MODE_INFO, dim, listSavedSessions, listSessions, sessionKey, readSession, getenv, loadSessionState, forgetEnvRecord, envText, readEnvRecord, loadTheme, saveTheme, THEME_ENTRIES, themeListLine, funnyName, OllamaClient, readingPrompt, parseReading, buildTriageHandoff, loadKeyData, formatUsageWhichKeyRegainsQuota, eventsText, UsageStats, readUsage, quotaData, quotaPanel, quotaText, formatMeta, formatGatewayCanIKeepGoing, formatModelWhenDoesItComeBack, card, ratingCell, rateOf, loadAvailability, sortByRating, Exploration, Ratings, deepBudget, SPENT, costText, fitTable, probeCells, ARROWS, modelStatusTable, ttyGetWinSize, untilText, skipNote, saveSessionState, kindsText, backText, listSkills, skillDirs, skillMarker, findSkill, skillMessage, SETTINGS, setSetting, unsetSetting, settingsPath, globalSettings, configDir, formatTable, plainModel, KINDS, findPeers, memoryLines, HANDOFF_MODEL, lastBrief, expandHome, unquote, getcwd, fopen, briefSize, relPaths, traceChat, briefFrom, storeBrief, exploreProject, buildBrief, TOOLS, wrapHanging, loadFile, contextUsage, toolAllowed, renderContextUsage, isToolMessage, summarizeToolCalls, parseContextArgs, messageSelection, messageText, summarizeMessages, popen, repairTurn, looksLikeBindingPrompt, bindingContext, namedFiles, PLAN_NOTE, repeatsChange, isBareContinue, continueStatus, WRITE_TOOLS, CONTINUE_ROUNDS, loadModalities, modalityOf, elideOldTurns, writeCount, directEdit\nTop-level deps: flushState, tui, HELP_TEXT, HELP_SECTIONS, split, net, paneLines, proxyInfo, proxyText, availability, lastExit, panels, SESSION_T0, resolveDir, retargetHarness, control, isDefaultSystem, formatSystemPrompt, systemNotes, gatherProjectContext, setVerbose, ui, restartHook, sessionsCommand, ollamaModels, watchNet, setPhase, usageSession, gatewayRef, requestWindow, spentTokens, routeMeta, unavailableModels, modelNamesCache, showModelList, modelScope, fgHex, strengthColor, tierOf, lastSweep, bold, exploration, ratings, inKeysOnly, modelInfo, exploreOrder, panelInner, inKeyScope, getFilteredModels, likelyModels, standbyReady, standby, standbyHook, modelName, exhaustedPlatforms, skipError, isExhaustedError, skipModel, skipRetryMs, SKIP_COOLDOWN_MS, isUpstreamFailure, skipModels, servedVia, skippedModels, unskipModels, cleanupSkips, hopText, keyScope, isModelGlob, modelsForGlob, modelCycle, thinkNote, listWidth, compactTable, bgAgents, delegateKey, withDelegateNote, delegates, delegateCache, lastDelegate, delegateCandidates, delegateNotesOn, ROUTE_AXES, routeTarget, compactHook, ctxWindowNow, stepLog, localTrace, handoffHook, statsRef, totalChars, renderExport, pickClipboardTool, sessionName, runToolLoop, chatRound, rollbackTurn, attachFiles, stopRequested, stopKeys, applyFileBlocks
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 116"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "runLineNow" "lib/agent/tool-requests.js"; then
    warn "rolling back step 116..."
    restore_backup "$SRC_FILE" 116 || true
    restore_backup "lib/agent/tool-requests.js" 116 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 116 (runLineNow); aborted"
  fi
  STEP_DONE=116
  save_state
fi

# ---- step 117/117: main (cost=990.5 | dest=gateway/availability (ex) | no closures | 3794L, gain=1.61) ----
#   deps (moved earlier in this plan): parseArgs, sessionsCommand, watchNet, skipModel, logUsage, catalogId, livePanel, modelInfo, ollamaModels, thinkNote, inKind, gatherProjectContext, approveWrite, omitToolsFor, runToolLoop, asksForChange, retryMs, withAvailability, flushState, proxyText, resolveDir, setVerbose, requestWindow, exhaustedPlatforms, isExhaustedError, isUpstreamFailure, servedVia, isModelGlob, listWidth, compactTable, totalChars, renderExport, pickClipboardTool, sessionName, rollbackTurn, attachFiles, applyFileBlocks, mirrorPanel, abortSubAgents, completeArgs, flushLive, removeSnapshot, prepareSwitch, prepareRestart, parentPid, purgeSnapshots, netRoute
#   ! dep stays in source: initHarness, snapshotHarness, setPhase, paneSoon, strengthColor, exploreOrder, modelStrength, retargetHarness, withDelegateNote, showPanel, approveSelf, confirmAst, restartHook, showModelList, skipModels, unskipModels, cleanupSkips, modelsForGlob, delegateCandidates, routeTarget, compactHook, stepLog, localTrace, handoffHook, chatRound, statusPane (mover must keep/rewrite import)
if [[ "${STEP_DONE:-0}" -lt 117 ]]; then
  log "Step 117/117: main -> gateway/availability (ex)"
  backup_file "$SRC_FILE" 117
  backup_file "lib/gateway/availability.js" 117 || true
  bun ./tools/move-function.js "repl.js" "main" --move
  git add -- "$SRC_FILE" "lib/gateway/availability.js" 2>/dev/null || git add -A
  commit_msg_subject="migrate: main  repl.js -> gateway/availability (ex)"
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: main (3794L, cost 990.5, gain 1.61)\n  from repl.js:4095-7888\n  to   lib/gateway/availability.js (existing)\n\nLifted along: none\n\nImports touched: ShellUi, startShellUi, exit, adoptLegacySession, sessionKey, loadSessionState, applySettings, relevantEnv, restoreEnv, readEnvRecord, getenv, realpath, Agent, addRoot, listSessions, getpid, funnyName, setLogName, startBridge, PrintError, GeminiClient, OpenAIClient, OllamaClient, UsageStats, proxied, estimateCost, spentModels, TRAIL_SKIP_MS, spentPlatforms, isHarnessError, emit, rateOf, loadAvailability, reportText, gatewayReport, proxySettings, measure, pickNext, probeModel, siblingsOf, fmtMs, dim, isTransientProbe, card, WARN, SHELL_STRING, ERROR, CYAN, FUCHSIA, ACCENT, runCommand, setTimeout, anonProxy, ipLimitedPlatforms, ipProxyReleases, setKeyProxy, ipProxyTargets, clearTimeout, Exploration, Ratings, clearCooldowns, tightestLimit, loadRouteQueue, keylessLimited, externalIp, ipGroups, newExit, torHost, exitAfterNewnym, ipChangeParts, ipChangePanel, noteIpChange, exhaustedByAddress, kindsText, untilText, sortByRating, fitTable, ratingCell, probeBrief, fmtNum, pctCell, waveNote, diagnose, deepBudget, red, routedAll, ipCandidates, parseKeyScope, loadKeyData, modelsOfKeys, betterReason, ARROWS, buildHandoff, HANDOFF_MODEL, TOOLS, toolAllowed, stepText, SPENT, OK, SLATE, ProviderFallback, Gateway, trimLogs, loadCooldowns, pickModel, popen, stdout, SessionLog, sessionFile, Transcript, sessionDir, SessionStore, loadFile, pickSettings, captureEnv, writeEnvRecord, saveSessionState, aboutRowsOf, shortPath, MODE_INFO, banner, piped, isatty, queryCapabilities, Tui, enableCapabilities, gradientRule, replayChunks, stripAnsi, needsApproval, numberedDiff, astDetail, writeCount, isCommentOnly, shouldRetryItem, itemMissed, quotaMark, limitsText, limitedText, resetJournal, undoJournal, keysText, keySectionTitles, panel, helpPanel, ownSockets, annotateRates, pollDelay, setProxyEnabled, exitIp, keyValue, fileMode, S_IFDIR, routeLine, MODES, listSavedSessions, readSession, forgetEnvRecord, envText, loadTheme, saveTheme, THEME_ENTRIES, themeListLine, readingPrompt, parseReading, buildTriageHandoff, formatUsageWhichKeyRegainsQuota, eventsText, readUsage, quotaData, quotaPanel, quotaText, formatMeta, formatGatewayCanIKeepGoing, formatModelWhenDoesItComeBack, costText, probeCells, modelStatusTable, ttyGetWinSize, skipNote, backText, listSkills, skillDirs, skillMarker, findSkill, skillMessage, SETTINGS, setSetting, unsetSetting, settingsPath, globalSettings, configDir, formatTable, plainModel, KINDS, findPeers, memoryLines, lastBrief, expandHome, unquote, getcwd, fopen, briefSize, relPaths, traceChat, briefFrom, storeBrief, exploreProject, buildBrief, wrapHanging, contextUsage, renderContextUsage, isToolMessage, summarizeToolCalls, parseContextArgs, messageSelection, messageText, summarizeMessages, repairTurn, looksLikeBindingPrompt, bindingContext, namedFiles, PLAN_NOTE, repeatsChange, isBareContinue, continueStatus, WRITE_TOOLS, CONTINUE_ROUNDS, loadModalities, modalityOf, elideOldTurns, directEdit, reportPanel, AttachStore, ChatREPL, readClipboardImage, readAttachmentFile, maskValue, nextMode, buildKnowledge, exec, getenviron, rmSync, ControlSocket, green, remoteMark, remoteText, panelTheme, STOPS, NUMBERS, TOKENS, TOOL_COLORS, onThemeChange, netState, netCards, inspectPayload, paceWindows, recentRate, spanShort, changedKeys, controlNote, Failover, signal, startLagWatch\nTop-level deps: parseArgs, shellUi, sessionsCommand, ui, skippedModels, completionOllama, initHarness, snapshotHarness, statsRef, paneAgent, paneOpts, setPhase, watchNet, proxyInfo, usageAttempt, skipModel, availability, logUsage, ratings, gatewayRef, catalogId, standby, standbyHook, tui, ctxWindowNow, STANDBY_TTL_MS, inKeyScope, exploration, siblingHook, control, paneSoon, oneLine, livePanel, standbyReady, bold, fgHex, strengthColor, tierOf, exploreOrder, lastExit, directTrials, routeQueue, panelInner, modelInfo, modelStrength, keyScope, keyIdsCache, takeoverHook, ollamaModels, providerHook, providerNoted, modelNamesCache, thinkNote, usageSession, usageProvider, journal, journalN, retargetHarness, delegateNotesOn, delegationApplies, skillNotesOn, skillsApply, isDefaultSystem, withDelegateNote, removeFile, NOTOOLS_PROMPT, BRIDGE_PROMPT, formatSystemPrompt, TIPS, statusLines, inKind, gatherProjectContext, showPanel, phase, approveWrite, underRoot, approveSelf, confirmAst, shellRun, shellLeft, chooseRef, omitToolsFor, stopRequested, runToolLoop, asksForChange, autoSkipHook, skipError, skipRetryMs, retryMs, keysSort, withAvailability, routeMeta, projRoute, projTurns, flushState, HELP_TEXT, HELP_SECTIONS, split, net, paneLines, proxyText, panels, SESSION_T0, resolveDir, systemNotes, setVerbose, restartHook, requestWindow, spentTokens, unavailableModels, showModelList, modelScope, lastSweep, inKeysOnly, getFilteredModels, likelyModels, modelName, exhaustedPlatforms, isExhaustedError, SKIP_COOLDOWN_MS, isUpstreamFailure, skipModels, servedVia, unskipModels, cleanupSkips, hopText, isModelGlob, modelsForGlob, modelCycle, listWidth, compactTable, bgAgents, delegateKey, delegates, delegateCache, lastDelegate, delegateCandidates, ROUTE_AXES, routeTarget, compactHook, stepLog, localTrace, handoffHook, totalChars, renderExport, pickClipboardTool, sessionName, chatRound, rollbackTurn, attachFiles, stopKeys, applyFileBlocks, REPORT_COMMANDS, capturing, mirrorPanel, keepPanel, prefillHook, abortSubAgents, instantSources, completeArgs, flushLive, restarting, removeSnapshot, estimateTokens, prepareSwitch, prepareRestart, parentPid, RESTART_EXIT, purgeSnapshots, netRoute, changes, statusPane, failoverHook, activeSubClients
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 117"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" "main" "lib/gateway/availability.js"; then
    warn "rolling back step 117..."
    restore_backup "$SRC_FILE" 117 || true
    restore_backup "lib/gateway/availability.js" 117 || true
    if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 117 (main); aborted"
  fi
  STEP_DONE=117
  save_state
fi

# ---- rollback ----
rollback() {
  if [[ ! -f "$STATE_FILE" ]]; then
    fail "no state file at $STATE_FILE; nothing to roll back"
  fi
  # shellcheck disable=SC1090
  source "$STATE_FILE"
  log "Rolling back ${STEP_DONE:-0} step(s) (base=${BASE_COMMIT:-none}, commits=${MADE_COMMITS:-0})"
  if [[ "${MADE_COMMITS:-0}" -gt 0 ]]; then
    log "Resetting git history past ${MADE_COMMITS} commit(s)"
    git reset --hard "${BASE_COMMIT}" >/dev/null 2>&1 || git reset --soft HEAD~${MADE_COMMITS} >/dev/null 2>&1 || true
  fi
  for((s=1; s<=${STEP_DONE:-0}; s++)); do
    restore_backup "$SRC_FILE" "$s" || true
  done
  rm -f "$STATE_FILE"
  log "Rollback complete."
  if [[ -n "$(git status --porcelain 2>/dev/null || true)" ]]; then
    warn "working tree is dirty after rollback; review with: git status"
  fi
}

case "${1:-}" in
  rollback)
    rollback
    exit 0
    ;;
  "")
    init_state
    ;;
  *)
    echo "Usage: $0 [rollback]" >&2
    exit 2
    ;;
esac

log "Starting migration plan (117 steps)"

log "Migration complete: $STEP_DONE/117 steps, 7829 lines"
log "Commits made: $MADE_COMMITS (rollback with: $0 rollback)"
