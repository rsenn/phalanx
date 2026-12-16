#!/bin/sh
set -eu

# Migration plan for repl.js up to 25% of extractable lines (cheapest first, dependency-ordered)
# Target: 2514 / 10055 lines | Selected: 30 items (4350 lines, 43.3%)
# Usage: $0 [rollback]

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
STATE_DIR="$SCRIPT_DIR/.migration-state"
STATE_FILE="$STATE_DIR/state.env"
BACKUP_DIR="$STATE_DIR/backups"
SRC_FILE="repl.js"

shquote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\''/g")"; }
escape_sed() { printf '%s' "$1" | sed 's/[&|\\]/\\&/g'; }

log()  { printf "\033[36m[migrate]\033[0m %s\n" "$*"; }
warn() { printf "\033[33m[migrate]\033[0m %s\n" "$*" >&2; }
fail() { printf "\033[31m[migrate]\033[0m %s\n" "$*" >&2; exit 1; }

init_state() {
  if [ -f "$STATE_FILE" ]; then
    . "$STATE_FILE"
    log "Resuming migration (base=${BASE_COMMIT:-none}, step=${STEP_DONE:-0}/${TOTAL_STEPS:-?})"
    return 0
  fi
  mkdir -p "$BACKUP_DIR"
  BASE_COMMIT="$(git rev-parse HEAD 2>/dev/null || echo none)"
  STEP_DONE=0
  MADE_COMMITS=0
  TOTAL_STEPS=30
  printf 'BASE_COMMIT=%s\nSTEP_DONE=%s\nMADE_COMMITS=%s\nTOTAL_STEPS=%s\n' "$(shquote "$BASE_COMMIT")" "$STEP_DONE" "$MADE_COMMITS" "$TOTAL_STEPS" > "$STATE_FILE"
  log "Init state: base=$BASE_COMMIT, steps=$TOTAL_STEPS"
}

save_state() {
  printf 'BASE_COMMIT=%s\nSTEP_DONE=%s\nMADE_COMMITS=%s\nTOTAL_STEPS=%s\n' "$(shquote "$BASE_COMMIT")" "$STEP_DONE" "$MADE_COMMITS" "$TOTAL_STEPS" > "$STATE_FILE"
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
  local cmd="node --check %F && node --check %D"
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
  if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
    log "Resetting git history past ${MADE_COMMITS} commit(s)"
    git reset --hard "${BASE_COMMIT}" >/dev/null 2>&1 || git reset --soft HEAD~${MADE_COMMITS} >/dev/null 2>&1 || true
  fi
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
  "")
    init_state
    ;;
  *)
    echo "Usage: $0 [rollback]" >&2
    exit 2
    ;;
esac

log "Starting migration plan (30 steps)"

# ---- step 1/30: sessionsCommand ----
#   source: repl.js:4424-4456 (33L, fn)
#   dest:   tui/session-browser (ex) (existing lib file)
#   why:    cost=0.5 gain=1.73 net=26
#   lift:   none | imports: listSessions,sessionKey,pruneSessions,listSavedSessions,getenv,formatTable,ageText
if [ "${STEP_DONE:-0}" -lt 1 ]; then
  log "Step 1/30: sessionsCommand -> tui/session-browser (ex)"
  backup_file "$SRC_FILE" 1
  backup_file '/home/roman/Sources/phalanx/lib/tui/session-browser.js' 1 || true
  bun './tools/move-function.js' 'repl.js' 'sessionsCommand:lib/tui/session-browser.js' --move
  git add -- "$SRC_FILE" '/home/roman/Sources/phalanx/lib/tui/session-browser.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: sessionsCommand  repl.js -> tui/session-browser (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: sessionsCommand (33L, cost 0.5, gain 1.73)
  from repl.js:4424-4456
  to   /home/roman/Sources/phalanx/lib/tui/session-browser.js (existing)

Lifted along: none

Imports touched: listSessions, sessionKey, pruneSessions, listSavedSessions, getenv, formatTable, ageText
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 1"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'sessionsCommand' '/home/roman/Sources/phalanx/lib/tui/session-browser.js'; then
    warn "rolling back step 1..."
    restore_backup "$SRC_FILE" 1 || true
    restore_backup '/home/roman/Sources/phalanx/lib/tui/session-browser.js' 1 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 1 (sessionsCommand); aborted"
  fi
  STEP_DONE=1
  save_state
fi

# ---- step 2/30: gatherProjectContext ----
#   source: repl.js:3399-3429 (31L, fn)
#   dest:   project/file-refs (ex) (existing lib file)
#   why:    cost=0.5 gain=0.81 net=13
#   lift:   none | imports: readdir,SKIP_DIRS,fileMode,S_IFDIR,SOURCE_EXT,toRelativePath,loadFile | top-deps: gitIgnoredTopLevel
if [ "${STEP_DONE:-0}" -lt 2 ]; then
  log "Step 2/30: gatherProjectContext -> project/file-refs (ex)"
  backup_file "$SRC_FILE" 2
  backup_file 'lib/project/file-refs.js' 2 || true
  bun './tools/move-function.js' 'repl.js' 'gatherProjectContext:lib/project/file-refs.js' --move
  git add -- "$SRC_FILE" 'lib/project/file-refs.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: gatherProjectContext  repl.js -> project/file-refs (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: gatherProjectContext (31L, cost 0.5, gain 0.81)
  from repl.js:3399-3429
  to   lib/project/file-refs.js (existing)

Lifted along: none

Imports touched: readdir, SKIP_DIRS, fileMode, S_IFDIR, SOURCE_EXT, toRelativePath, loadFile
Top-level deps: gitIgnoredTopLevel
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 2"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'gatherProjectContext' 'lib/project/file-refs.js'; then
    warn "rolling back step 2..."
    restore_backup "$SRC_FILE" 2 || true
    restore_backup 'lib/project/file-refs.js' 2 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 2 (gatherProjectContext); aborted"
  fi
  STEP_DONE=2
  save_state
fi

# ---- step 3/30: prepareRestart ----
#   source: repl.js:2438-2510 (73L, fn)
#   dest:   run-command (ex) (existing lib file)
#   why:    cost=0.5 gain=5.44 net=68
#   lift:   none | imports: runCommand,getenv,fopen | top-deps: harness,skippedModels
if [ "${STEP_DONE:-0}" -lt 3 ]; then
  log "Step 3/30: prepareRestart -> run-command (ex)"
  backup_file "$SRC_FILE" 3
  backup_file 'lib/run-command.js' 3 || true
  bun './tools/move-function.js' 'repl.js' 'prepareRestart:lib/run-command.js' --move
  git add -- "$SRC_FILE" 'lib/run-command.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: prepareRestart  repl.js -> run-command (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: prepareRestart (73L, cost 0.5, gain 5.44)
  from repl.js:2438-2510
  to   lib/run-command.js (existing)

Lifted along: none

Imports touched: runCommand, getenv, fopen
Top-level deps: harness, skippedModels
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 3"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'prepareRestart' 'lib/run-command.js'; then
    warn "rolling back step 3..."
    restore_backup "$SRC_FILE" 3 || true
    restore_backup 'lib/run-command.js' 3 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 3 (prepareRestart); aborted"
  fi
  STEP_DONE=3
  save_state
fi

# ---- step 4/30: getFilteredModelsNow ----
#   source: repl.js:3841-3891 (51L, fn)
#   dest:   gateway/rating (ex) (existing lib file)
#   why:    cost=0.5 gain=3.82 net=42
#   lift:   none | imports: modelStrength,rateOf | top-deps: skippedModels,inKeyScope,providerText
if [ "${STEP_DONE:-0}" -lt 4 ]; then
  log "Step 4/30: getFilteredModelsNow -> gateway/rating (ex)"
  backup_file "$SRC_FILE" 4
  backup_file 'lib/gateway/rating.js' 4 || true
  bun './tools/move-function.js' 'repl.js' 'getFilteredModelsNow:lib/gateway/rating.js' --move
  git add -- "$SRC_FILE" 'lib/gateway/rating.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: getFilteredModelsNow  repl.js -> gateway/rating (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: getFilteredModelsNow (51L, cost 0.5, gain 3.82)
  from repl.js:3841-3891
  to   lib/gateway/rating.js (existing)

Lifted along: none

Imports touched: modelStrength, rateOf
Top-level deps: skippedModels, inKeyScope, providerText
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 4"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'getFilteredModelsNow' 'lib/gateway/rating.js'; then
    warn "rolling back step 4..."
    restore_backup "$SRC_FILE" 4 || true
    restore_backup 'lib/gateway/rating.js' 4 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 4 (getFilteredModelsNow); aborted"
  fi
  STEP_DONE=4
  save_state
fi

# ---- step 5/30: diagnoseModel ----
#   source: repl.js:5394-5425 (32L, fn)
#   dest:   agent/diagnose (ex) (existing lib file)
#   why:    cost=0.5 gain=1.69 net=27
#   lift:   makeExploreClient->helper, gateway->state | imports: diagnose,setTimeout,clearTimeout | top-deps: availability
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - makeExploreClient: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
if [ "${STEP_DONE:-0}" -lt 5 ]; then
  log "Step 5/30: diagnoseModel -> agent/diagnose (ex)"
  backup_file "$SRC_FILE" 5
  backup_file 'lib/agent/diagnose.js' 5 || true
  bun './tools/move-function.js' 'repl.js' 'diagnoseModel:lib/agent/diagnose.js' --lift-helper='diagnoseModel:makeExploreClient' --lift-state='diagnoseModel:gateway' --move
  git add -- "$SRC_FILE" 'lib/agent/diagnose.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: diagnoseModel  repl.js -> agent/diagnose (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: diagnoseModel (32L, cost 0.5, gain 1.69)
  from repl.js:5394-5425
  to   lib/agent/diagnose.js (existing)

