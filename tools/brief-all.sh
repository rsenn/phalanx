#!/bin/bash
# brief-all.sh: a brief of every ~/Desktop/NAME-docs.txt, in both modes.
#
#   tools/brief-all.sh [NAME...]
#
# NAME is a directory of ~/Sources. Per NAME, serially:
#   ingest   project-brief.js ~/Desktop/NAME-docs.txt   -> NAME-brief-SIZE.md
#   explore  project-brief.js ~/Sources/NAME --explore  -> NAME-brief-explore-SIZE.md
# Resumable: an existing output is skipped, and a run that died keeps its
# state file, so the rerun continues inside it. Failures are logged and the
# loop goes on; the exit status is the number of failed runs (max 125).
#
# Env: SIZE (6000)  MODEL  DEPTH (2)  DESKTOP (~/Desktop)  SOURCES (~/Sources)
#      STATE (~/.config/phalanx/brief-all: state files and brief-all.log)
#      QJSM (qjsm)  FORCE=1 redo the finished ones too
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
SIZE=${SIZE:-6000}
DEPTH=${DEPTH:-2}
DESKTOP=${DESKTOP:-$HOME/Desktop}
SOURCES=${SOURCES:-$HOME/Sources}
STATE=${STATE:-$HOME/.config/phalanx/brief-all}
QJSM=${QJSM:-qjsm}
LOG=$STATE/brief-all.log
mkdir -p "$STATE"

log() { printf '%s %s\n' "$(date '+%F %T')" "$*" | tee -a "$LOG" >&2; }

CHILD=
trap 'log "interrupted: rerun to continue"; [ -n "$CHILD" ] && kill "$CHILD" 2>/dev/null; exit 130' INT TERM

if [ $# -gt 0 ]; then names=("$@")
else
  names=()
  for f in "$DESKTOP"/*-docs.txt; do
    [ -e "$f" ] && n=$(basename "$f" -docs.txt) && names+=("$n")
  done
fi

total=$(( ${#names[@]} * 2 )); i=0 done_=0 skipped=0 failed=0
log "start: ${#names[@]} projects, $total runs, size $SIZE, log $LOG"

run() {  # run MODE NAME OUT INPUT [extra args]
  local mode=$1 name=$2 out=$3 input=$4; shift 4
  i=$((i + 1))
  local tag="[$i/$total] $name $mode"
  if [ -s "$out" ] && [ -z "${FORCE:-}" ]; then
    log "$tag: skipped, $out exists"; skipped=$((skipped + 1)); return
  fi
  if [ ! -e "$input" ]; then
    log "$tag: FAILED, $input does not exist"; failed=$((failed + 1)); return
  fi

  log "$tag: start -> $out"
  local t=$SECONDS
  "$QJSM" "$HERE/project-brief.js" "$input" "$@" --size "$SIZE" --format md \
    --state "$STATE/$name-$mode-$SIZE.json" --out "$out" ${MODEL:+--model "$MODEL"} \
    >>"$LOG" 2>&1 &
  CHILD=$!
  wait "$CHILD"; local rc=$?
  CHILD=
  if [ $rc -eq 0 ] && [ -s "$out" ]; then
    log "$tag: done in $((SECONDS - t))s"; done_=$((done_ + 1))
    rm -f "$STATE/$name-$mode-$SIZE.json"
  else
    log "$tag: FAILED (exit $rc) after $((SECONDS - t))s, state kept"; failed=$((failed + 1))
  fi
}

for name in "${names[@]}"; do
  run ingest  "$name" "$DESKTOP/$name-brief-$SIZE.md"         "$DESKTOP/$name-docs.txt" --depth "$DEPTH"
  run explore "$name" "$DESKTOP/$name-brief-explore-$SIZE.md" "$SOURCES/$name"          --explore
done

log "end: $done_ done, $skipped skipped, $failed failed"
[ $failed -gt 125 ] && failed=125
exit $failed