Lifted along:
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - makeExploreClient (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)

Imports touched: diagnose, setTimeout, clearTimeout
Top-level deps: availability
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 5"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'diagnoseModel' 'lib/agent/diagnose.js'; then
    warn "rolling back step 5..."
    restore_backup "$SRC_FILE" 5 || true
    restore_backup 'lib/agent/diagnose.js' 5 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 5 (diagnoseModel); aborted"
  fi
  STEP_DONE=5
  save_state
fi

# ---- step 6/30: mitigateDeadKeys ----
#   source: repl.js:5070-5102 (33L, fn)
#   dest:   gateway/ip-fix (ex) (existing lib file)
#   why:    cost=1.3 gain=1.17 net=27
#   lift:   loadProxy->helper, opts->state, gateway->state | imports: setKeyProxy,clearCooldowns,emit | top-deps: proxyInfo
#   - opts: state (not in scope at all call sites -> export as state)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - loadProxy: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
if [ "${STEP_DONE:-0}" -lt 6 ]; then
  log "Step 6/30: mitigateDeadKeys -> gateway/ip-fix (ex)"
  backup_file "$SRC_FILE" 6
  backup_file 'lib/gateway/ip-fix.js' 6 || true
  bun './tools/move-function.js' 'repl.js' 'mitigateDeadKeys:lib/gateway/ip-fix.js' --lift-helper='mitigateDeadKeys:loadProxy' --lift-state='mitigateDeadKeys:opts,gateway' --move
  git add -- "$SRC_FILE" 'lib/gateway/ip-fix.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: mitigateDeadKeys  repl.js -> gateway/ip-fix (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: mitigateDeadKeys (33L, cost 1.3, gain 1.17)
  from repl.js:5070-5102
  to   lib/gateway/ip-fix.js (existing)

Lifted along:
  - opts (state): not in scope at all call sites -> export as state
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - loadProxy (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)

Imports touched: setKeyProxy, clearCooldowns, emit
Top-level deps: proxyInfo
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 6"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'mitigateDeadKeys' 'lib/gateway/ip-fix.js'; then
    warn "rolling back step 6..."
    restore_backup "$SRC_FILE" 6 || true
    restore_backup 'lib/gateway/ip-fix.js' 6 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 6 (mitigateDeadKeys); aborted"
  fi
  STEP_DONE=6
  save_state
fi

# ---- step 7/30: plainSpinner ----
#   source: repl.js:686-727 (42L, fn)
#   dest:   tui/quips (ex) (existing lib file)
#   why:    cost=8.8 gain=0.94 net=29
#   lift:   none | imports: slotQuip,stdout,setTimeout,clearTimeout | top-deps: SPINNER_ELAPSED_THRESHOLD_MS,formatElapsed,SPINNER_FRAMES,SPINNER_MS,phase
if [ "${STEP_DONE:-0}" -lt 7 ]; then
  log "Step 7/30: plainSpinner -> tui/quips (ex)"
  backup_file "$SRC_FILE" 7
  backup_file 'lib/tui/quips.js' 7 || true
  bun './tools/move-function.js' 'repl.js' 'plainSpinner:lib/tui/quips.js' --move
  git add -- "$SRC_FILE" 'lib/tui/quips.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: plainSpinner  repl.js -> tui/quips (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: plainSpinner (42L, cost 8.8, gain 0.94)
  from repl.js:686-727
  to   lib/tui/quips.js (existing)

Lifted along: none

Imports touched: slotQuip, stdout, setTimeout, clearTimeout
Top-level deps: SPINNER_ELAPSED_THRESHOLD_MS, formatElapsed, SPINNER_FRAMES, SPINNER_MS, phase
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 7"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'plainSpinner' 'lib/tui/quips.js'; then
    warn "rolling back step 7..."
    restore_backup "$SRC_FILE" 7 || true
    restore_backup 'lib/tui/quips.js' 7 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 7 (plainSpinner); aborted"
  fi
  STEP_DONE=7
  save_state
fi

# ---- step 8/30: tuiSpinner ----
#   source: repl.js:807-849 (43L, fn)
#   dest:   tui/quips (ex) (existing lib file)
#   why:    cost=9.8 gain=0.86 net=27
#   lift:   none | imports: slotQuip,setTimeout,clearTimeout | top-deps: phaseText,phase,formatElapsed,SPINNER_FRAMES,SPINNER_MS,tui
if [ "${STEP_DONE:-0}" -lt 8 ]; then
  log "Step 8/30: tuiSpinner -> tui/quips (ex)"
  backup_file "$SRC_FILE" 8
  backup_file 'lib/tui/quips.js' 8 || true
  bun './tools/move-function.js' 'repl.js' 'tuiSpinner:lib/tui/quips.js' --move
  git add -- "$SRC_FILE" 'lib/tui/quips.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: tuiSpinner  repl.js -> tui/quips (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: tuiSpinner (43L, cost 9.8, gain 0.86)
  from repl.js:807-849
  to   lib/tui/quips.js (existing)

Lifted along: none

Imports touched: slotQuip, setTimeout, clearTimeout
Top-level deps: phaseText, phase, formatElapsed, SPINNER_FRAMES, SPINNER_MS, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 8"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'tuiSpinner' 'lib/tui/quips.js'; then
    warn "rolling back step 8..."
    restore_backup "$SRC_FILE" 8 || true
    restore_backup 'lib/tui/quips.js' 8 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 8 (tuiSpinner); aborted"
  fi
  STEP_DONE=8
  save_state
fi

# ---- step 9/30: livePanel ----
#   source: repl.js:1650-1701 (52L, fn)
#   dest:   tui/rawcolor (ex) (existing lib file)
#   why:    cost=11.5 gain=0.84 net=28
#   lift:   none | imports: panel,fg,HINT,stripAnsi | top-deps: keepPanel,tui,processTag,panelSeq,mirrorLive,panels
if [ "${STEP_DONE:-0}" -lt 9 ]; then
  log "Step 9/30: livePanel -> tui/rawcolor (ex)"
  backup_file "$SRC_FILE" 9
  backup_file 'lib/tui/rawcolor.js' 9 || true
  bun './tools/move-function.js' 'repl.js' 'livePanel:lib/tui/rawcolor.js' --move
  git add -- "$SRC_FILE" 'lib/tui/rawcolor.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: livePanel  repl.js -> tui/rawcolor (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: livePanel (52L, cost 11.5, gain 0.84)
  from repl.js:1650-1701
  to   lib/tui/rawcolor.js (existing)

Lifted along: none

Imports touched: panel, fg, HINT, stripAnsi
Top-level deps: keepPanel, tui, processTag, panelSeq, mirrorLive, panels
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 9"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'livePanel' 'lib/tui/rawcolor.js'; then
    warn "rolling back step 9..."
    restore_backup "$SRC_FILE" 9 || true
    restore_backup 'lib/tui/rawcolor.js' 9 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 9 (livePanel); aborted"
  fi
  STEP_DONE=9
  save_state
fi

# ---- step 10/30: parseArgs ----
#   source: repl.js:306-471 (166L, fn)
#   dest:   gateway/freellm (ex) (existing lib file)
#   why:    cost=16.5 gain=0.89 net=36
#   lift:   none | imports: loadEnvFile,DEFAULT_MODE,globalSettings,formatUsage,exit,resolveProvider,red,PROVIDERS,MODES,expandHome,getenv,FREELLM_URL,ollamaModels | top-deps: DEFAULT_MAX_ROUNDS,DEFAULT_MAX_STALE,THINK_VALUES,ui,USAGE,DIRECT_TOKEN_BUDGET
if [ "${STEP_DONE:-0}" -lt 10 ]; then
  log "Step 10/30: parseArgs -> gateway/freellm (ex)"
  backup_file "$SRC_FILE" 10
  backup_file 'lib/gateway/freellm.js' 10 || true
  bun './tools/move-function.js' 'repl.js' 'parseArgs:lib/gateway/freellm.js' --move
  git add -- "$SRC_FILE" 'lib/gateway/freellm.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: parseArgs  repl.js -> gateway/freellm (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: parseArgs (166L, cost 16.5, gain 0.89)
  from repl.js:306-471
  to   lib/gateway/freellm.js (existing)

Lifted along: none

Imports touched: loadEnvFile, DEFAULT_MODE, globalSettings, formatUsage, exit, resolveProvider, red, PROVIDERS, MODES, expandHome, getenv, FREELLM_URL, ollamaModels
Top-level deps: DEFAULT_MAX_ROUNDS, DEFAULT_MAX_STALE, THINK_VALUES, ui, USAGE, DIRECT_TOKEN_BUDGET
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 10"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'parseArgs' 'lib/gateway/freellm.js'; then
    warn "rolling back step 10..."
    restore_backup "$SRC_FILE" 10 || true
    restore_backup 'lib/gateway/freellm.js' 10 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 10 (parseArgs); aborted"
  fi
  STEP_DONE=10
  save_state
fi

# ---- step 11/30: fixKeyless ----
#   source: repl.js:5449-5552 (104L, fn)
#   dest:   tui/ip-pane (ex) (existing lib file)
#   why:    cost=34.0 gain=1.34 net=82
#   lift:   recheckAfterIpChange->helper, makeExploreClient->helper, repl->state, gateway->state | imports: waveNote,externalIp,red,note,setKeyProxy,newExit,torHost,PrintError,exitAfterNewnym,noteIpChange,emit,ipChangePanel,setTimeout,clearCooldowns,modelStrength,clearTimeout,loadAvailability,dim | top-deps: tui,availability
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - recheckAfterIpChange: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - makeExploreClient: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
if [ "${STEP_DONE:-0}" -lt 11 ]; then
  log "Step 11/30: fixKeyless -> tui/ip-pane (ex)"
  backup_file "$SRC_FILE" 11
  backup_file 'lib/tui/ip-pane.js' 11 || true
  bun './tools/move-function.js' 'repl.js' 'fixKeyless:lib/tui/ip-pane.js' --lift-helper='fixKeyless:recheckAfterIpChange,makeExploreClient' --lift-state='fixKeyless:repl,gateway' --move
  git add -- "$SRC_FILE" 'lib/tui/ip-pane.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: fixKeyless  repl.js -> tui/ip-pane (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: fixKeyless (104L, cost 34.0, gain 1.34)
  from repl.js:5449-5552
  to   lib/tui/ip-pane.js (existing)

Lifted along:
  - repl (state): mutated outside function -> shared mutable state across scopes
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - recheckAfterIpChange (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - makeExploreClient (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)

Imports touched: waveNote, externalIp, red, note, setKeyProxy, newExit, torHost, PrintError, exitAfterNewnym, noteIpChange, emit, ipChangePanel, setTimeout, clearCooldowns, modelStrength, clearTimeout, loadAvailability, dim
Top-level deps: tui, availability
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 11"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'fixKeyless' 'lib/tui/ip-pane.js'; then
    warn "rolling back step 11..."
    restore_backup "$SRC_FILE" 11 || true
    restore_backup 'lib/tui/ip-pane.js' 11 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 11 (fixKeyless); aborted"
  fi
  STEP_DONE=11
  save_state
fi

# ---- step 12/30: runLine ----
#   source: repl.js:6414-6449 (36L, fn)
#   dest:   events (ex) (existing lib file)
#   why:    cost=0.5 gain=1.40 net=30
#   lift:   runLineNow->helper, persistState->helper, wasteSteps->state | imports: emit | top-deps: stopRequested,routeMeta,projRoute,projTurns
#   - runLineNow: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - wasteSteps: state (mutated inside function -> needs shared state export)
#   - persistState: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
if [ "${STEP_DONE:-0}" -lt 12 ]; then
  log "Step 12/30: runLine -> events (ex)"
  backup_file "$SRC_FILE" 12
  backup_file 'lib/events.js' 12 || true
  bun './tools/move-function.js' 'repl.js' 'runLine:lib/events.js' --lift-helper='runLine:runLineNow,persistState' --lift-state='runLine:wasteSteps' --move
  git add -- "$SRC_FILE" 'lib/events.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: runLine  repl.js -> events (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: runLine (36L, cost 0.5, gain 1.40)
  from repl.js:6414-6449
  to   lib/events.js (existing)

Lifted along:
  - runLineNow (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - wasteSteps (state): mutated inside function -> needs shared state export
  - persistState (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)

Imports touched: emit
Top-level deps: stopRequested, routeMeta, projRoute, projTurns
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 12"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'runLine' 'lib/events.js'; then
    warn "rolling back step 12..."
    restore_backup "$SRC_FILE" 12 || true
    restore_backup 'lib/events.js' 12 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 12 (runLine); aborted"
  fi
  STEP_DONE=12
  save_state
fi

# ---- step 13/30: completeArgs ----
#   source: repl.js:4052-4186 (135L, fn)
#   dest:   gateway/key-models (ex) (existing lib file)
#   why:    cost=1.8 gain=1.52 net=41
#   lift:   none | imports: MODES,KINDS,loadKeyData,SETTINGS,listSkills,localOllamaModels | top-deps: completionModels,gatewayRef,keyIdsCache,ROUTE_AXES,bgAgents,HELP_TEXT,panels
if [ "${STEP_DONE:-0}" -lt 13 ]; then
  log "Step 13/30: completeArgs -> gateway/key-models (ex)"
  backup_file "$SRC_FILE" 13
  backup_file 'lib/gateway/key-models.js' 13 || true
  bun './tools/move-function.js' 'repl.js' 'completeArgs:lib/gateway/key-models.js' --move
  git add -- "$SRC_FILE" 'lib/gateway/key-models.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: completeArgs  repl.js -> gateway/key-models (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: completeArgs (135L, cost 1.8, gain 1.52)
  from repl.js:4052-4186
  to   lib/gateway/key-models.js (existing)

Lifted along: none

Imports touched: MODES, KINDS, loadKeyData, SETTINGS, listSkills, localOllamaModels
Top-level deps: completionModels, gatewayRef, keyIdsCache, ROUTE_AXES, bgAgents, HELP_TEXT, panels
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 13"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'completeArgs' 'lib/gateway/key-models.js'; then
    warn "rolling back step 13..."
    restore_backup "$SRC_FILE" 13 || true
    restore_backup 'lib/gateway/key-models.js' 13 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 13 (completeArgs); aborted"
  fi
  STEP_DONE=13
  save_state
fi

# ---- step 14/30: watchNet ----
#   source: repl.js:1119-1151 (33L, fn)
#   dest:   tui/net-activity (ex) (existing lib file)
#   why:    cost=0.5 gain=0.85 net=14
#   lift:   none | top-deps: logUsage,usageSession,net,tui,phase,setPhase,startSpinner,split
if [ "${STEP_DONE:-0}" -lt 14 ]; then
  log "Step 14/30: watchNet -> tui/net-activity (ex)"
  backup_file "$SRC_FILE" 14
  backup_file 'lib/tui/net-activity.js' 14 || true
  bun './tools/move-function.js' 'repl.js' 'watchNet:lib/tui/net-activity.js' --move
  git add -- "$SRC_FILE" 'lib/tui/net-activity.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: watchNet  repl.js -> tui/net-activity (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: watchNet (33L, cost 0.5, gain 0.85)
  from repl.js:1119-1151
  to   lib/tui/net-activity.js (existing)

Lifted along: none
Top-level deps: logUsage, usageSession, net, tui, phase, setPhase, startSpinner, split
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 14"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'watchNet' 'lib/tui/net-activity.js'; then
    warn "rolling back step 14..."
    restore_backup "$SRC_FILE" 14 || true
    restore_backup 'lib/tui/net-activity.js' 14 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 14 (watchNet); aborted"
  fi
  STEP_DONE=14
  save_state
fi

# ---- step 15/30: likelyModelsNow ----
#   source: repl.js:1570-1641 (72L, fn)
#   dest:   tui/rawcolor (ex) (existing lib file)
#   why:    cost=22.5 gain=0.63 net=28
#   lift:   none | imports: loadModalities,modelInfo,capabilitiesOf,rateOf,tightestLimit,requestsLeftOf,ratingCell,ACCENT,OK,WARN,SPENT,quotaMark,dim,fmtNum | top-deps: exploration,standbyReady,standby,availability,fgHex,strengthColor,fmtAgo,leftCell
if [ "${STEP_DONE:-0}" -lt 15 ]; then
  log "Step 15/30: likelyModelsNow -> tui/rawcolor (ex)"
  backup_file "$SRC_FILE" 15
  backup_file 'lib/tui/rawcolor.js' 15 || true
  bun './tools/move-function.js' 'repl.js' 'likelyModelsNow:lib/tui/rawcolor.js' --move
  git add -- "$SRC_FILE" 'lib/tui/rawcolor.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: likelyModelsNow  repl.js -> tui/rawcolor (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: likelyModelsNow (72L, cost 22.5, gain 0.63)
  from repl.js:1570-1641
  to   lib/tui/rawcolor.js (existing)

Lifted along: none

Imports touched: loadModalities, modelInfo, capabilitiesOf, rateOf, tightestLimit, requestsLeftOf, ratingCell, ACCENT, OK, WARN, SPENT, quotaMark, dim, fmtNum
Top-level deps: exploration, standbyReady, standby, availability, fgHex, strengthColor, fmtAgo, leftCell
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 15"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'likelyModelsNow' 'lib/tui/rawcolor.js'; then
    warn "rolling back step 15..."
    restore_backup "$SRC_FILE" 15 || true
    restore_backup 'lib/tui/rawcolor.js' 15 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 15 (likelyModelsNow); aborted"
  fi
  STEP_DONE=15
  save_state
fi

# ---- step 16/30: keylessProxy ----
#   source: repl.js:5560-5646 (87L, fn)
#   dest:   gateway/ip-fix (ex) (existing lib file)
#   why:    cost=37.0 gain=1.03 net=66
#   lift:   fixKeyless->helper, loadProxy->helper, gateway->state, opts->state, repl->state | imports: red,anonProxy,loadAvailability,routedAll,note,setKeyProxy,emit,ipCandidates,waveNote,fitTable,pctCell,untilText,dim,runCommand,clearCooldowns | top-deps: proxyInfo,availability,tui
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - opts: state (not in scope at all call sites -> export as state)
#   - fixKeyless: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - loadProxy: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
if [ "${STEP_DONE:-0}" -lt 16 ]; then
  log "Step 16/30: keylessProxy -> gateway/ip-fix (ex)"
  backup_file "$SRC_FILE" 16
  backup_file 'lib/gateway/ip-fix.js' 16 || true
  bun './tools/move-function.js' 'repl.js' 'keylessProxy:lib/gateway/ip-fix.js' --lift-helper='keylessProxy:fixKeyless,loadProxy' --lift-state='keylessProxy:gateway,opts,repl' --move
  git add -- "$SRC_FILE" 'lib/gateway/ip-fix.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: keylessProxy  repl.js -> gateway/ip-fix (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: keylessProxy (87L, cost 37.0, gain 1.03)
  from repl.js:5560-5646
  to   lib/gateway/ip-fix.js (existing)

Lifted along:
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - opts (state): not in scope at all call sites -> export as state
  - fixKeyless (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - repl (state): mutated outside function -> shared mutable state across scopes
  - loadProxy (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)

Imports touched: red, anonProxy, loadAvailability, routedAll, note, setKeyProxy, emit, ipCandidates, waveNote, fitTable, pctCell, untilText, dim, runCommand, clearCooldowns
Top-level deps: proxyInfo, availability, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 16"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'keylessProxy' 'lib/gateway/ip-fix.js'; then
    warn "rolling back step 16..."
    restore_backup "$SRC_FILE" 16 || true
    restore_backup 'lib/gateway/ip-fix.js' 16 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 16 (keylessProxy); aborted"
  fi
  STEP_DONE=16
  save_state
fi

# ---- step 17/30: persistState ----
#   source: repl.js:6048-6080 (33L, fn)
#   dest:   session/session-env (ex) (existing lib file)
#   why:    cost=34.3 gain=0.39 net=21
#   lift:   realRoot->helper, agent->state, opts->state, startRoot->state, envNames->state, cacheKey->state | imports: pickSettings,captureEnv,writeEnvRecord,saveSessionState | top-deps: skippedModels,ui,tui
#   - agent: state (not in scope at all call sites -> export as state)
#   - opts: state (not in scope at all call sites -> export as state)
#   - realRoot: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - startRoot: state (not in scope at all call sites -> export as state)
#   - envNames: state (not in scope at all call sites -> export as state)
#   - cacheKey: state (not in scope at all call sites -> export as state)
if [ "${STEP_DONE:-0}" -lt 17 ]; then
  log "Step 17/30: persistState -> session/session-env (ex)"
  backup_file "$SRC_FILE" 17
  backup_file 'lib/session/session-env.js' 17 || true
  bun './tools/move-function.js' 'repl.js' 'persistState:lib/session/session-env.js' --lift-helper='persistState:realRoot' --lift-state='persistState:agent,opts,startRoot,envNames,cacheKey' --move
  git add -- "$SRC_FILE" 'lib/session/session-env.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: persistState  repl.js -> session/session-env (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: persistState (33L, cost 34.3, gain 0.39)
  from repl.js:6048-6080
  to   lib/session/session-env.js (existing)

Lifted along:
  - agent (state): not in scope at all call sites -> export as state
  - opts (state): not in scope at all call sites -> export as state
  - realRoot (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - startRoot (state): not in scope at all call sites -> export as state
  - envNames (state): not in scope at all call sites -> export as state
  - cacheKey (state): not in scope at all call sites -> export as state

Imports touched: pickSettings, captureEnv, writeEnvRecord, saveSessionState
Top-level deps: skippedModels, ui, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 17"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'persistState' 'lib/session/session-env.js'; then
    warn "rolling back step 17..."
    restore_backup "$SRC_FILE" 17 || true
    restore_backup 'lib/session/session-env.js' 17 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 17 (persistState); aborted"
  fi
  STEP_DONE=17
  save_state
fi

# ---- step 18/30: autoProxy ----
#   source: repl.js:4860-4947 (88L, fn)
#   dest:   gateway/ip-fix (ex) (existing lib file)
#   why:    cost=41.5 gain=1.05 net=72
#   lift:   loadProxy->helper, opts->state, autoProxyBusy->state, gateway->state, ipLimitedAt->state, direct->state, autoProxyUnreachable->state | imports: anonProxy,ipLimitedPlatforms,ipProxyReleases,setKeyProxy,emit,ipProxyTargets,proxied,runCommand | top-deps: proxyInfo,availability
#   - opts: state (not in scope at all call sites -> export as state)
#   - autoProxyBusy: state (mutated inside function -> needs shared state export)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - ipLimitedAt: state (not in scope at all call sites -> export as state)
#   - loadProxy: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - direct: state (not in scope at all call sites -> export as state)
#   - autoProxyUnreachable: state (mutated inside function -> needs shared state export)
if [ "${STEP_DONE:-0}" -lt 18 ]; then
  log "Step 18/30: autoProxy -> gateway/ip-fix (ex)"
  backup_file "$SRC_FILE" 18
  backup_file 'lib/gateway/ip-fix.js' 18 || true
  bun './tools/move-function.js' 'repl.js' 'autoProxy:lib/gateway/ip-fix.js' --lift-helper='autoProxy:loadProxy' --lift-state='autoProxy:opts,autoProxyBusy,gateway,ipLimitedAt,direct,autoProxyUnreachable' --move
  git add -- "$SRC_FILE" 'lib/gateway/ip-fix.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: autoProxy  repl.js -> gateway/ip-fix (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: autoProxy (88L, cost 41.5, gain 1.05)
  from repl.js:4860-4947
  to   lib/gateway/ip-fix.js (existing)

Lifted along:
  - opts (state): not in scope at all call sites -> export as state
  - autoProxyBusy (state): mutated inside function -> needs shared state export
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - ipLimitedAt (state): not in scope at all call sites -> export as state
  - loadProxy (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - direct (state): not in scope at all call sites -> export as state
  - autoProxyUnreachable (state): mutated inside function -> needs shared state export

Imports touched: anonProxy, ipLimitedPlatforms, ipProxyReleases, setKeyProxy, emit, ipProxyTargets, proxied, runCommand
Top-level deps: proxyInfo, availability
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 18"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'autoProxy' 'lib/gateway/ip-fix.js'; then
    warn "rolling back step 18..."
    restore_backup "$SRC_FILE" 18 || true
    restore_backup 'lib/gateway/ip-fix.js' 18 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 18 (autoProxy); aborted"
  fi
  STEP_DONE=18
  save_state
fi

# ---- step 19/30: showModelList ----
#   source: repl.js:4189-4308 (120L, fn)
#   dest:   tui/rawcolor (ex) (existing lib file)
#   why:    cost=42.0 gain=0.96 net=66
#   lift:   none | imports: loadAvailability,dim,note,listWidth,modelInfo,loadModalities,capabilitiesOf,OK,WARN,SPENT,ERROR,rateOf,probeBrief,CYAN,waveNote,kindsText,backText,untilText | top-deps: gatewayRef,availability,cleanupSkips,getFilteredModels,exploration,compactTable,fgHex,strengthColor,skippedModels
if [ "${STEP_DONE:-0}" -lt 19 ]; then
  log "Step 19/30: showModelList -> tui/rawcolor (ex)"
  backup_file "$SRC_FILE" 19
  backup_file 'lib/tui/rawcolor.js' 19 || true
  bun './tools/move-function.js' 'repl.js' 'showModelList:lib/tui/rawcolor.js' --move
  git add -- "$SRC_FILE" 'lib/tui/rawcolor.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: showModelList  repl.js -> tui/rawcolor (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: showModelList (120L, cost 42.0, gain 0.96)
  from repl.js:4189-4308
  to   lib/tui/rawcolor.js (existing)

Lifted along: none

Imports touched: loadAvailability, dim, note, listWidth, modelInfo, loadModalities, capabilitiesOf, OK, WARN, SPENT, ERROR, rateOf, probeBrief, CYAN, waveNote, kindsText, backText, untilText
Top-level deps: gatewayRef, availability, cleanupSkips, getFilteredModels, exploration, compactTable, fgHex, strengthColor, skippedModels
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 19"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'showModelList' 'lib/tui/rawcolor.js'; then
    warn "rolling back step 19..."
    restore_backup "$SRC_FILE" 19 || true
    restore_backup 'lib/tui/rawcolor.js' 19 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 19 (showModelList); aborted"
  fi
  STEP_DONE=19
  save_state
fi

# ---- step 20/30: chatRoundOnce ----
#   source: repl.js:1996-2224 (229L, fn)
#   dest:   tui/quips (ex) (existing lib file)
#   why:    cost=62.0 gain=1.21 net=108
#   lift:   none | imports: piped,highlight,doneQuip,routeLine,GREY,fmtNum,dim,colorReasoning,lastLines,stdout,fmtMs,routeName,colorMeta,formatMeta,clearTimeout,setTimeout,replyTrimmer,callHider,MarkdownStream,withContinuation,replyMark,recordLatency,emptyReplyNote,note,ERROR | top-deps: startSpinner,tui,ui,control,shownMessages,showPanel,totalChars,messagesText,livePanel
#   deps (moved earlier in this plan): livePanel
if [ "${STEP_DONE:-0}" -lt 20 ]; then
  log "Step 20/30: chatRoundOnce -> tui/quips (ex)"
  backup_file "$SRC_FILE" 20
  backup_file 'lib/tui/quips.js' 20 || true
  bun './tools/move-function.js' 'repl.js' 'chatRoundOnce:lib/tui/quips.js' --move
  git add -- "$SRC_FILE" 'lib/tui/quips.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: chatRoundOnce  repl.js -> tui/quips (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: chatRoundOnce (229L, cost 62.0, gain 1.21)
  from repl.js:1996-2224
  to   lib/tui/quips.js (existing)

Lifted along: none

Imports touched: piped, highlight, doneQuip, routeLine, GREY, fmtNum, dim, colorReasoning, lastLines, stdout, fmtMs, routeName, colorMeta, formatMeta, clearTimeout, setTimeout, replyTrimmer, callHider, MarkdownStream, withContinuation, replyMark, recordLatency, emptyReplyNote, note, ERROR
Top-level deps: startSpinner, tui, ui, control, shownMessages, showPanel, totalChars, messagesText, livePanel
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 20"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'chatRoundOnce' 'lib/tui/quips.js'; then
    warn "rolling back step 20..."
    restore_backup "$SRC_FILE" 20 || true
    restore_backup 'lib/tui/quips.js' 20 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 20 (chatRoundOnce); aborted"
  fi
  STEP_DONE=20
  save_state
fi

# ---- step 21/30: refreshStandby ----
#   source: repl.js:4627-4690 (64L, fn)
#   dest:   failover/standby (ex) (existing lib file)
#   why:    cost=23.5 gain=0.99 net=50
#   lift:   currentIds->helper, makeClient->helper, gateway->state, agent->state, opts->state | imports: loadAvailability,pickNext,rateOf,emit,probeModel | top-deps: standby,availability,STANDBY_TTL_MS,tui,inKeyScope,exploration
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - currentIds: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - agent: state (not in scope at all call sites -> export as state)
#   - opts: state (not in scope at all call sites -> export as state)
#   - makeClient: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
if [ "${STEP_DONE:-0}" -lt 21 ]; then
  log "Step 21/30: refreshStandby -> failover/standby (ex)"
  backup_file "$SRC_FILE" 21
  backup_file 'lib/failover/standby.js' 21 || true
  bun './tools/move-function.js' 'repl.js' 'refreshStandby:lib/failover/standby.js' --lift-helper='refreshStandby:currentIds,makeClient' --lift-state='refreshStandby:gateway,agent,opts' --move
  git add -- "$SRC_FILE" 'lib/failover/standby.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: refreshStandby  repl.js -> failover/standby (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: refreshStandby (64L, cost 23.5, gain 0.99)
  from repl.js:4627-4690
  to   lib/failover/standby.js (existing)

Lifted along:
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - currentIds (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - agent (state): not in scope at all call sites -> export as state
  - opts (state): not in scope at all call sites -> export as state
  - makeClient (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)

Imports touched: loadAvailability, pickNext, rateOf, emit, probeModel
Top-level deps: standby, availability, STANDBY_TTL_MS, tui, inKeyScope, exploration
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 21"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'refreshStandby' 'lib/failover/standby.js'; then
    warn "rolling back step 21..."
    restore_backup "$SRC_FILE" 21 || true
    restore_backup 'lib/failover/standby.js' 21 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 21 (refreshStandby); aborted"
  fi
  STEP_DONE=21
  save_state
fi

# ---- step 22/30: keyScopeCommand ----
#   source: repl.js:5654-5726 (73L, fn)
#   dest:   gateway/exploration (ex) (existing lib file)
#   why:    cost=41.0 gain=0.75 net=51
#   lift:   updateCtxWindow->helper, gateway->state, opts->state, client->state, repl->state | imports: red,parseKeyScope,note,loadKeyData,modelsOfKeys,loadAvailability,modelStrength,kindsText,waveNote,fitTable,probeBrief | top-deps: keyScope,tui,keyIdsCache,availability,exploration,skippedModels,control
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - opts: state (not in scope at all call sites -> export as state)
#   - client: state (mutated outside function -> shared mutable state across scopes)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - updateCtxWindow: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
if [ "${STEP_DONE:-0}" -lt 22 ]; then
  log "Step 22/30: keyScopeCommand -> gateway/exploration (ex)"
  backup_file "$SRC_FILE" 22
  backup_file 'lib/gateway/exploration.js' 22 || true
  bun './tools/move-function.js' 'repl.js' 'keyScopeCommand:lib/gateway/exploration.js' --lift-helper='keyScopeCommand:updateCtxWindow' --lift-state='keyScopeCommand:gateway,opts,client,repl' --move
  git add -- "$SRC_FILE" 'lib/gateway/exploration.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: keyScopeCommand  repl.js -> gateway/exploration (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: keyScopeCommand (73L, cost 41.0, gain 0.75)
  from repl.js:5654-5726
  to   lib/gateway/exploration.js (existing)

Lifted along:
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - opts (state): not in scope at all call sites -> export as state
  - client (state): mutated outside function -> shared mutable state across scopes
  - repl (state): mutated outside function -> shared mutable state across scopes
  - updateCtxWindow (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)

Imports touched: red, parseKeyScope, note, loadKeyData, modelsOfKeys, loadAvailability, modelStrength, kindsText, waveNote, fitTable, probeBrief
Top-level deps: keyScope, tui, keyIdsCache, availability, exploration, skippedModels, control
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 22"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'keyScopeCommand' 'lib/gateway/exploration.js'; then
    warn "rolling back step 22..."
    restore_backup "$SRC_FILE" 22 || true
    restore_backup 'lib/gateway/exploration.js' 22 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 22 (keyScopeCommand); aborted"
  fi
  STEP_DONE=22
  save_state
fi

# ---- step 23/30: statusLinesNow ----
#   source: repl.js:4341-4418 (78L, fn)
#   dest:   tui/rawcolor (ex) (existing lib file)
#   why:    cost=33.3 gain=0.73 net=43
#   lift:   none | imports: routeName,file,modeBadge,MODE_COLOR,shortPath,realpath,meter,fmtNum,paceWindows,recentRate,spanShort,dualMeter,fmtMs,routingHealth,gradientRule,statusBar | top-deps: ui,providerText,availability,totalChars,routeMeta,proxyInfo,lastExit,signedMs,standby,skippedModels,keyScope,modelScope,exploration
if [ "${STEP_DONE:-0}" -lt 23 ]; then
  log "Step 23/30: statusLinesNow -> tui/rawcolor (ex)"
  backup_file "$SRC_FILE" 23
  backup_file 'lib/tui/rawcolor.js' 23 || true
  bun './tools/move-function.js' 'repl.js' 'statusLinesNow:lib/tui/rawcolor.js' --move
  git add -- "$SRC_FILE" 'lib/tui/rawcolor.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: statusLinesNow  repl.js -> tui/rawcolor (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: statusLinesNow (78L, cost 33.3, gain 0.73)
  from repl.js:4341-4418
  to   lib/tui/rawcolor.js (existing)

Lifted along: none

Imports touched: routeName, file, modeBadge, MODE_COLOR, shortPath, realpath, meter, fmtNum, paceWindows, recentRate, spanShort, dualMeter, fmtMs, routingHealth, gradientRule, statusBar
Top-level deps: ui, providerText, availability, totalChars, routeMeta, proxyInfo, lastExit, signedMs, standby, skippedModels, keyScope, modelScope, exploration
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 23"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'statusLinesNow' 'lib/tui/rawcolor.js'; then
    warn "rolling back step 23..."
    restore_backup "$SRC_FILE" 23 || true
    restore_backup 'lib/tui/rawcolor.js' 23 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 23 (statusLinesNow); aborted"
  fi
  STEP_DONE=23
  save_state
fi

# ---- step 24/30: workLines ----
#   source: repl.js:1332-1390 (59L, fn)
#   dest:   gateway/pace (ex) (existing lib file)
#   why:    cost=22.3 gain=0.73 net=33
#   lift:   none | imports: meter,OK,fmtMs,paceWindows,recentRate,spanShort,modelInfo,fmtNum | top-deps: exploration,head,tint,gatewayRef,routeMeta,statsRef,standby,skippedModels,lastExit,projRoute,projTurns,projFactor,requestWindow,directTrials
if [ "${STEP_DONE:-0}" -lt 24 ]; then
  log "Step 24/30: workLines -> gateway/pace (ex)"
  backup_file "$SRC_FILE" 24
  backup_file 'lib/gateway/pace.js' 24 || true
  bun './tools/move-function.js' 'repl.js' 'workLines:lib/gateway/pace.js' --move
  git add -- "$SRC_FILE" 'lib/gateway/pace.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: workLines  repl.js -> gateway/pace (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: workLines (59L, cost 22.3, gain 0.73)
  from repl.js:1332-1390
  to   lib/gateway/pace.js (existing)

Lifted along: none

Imports touched: meter, OK, fmtMs, paceWindows, recentRate, spanShort, modelInfo, fmtNum
Top-level deps: exploration, head, tint, gatewayRef, routeMeta, statsRef, standby, skippedModels, lastExit, projRoute, projTurns, projFactor, requestWindow, directTrials
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 24"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'workLines' 'lib/gateway/pace.js'; then
    warn "rolling back step 24..."
    restore_backup "$SRC_FILE" 24 || true
    restore_backup 'lib/gateway/pace.js' 24 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 24 (workLines); aborted"
  fi
  STEP_DONE=24
  save_state
fi

# ---- step 25/30: exploreKeylessAgain ----
#   source: repl.js:4983-5040 (58L, fn)
#   dest:   gateway/exploration (ex) (existing lib file)
#   why:    cost=33.3 gain=0.64 net=37
#   lift:   refreshExplored->helper, makeExploreClient->helper, deepFor->helper, diagnoseModel->helper, exploreEvent->helper, gateway->state, exploreLanes->state | imports: loadAvailability,Exploration,Ratings,emit,isTransientProbe | top-deps: availability,exploration,ratings,inKeyScope,exploreOrder,tui,lastExit
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - refreshExplored: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - makeExploreClient: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - deepFor: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - diagnoseModel: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - exploreEvent: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - exploreLanes: state (mutated inside function -> needs shared state export)
if [ "${STEP_DONE:-0}" -lt 25 ]; then
  log "Step 25/30: exploreKeylessAgain -> gateway/exploration (ex)"
  backup_file "$SRC_FILE" 25
  backup_file 'lib/gateway/exploration.js' 25 || true
  bun './tools/move-function.js' 'repl.js' 'exploreKeylessAgain:lib/gateway/exploration.js' --lift-helper='exploreKeylessAgain:refreshExplored,makeExploreClient,deepFor,diagnoseModel,exploreEvent' --lift-state='exploreKeylessAgain:gateway,exploreLanes' --move
  git add -- "$SRC_FILE" 'lib/gateway/exploration.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: exploreKeylessAgain  repl.js -> gateway/exploration (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: exploreKeylessAgain (58L, cost 33.3, gain 0.64)
  from repl.js:4983-5040
  to   lib/gateway/exploration.js (existing)

Lifted along:
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - refreshExplored (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - makeExploreClient (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - deepFor (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - diagnoseModel (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - exploreEvent (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - exploreLanes (state): mutated inside function -> needs shared state export

Imports touched: loadAvailability, Exploration, Ratings, emit, isTransientProbe
Top-level deps: availability, exploration, ratings, inKeyScope, exploreOrder, tui, lastExit
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 25"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'exploreKeylessAgain' 'lib/gateway/exploration.js'; then
    warn "rolling back step 25..."
    restore_backup "$SRC_FILE" 25 || true
    restore_backup 'lib/gateway/exploration.js' 25 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 25 (exploreKeylessAgain); aborted"
  fi
  STEP_DONE=25
  save_state
fi

# ---- step 26/30: watchPace ----
#   source: repl.js:5256-5312 (57L, fn)
#   dest:   gateway/ip-fix (ex) (existing lib file)
#   why:    cost=72.3 gain=0.40 net=39
#   lift:   autoProxy->helper, mitigateDeadKeys->helper, refreshRouteQueue->helper, autoExit->helper, ipSeen->state, exhaustSeen->state, autoProxyBusy->state, paceTicks->state, paceSeen->state, gateway->state, repl->state, AVAILABILITY_REFRESH_MS->state | imports: setTimeout,ipLimitedPlatforms,exhaustedByAddress,emit,kindsText,loadAvailability,untilText | top-deps: availability,tui,exploration
#   - ipSeen: state (not in scope at all call sites -> export as state)
#   - exhaustSeen: state (not in scope at all call sites -> export as state)
#   - autoProxyBusy: state (mutated outside function -> shared mutable state across scopes)
#   - paceTicks: state (mutated inside function -> needs shared state export)
#   - autoProxy: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - mitigateDeadKeys: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - refreshRouteQueue: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - autoExit: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - paceSeen: state (not in scope at all call sites -> export as state)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - AVAILABILITY_REFRESH_MS: state (not in scope at all call sites -> export as state)
if [ "${STEP_DONE:-0}" -lt 26 ]; then
  log "Step 26/30: watchPace -> gateway/ip-fix (ex)"
  backup_file "$SRC_FILE" 26
  backup_file 'lib/gateway/ip-fix.js' 26 || true
  bun './tools/move-function.js' 'repl.js' 'watchPace:lib/gateway/ip-fix.js' --lift-helper='watchPace:autoProxy,mitigateDeadKeys,refreshRouteQueue,autoExit' --lift-state='watchPace:ipSeen,exhaustSeen,autoProxyBusy,paceTicks,paceSeen,gateway,repl,AVAILABILITY_REFRESH_MS' --move
  git add -- "$SRC_FILE" 'lib/gateway/ip-fix.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: watchPace  repl.js -> gateway/ip-fix (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: watchPace (57L, cost 72.3, gain 0.40)
  from repl.js:5256-5312
  to   lib/gateway/ip-fix.js (existing)

Lifted along:
  - ipSeen (state): not in scope at all call sites -> export as state
  - exhaustSeen (state): not in scope at all call sites -> export as state
  - autoProxyBusy (state): mutated outside function -> shared mutable state across scopes
  - paceTicks (state): mutated inside function -> needs shared state export
  - autoProxy (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - mitigateDeadKeys (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - refreshRouteQueue (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - autoExit (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - paceSeen (state): not in scope at all call sites -> export as state
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - repl (state): mutated outside function -> shared mutable state across scopes
  - AVAILABILITY_REFRESH_MS (state): not in scope at all call sites -> export as state

Imports touched: setTimeout, ipLimitedPlatforms, exhaustedByAddress, emit, kindsText, loadAvailability, untilText
Top-level deps: availability, tui, exploration
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 26"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'watchPace' 'lib/gateway/ip-fix.js'; then
    warn "rolling back step 26..."
    restore_backup "$SRC_FILE" 26 || true
    restore_backup 'lib/gateway/ip-fix.js' 26 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 26 (watchPace); aborted"
  fi
  STEP_DONE=26
  save_state
fi

# ---- step 27/30: considerTakeover ----
#   source: repl.js:5731-5830 (100L, fn)
#   dest:   tui/rawcolor (ex) (existing lib file)
#   why:    cost=74.5 gain=0.54 net=55
#   lift:   makeClient->helper, updateCtxWindow->helper, opts->state, takeover->state, repl->state, agent->state, client->state | imports: modelStrength,betterReason,card,dim,ARROWS,ACCENT,WARN,buildHandoff,HANDOFF_MODEL,setTimeout,TOOLS,toolAllowed,stepText,clearTimeout,emit,ERROR,SPENT,OK,SLATE | top-deps: inKeyScope,availability,bold,fgHex,strengthColor,tierOf,oneLine,control,tui
#   - opts: state (not in scope at all call sites -> export as state)
#   - takeover: state (not in scope at all call sites -> export as state)
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - agent: state (not in scope at all call sites -> export as state)
#   - makeClient: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - client: state (mutated outside function -> shared mutable state across scopes)
#   - updateCtxWindow: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
if [ "${STEP_DONE:-0}" -lt 27 ]; then
  log "Step 27/30: considerTakeover -> tui/rawcolor (ex)"
  backup_file "$SRC_FILE" 27
  backup_file 'lib/tui/rawcolor.js' 27 || true
  bun './tools/move-function.js' 'repl.js' 'considerTakeover:lib/tui/rawcolor.js' --lift-helper='considerTakeover:makeClient,updateCtxWindow' --lift-state='considerTakeover:opts,takeover,repl,agent,client' --move
  git add -- "$SRC_FILE" 'lib/tui/rawcolor.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: considerTakeover  repl.js -> tui/rawcolor (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: considerTakeover (100L, cost 74.5, gain 0.54)
  from repl.js:5731-5830
  to   lib/tui/rawcolor.js (existing)

Lifted along:
  - opts (state): not in scope at all call sites -> export as state
  - takeover (state): not in scope at all call sites -> export as state
  - repl (state): mutated outside function -> shared mutable state across scopes
  - agent (state): not in scope at all call sites -> export as state
  - makeClient (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - client (state): mutated outside function -> shared mutable state across scopes
  - updateCtxWindow (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)

Imports touched: modelStrength, betterReason, card, dim, ARROWS, ACCENT, WARN, buildHandoff, HANDOFF_MODEL, setTimeout, TOOLS, toolAllowed, stepText, clearTimeout, emit, ERROR, SPENT, OK, SLATE
Top-level deps: inKeyScope, availability, bold, fgHex, strengthColor, tierOf, oneLine, control, tui
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 27"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'considerTakeover' 'lib/tui/rawcolor.js'; then
    warn "rolling back step 27..."
    restore_backup "$SRC_FILE" 27 || true
    restore_backup 'lib/tui/rawcolor.js' 27 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 27 (considerTakeover); aborted"
  fi
  STEP_DONE=27
  save_state
fi

# ---- step 28/30: autoExit ----
#   source: repl.js:5159-5247 (89L, fn)
#   dest:   tui/ip-pane (ex) (existing lib file)
#   why:    cost=91.8 gain=0.10 net=11
#   lift:   directCheck->helper, setBypass->helper, recheckAfterIpChange->helper, autoProxy->helper, opts->state, autoExitBusy->state, gateway->state, autoExitAt->state, AUTO_EXIT_GAP_MS->state, directBlocked->state, bypassManaged->state | imports: anonProxy,keylessLimited,setKeyProxy,clearCooldowns,externalIp,emit,ipGroups,dim,newExit,torHost,ERROR,exitAfterNewnym,ipChangeParts,ipChangePanel,noteIpChange | top-deps: availability,proxyInfo,tui,livePanel,lastExit
#   deps (moved earlier in this plan): livePanel
#   - opts: state (not in scope at all call sites -> export as state)
#   - autoExitBusy: state (mutated inside function -> needs shared state export)
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - autoExitAt: state (mutated inside function -> needs shared state export)
#   - AUTO_EXIT_GAP_MS: state (not in scope at all call sites -> export as state)
#   - directCheck: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - directBlocked: state (not in scope at all call sites -> export as state)
#   - bypassManaged: state (not in scope at all call sites -> export as state)
#   - setBypass: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - recheckAfterIpChange: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - autoProxy: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
if [ "${STEP_DONE:-0}" -lt 28 ]; then
  log "Step 28/30: autoExit -> tui/ip-pane (ex)"
  backup_file "$SRC_FILE" 28
  backup_file 'lib/tui/ip-pane.js' 28 || true
  bun './tools/move-function.js' 'repl.js' 'autoExit:lib/tui/ip-pane.js' --lift-helper='autoExit:directCheck,setBypass,recheckAfterIpChange,autoProxy' --lift-state='autoExit:opts,autoExitBusy,gateway,autoExitAt,AUTO_EXIT_GAP_MS,directBlocked,bypassManaged' --move
  git add -- "$SRC_FILE" 'lib/tui/ip-pane.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: autoExit  repl.js -> tui/ip-pane (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: autoExit (89L, cost 91.8, gain 0.10)
  from repl.js:5159-5247
  to   lib/tui/ip-pane.js (existing)

Lifted along:
  - opts (state): not in scope at all call sites -> export as state
  - autoExitBusy (state): mutated inside function -> needs shared state export
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - autoExitAt (state): mutated inside function -> needs shared state export
  - AUTO_EXIT_GAP_MS (state): not in scope at all call sites -> export as state
  - directCheck (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - directBlocked (state): not in scope at all call sites -> export as state
  - bypassManaged (state): not in scope at all call sites -> export as state
  - setBypass (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - recheckAfterIpChange (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - autoProxy (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)

Imports touched: anonProxy, keylessLimited, setKeyProxy, clearCooldowns, externalIp, emit, ipGroups, dim, newExit, torHost, ERROR, exitAfterNewnym, ipChangeParts, ipChangePanel, noteIpChange
Top-level deps: availability, proxyInfo, tui, livePanel, lastExit
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 28"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'autoExit' 'lib/tui/ip-pane.js'; then
    warn "rolling back step 28..."
    restore_backup "$SRC_FILE" 28 || true
    restore_backup 'lib/tui/ip-pane.js' 28 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 28 (autoExit); aborted"
  fi
  STEP_DONE=28
  save_state
fi

# ---- step 29/30: runToolLoop ----
#   source: repl.js:2923-3352 (430L, fn)
#   dest:   tui/rawcolor (ex) (existing lib file)
#   why:    cost=153.5 gain=0.38 net=69
#   lift:   none | imports: agentConsole,agentLines,TOOLS,toolAllowed,harnessAvailable,writeCount,createProgress,profileFor,createCoverage,createStopGate,createReadStreak,stopLine,note,emit,fmtNum,elideToBudget,WITHDRAWN_NOTE,READ_ONLY,extractTextToolCalls,stripAnsi,toolCallLine,shouldNudge,dim,callSig,WRITE_TOOLS,needsApproval,fmtMs,colorArgs,colorResult,relPaths,ERROR,SHELL_VAR,toolLine,KINDS,editRejection,describeWrite,createBoundedInterceptor,executeTool,toolLimits,capLines,numberedDiff,loadFile,toolResult,piped,colorContent,stopGateText,COMPACT_HINT_TOKENS,wantsChange,FEW_TURNS | top-deps: chatRound,DEFAULT_MAX_STALE,statsRef,checkStop,stoppedAgents,deliverBackground,takeoverHook,MAX_REPEAT_ROUNDS,spentTokens,requestWindow,chooseRef,compactHook,ctxWindowNow,shellLeft,ROUND_GRACE,tui,bgAgents,NUDGE,MAX_NUDGES,control,NEVER_CACHED,touchesHarness,livePanel,inKind,restartHook,setPhase,spawnAgent,startSpinner,approveSelf,approveWrite,shellRun,shellUi,confirmAst,changes,underRoot,split,showPanel,ui,prefillHook
#   deps (moved earlier in this plan): livePanel
#   ! dep stays in source: chatRound, compactHook, restartHook (mover must keep/rewrite import)
if [ "${STEP_DONE:-0}" -lt 29 ]; then
  log "Step 29/30: runToolLoop -> tui/rawcolor (ex)"
  backup_file "$SRC_FILE" 29
  backup_file 'lib/tui/rawcolor.js' 29 || true
  bun './tools/move-function.js' 'repl.js' 'runToolLoop:lib/tui/rawcolor.js' --move
  git add -- "$SRC_FILE" 'lib/tui/rawcolor.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: runToolLoop  repl.js -> tui/rawcolor (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: runToolLoop (430L, cost 153.5, gain 0.38)
  from repl.js:2923-3352
  to   lib/tui/rawcolor.js (existing)

Lifted along: none

Imports touched: agentConsole, agentLines, TOOLS, toolAllowed, harnessAvailable, writeCount, createProgress, profileFor, createCoverage, createStopGate, createReadStreak, stopLine, note, emit, fmtNum, elideToBudget, WITHDRAWN_NOTE, READ_ONLY, extractTextToolCalls, stripAnsi, toolCallLine, shouldNudge, dim, callSig, WRITE_TOOLS, needsApproval, fmtMs, colorArgs, colorResult, relPaths, ERROR, SHELL_VAR, toolLine, KINDS, editRejection, describeWrite, createBoundedInterceptor, executeTool, toolLimits, capLines, numberedDiff, loadFile, toolResult, piped, colorContent, stopGateText, COMPACT_HINT_TOKENS, wantsChange, FEW_TURNS
Top-level deps: chatRound, DEFAULT_MAX_STALE, statsRef, checkStop, stoppedAgents, deliverBackground, takeoverHook, MAX_REPEAT_ROUNDS, spentTokens, requestWindow, chooseRef, compactHook, ctxWindowNow, shellLeft, ROUND_GRACE, tui, bgAgents, NUDGE, MAX_NUDGES, control, NEVER_CACHED, touchesHarness, livePanel, inKind, restartHook, setPhase, spawnAgent, startSpinner, approveSelf, approveWrite, shellRun, shellUi, confirmAst, changes, underRoot, split, showPanel, ui, prefillHook
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 29"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'runToolLoop' 'lib/tui/rawcolor.js'; then
    warn "rolling back step 29..."
    restore_backup "$SRC_FILE" 29 || true
    restore_backup 'lib/tui/rawcolor.js' 29 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 29 (runToolLoop); aborted"
  fi
  STEP_DONE=29
  save_state
fi

# ---- step 30/30: runLineNow ----
#   source: repl.js:6458-8306 (1849L, fn)
#   dest:   tui/keys-help (ex) (existing lib file)
#   why:    cost=680.0 gain=0.56 net=393
#   lift:   forEach->helper, saveSession->helper, refreshGit->helper, loadProxy->helper, autoProxy->helper, keylessProxy->helper, recheckAfterIpChange->helper, showBanner->helper, aboutRows->helper, realRoot->helper, setMode->helper, gatewayView->helper, keyScopeCommand->helper, refreshExplored->helper, makeExploreClient->helper, diagnoseModel->helper, exploreEvent->helper, backgroundReport->helper, deepFor->helper, rememberModel->helper, updateCtxWindow->helper, refreshStandby->helper, runLine->helper, gatewayHeaders->helper, copyText->helper, confirmRun->helper, askUser->helper, opts->state, agent->state, repl->state, gateway->state, startedAt->state, endpoint->state, startControl->state, cacheKey->state, envNames->state, exploreLanes->state, attachStore->state | imports: resetJournal,runCommand,undoJournal,note,keysText,piped,ACCENT,keySectionTitles,panel,helpPanel,clearTimeout,ownSockets,annotateRates,setTimeout,pollDelay,red,setProxyEnabled,emit,noteIpChange,waveNote,exitIp,newExit,torHost,PrintError,exitAfterNewnym,ipChangePanel,externalIp,ipGroups,measure,fmtMs,getpid,keyValue,fileMode,S_IFDIR,addRoot,routeLine,fmtNum,MODES,MODE_INFO,dim,listSavedSessions,listSessions,sessionKey,readSession,getenv,loadSessionState,forgetEnvRecord,envText,readEnvRecord,loadTheme,saveTheme,THEME_ENTRIES,themeListLine,funnyName,ollamaModels,OllamaClient,readingPrompt,parseReading,buildTriageHandoff,loadKeyData,formatUsageWhichKeyRegainsQuota,eventsText,UsageStats,readUsage,quotaData,quotaPanel,quotaText,formatMeta,formatGatewayCanIKeepGoing,formatModelWhenDoesItComeBack,card,ratingCell,rateOf,loadAvailability,sortByRating,Exploration,Ratings,deepBudget,modelInfo,SPENT,costText,fitTable,probeCells,ARROWS,modelStatusTable,ttyGetWinSize,untilText,skipNote,saveSessionState,kindsText,backText,listSkills,skillDirs,listWidth,skillMarker,findSkill,skillMessage,SETTINGS,setSetting,unsetSetting,settingsPath,globalSettings,configDir,formatTable,profileFor,plainModel,KINDS,findPeers,memoryLines,HANDOFF_MODEL,lastBrief,expandHome,unquote,getcwd,fopen,briefSize,relPaths,traceChat,briefFrom,storeBrief,exploreProject,buildBrief,TOOLS,wrapHanging,loadFile,contextUsage,toolAllowed,renderContextUsage,isToolMessage,summarizeToolCalls,parseContextArgs,messageSelection,messageText,summarizeMessages,renderExport,popen,repairTurn,attachFiles,looksLikeBindingPrompt,bindingContext,namedFiles,PLAN_NOTE,repeatsChange,isBareContinue,continueStatus,WRITE_TOOLS,CONTINUE_ROUNDS,loadModalities,modalityOf,elideOldTurns,writeCount,directEdit,applyFileBlocks,scratchFiles | top-deps: flushState,tui,HELP_TEXT,HELP_SECTIONS,split,net,paneLines,proxyInfo,availability,lastExit,panels,SESSION_T0,resolveDir,retargetHarness,control,isDefaultSystem,formatSystemPrompt,systemNotes,gatherProjectContext,setVerbose,ui,restartHook,sessionsCommand,watchNet,setPhase,usageSession,gatewayRef,requestWindow,spentTokens,routeMeta,unavailableModels,modelNamesCache,showModelList,modelScope,fgHex,strengthColor,tierOf,lastSweep,bold,exploration,ratings,inKeysOnly,exploreOrder,panelInner,inKeyScope,getFilteredModels,likelyModels,standbyReady,standby,standbyHook,modelName,exhaustedPlatforms,skipError,isExhaustedError,skipModel,skipRetryMs,SKIP_COOLDOWN_MS,isUpstreamFailure,skipModels,servedVia,skippedModels,unskipModels,cleanupSkips,hopText,keyScope,isModelGlob,modelsForGlob,modelCycle,thinkNote,compactTable,bgAgents,statsRef,delegateKey,withDelegateNote,delegates,delegateCache,lastDelegate,delegateCandidates,delegateNotesOn,ROUTE_AXES,routeTarget,compactHook,ctxWindowNow,stepLog,localTrace,handoffHook,totalChars,pickClipboardTool,sessionName,runToolLoop,chatRound,rollbackTurn,stopRequested,stopKeys
#   deps (moved earlier in this plan): gatherProjectContext, sessionsCommand, watchNet, showModelList, runToolLoop
#   ! dep stays in source: restartHook, compactHook, stepLog, handoffHook, chatRound (mover must keep/rewrite import)
#   - opts: state (not in scope at all call sites -> export as state)
#   - forEach: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - agent: state (not in scope at all call sites -> export as state)
#   - saveSession: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - repl: state (mutated outside function -> shared mutable state across scopes)
#   - refreshGit: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - gateway: state (mutated outside function -> shared mutable state across scopes)
#   - loadProxy: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - autoProxy: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - keylessProxy: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - recheckAfterIpChange: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - showBanner: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - aboutRows: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - realRoot: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - startedAt: state (not in scope at all call sites -> export as state)
#   - endpoint: state (not in scope at all call sites -> export as state)
#   - setMode: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - startControl: state (mutated outside function -> shared mutable state across scopes)
#   - cacheKey: state (not in scope at all call sites -> export as state)
#   - envNames: state (not in scope at all call sites -> export as state)
#   - gatewayView: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - keyScopeCommand: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - refreshExplored: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - makeExploreClient: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - diagnoseModel: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - exploreEvent: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - exploreLanes: state (mutated inside function -> needs shared state export)
#   - backgroundReport: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - deepFor: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - rememberModel: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - updateCtxWindow: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - refreshStandby: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - runLine: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - gatewayHeaders: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - copyText: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - confirmRun: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - askUser: helper (function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state))
#   - attachStore: state (not in scope at all call sites -> export as state)
if [ "${STEP_DONE:-0}" -lt 30 ]; then
  log "Step 30/30: runLineNow -> tui/keys-help (ex)"
  backup_file "$SRC_FILE" 30
  backup_file 'lib/tui/keys-help.js' 30 || true
  bun './tools/move-function.js' 'repl.js' 'runLineNow:lib/tui/keys-help.js' --lift-helper='runLineNow:forEach,saveSession,refreshGit,loadProxy,autoProxy,keylessProxy,recheckAfterIpChange,showBanner,aboutRows,realRoot,setMode,gatewayView,keyScopeCommand,refreshExplored,makeExploreClient,diagnoseModel,exploreEvent,backgroundReport,deepFor,rememberModel,updateCtxWindow,refreshStandby,runLine,gatewayHeaders,copyText,confirmRun,askUser' --lift-state='runLineNow:opts,agent,repl,gateway,startedAt,endpoint,startControl,cacheKey,envNames,exploreLanes,attachStore' --move
  git add -- "$SRC_FILE" 'lib/tui/keys-help.js' 2>/dev/null || git add -A
  commit_msg_subject='migrate: runLineNow  repl.js -> tui/keys-help (ex)'
  commit_msg_body=$(cat <<'__COMMIT_MSG_EOF__'
Moved: runLineNow (1849L, cost 680.0, gain 0.56)
  from repl.js:6458-8306
  to   lib/tui/keys-help.js (existing)

Lifted along:
  - opts (state): not in scope at all call sites -> export as state
  - forEach (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - agent (state): not in scope at all call sites -> export as state
  - saveSession (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - repl (state): mutated outside function -> shared mutable state across scopes
  - refreshGit (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - gateway (state): mutated outside function -> shared mutable state across scopes
  - loadProxy (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - autoProxy (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - keylessProxy (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - recheckAfterIpChange (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - showBanner (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - aboutRows (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - realRoot (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - startedAt (state): not in scope at all call sites -> export as state
  - endpoint (state): not in scope at all call sites -> export as state
  - setMode (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - startControl (state): mutated outside function -> shared mutable state across scopes
  - cacheKey (state): not in scope at all call sites -> export as state
  - envNames (state): not in scope at all call sites -> export as state
  - gatewayView (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - keyScopeCommand (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - refreshExplored (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - makeExploreClient (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - diagnoseModel (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - exploreEvent (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - exploreLanes (state): mutated inside function -> needs shared state export
  - backgroundReport (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - deepFor (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - rememberModel (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - updateCtxWindow (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - refreshStandby (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - runLine (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - gatewayHeaders (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - copyText (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - confirmRun (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - askUser (helper): function-scoped local helper (arrow/fn) -> convert to normal fn on move, not reassigned (never export as state)
  - attachStore (state): not in scope at all call sites -> export as state

Imports touched: resetJournal, runCommand, undoJournal, note, keysText, piped, ACCENT, keySectionTitles, panel, helpPanel, clearTimeout, ownSockets, annotateRates, setTimeout, pollDelay, red, setProxyEnabled, emit, noteIpChange, waveNote, exitIp, newExit, torHost, PrintError, exitAfterNewnym, ipChangePanel, externalIp, ipGroups, measure, fmtMs, getpid, keyValue, fileMode, S_IFDIR, addRoot, routeLine, fmtNum, MODES, MODE_INFO, dim, listSavedSessions, listSessions, sessionKey, readSession, getenv, loadSessionState, forgetEnvRecord, envText, readEnvRecord, loadTheme, saveTheme, THEME_ENTRIES, themeListLine, funnyName, ollamaModels, OllamaClient, readingPrompt, parseReading, buildTriageHandoff, loadKeyData, formatUsageWhichKeyRegainsQuota, eventsText, UsageStats, readUsage, quotaData, quotaPanel, quotaText, formatMeta, formatGatewayCanIKeepGoing, formatModelWhenDoesItComeBack, card, ratingCell, rateOf, loadAvailability, sortByRating, Exploration, Ratings, deepBudget, modelInfo, SPENT, costText, fitTable, probeCells, ARROWS, modelStatusTable, ttyGetWinSize, untilText, skipNote, saveSessionState, kindsText, backText, listSkills, skillDirs, listWidth, skillMarker, findSkill, skillMessage, SETTINGS, setSetting, unsetSetting, settingsPath, globalSettings, configDir, formatTable, profileFor, plainModel, KINDS, findPeers, memoryLines, HANDOFF_MODEL, lastBrief, expandHome, unquote, getcwd, fopen, briefSize, relPaths, traceChat, briefFrom, storeBrief, exploreProject, buildBrief, TOOLS, wrapHanging, loadFile, contextUsage, toolAllowed, renderContextUsage, isToolMessage, summarizeToolCalls, parseContextArgs, messageSelection, messageText, summarizeMessages, renderExport, popen, repairTurn, attachFiles, looksLikeBindingPrompt, bindingContext, namedFiles, PLAN_NOTE, repeatsChange, isBareContinue, continueStatus, WRITE_TOOLS, CONTINUE_ROUNDS, loadModalities, modalityOf, elideOldTurns, writeCount, directEdit, applyFileBlocks, scratchFiles
Top-level deps: flushState, tui, HELP_TEXT, HELP_SECTIONS, split, net, paneLines, proxyInfo, availability, lastExit, panels, SESSION_T0, resolveDir, retargetHarness, control, isDefaultSystem, formatSystemPrompt, systemNotes, gatherProjectContext, setVerbose, ui, restartHook, sessionsCommand, watchNet, setPhase, usageSession, gatewayRef, requestWindow, spentTokens, routeMeta, unavailableModels, modelNamesCache, showModelList, modelScope, fgHex, strengthColor, tierOf, lastSweep, bold, exploration, ratings, inKeysOnly, exploreOrder, panelInner, inKeyScope, getFilteredModels, likelyModels, standbyReady, standby, standbyHook, modelName, exhaustedPlatforms, skipError, isExhaustedError, skipModel, skipRetryMs, SKIP_COOLDOWN_MS, isUpstreamFailure, skipModels, servedVia, skippedModels, unskipModels, cleanupSkips, hopText, keyScope, isModelGlob, modelsForGlob, modelCycle, thinkNote, compactTable, bgAgents, statsRef, delegateKey, withDelegateNote, delegates, delegateCache, lastDelegate, delegateCandidates, delegateNotesOn, ROUTE_AXES, routeTarget, compactHook, ctxWindowNow, stepLog, localTrace, handoffHook, totalChars, pickClipboardTool, sessionName, runToolLoop, chatRound, rollbackTurn, stopRequested, stopKeys
__COMMIT_MSG_EOF__
  )
  if git diff --cached --quiet 2>/dev/null; then
    warn "nothing to commit for step 30"
  else
    git commit -m "$commit_msg_subject" -m "$commit_msg_body" >/dev/null
    MADE_COMMITS=$((MADE_COMMITS+1))
  fi
  if ! run_smoke "$SRC_FILE" 'runLineNow' 'lib/tui/keys-help.js'; then
    warn "rolling back step 30..."
    restore_backup "$SRC_FILE" 30 || true
    restore_backup 'lib/tui/keys-help.js' 30 || true
    if [ "${MADE_COMMITS:-0}" -gt 0 ]; then
      git reset --soft HEAD~1 >/dev/null 2>&1 || true
      git checkout -- "$SRC_FILE" 2>/dev/null || true
      MADE_COMMITS=$((MADE_COMMITS-1))
    fi
    save_state
    fail "smoke test failed at step 30 (runLineNow); aborted"
  fi
  STEP_DONE=30
  save_state
fi

log "Migration complete: $STEP_DONE/30 steps, 4350 lines"
log "Commits made: $MADE_COMMITS (rollback with: $0 rollback)"

