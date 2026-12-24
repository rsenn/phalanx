#!/bin/bash
# architect-monitor.sh - Launch Claude Code as external Phalanx Architect
# Usage: ./scripts/architect-monitor.sh [SESSION_NAME] [CLAUDE_MODEL]

set -euo pipefail

SESSION="${1:-phalanx-session}"
CLAUDE_MODEL="${2:-claude-3-sonnet}"
LOG_DIR="/tmp/phalanx-architect"
MONITOR_LOG="${LOG_DIR}/${SESSION}-monitor.log"
INTERVENTION_LOG="${LOG_DIR}/${SESSION}-interventions.log"

mkdir -p "$LOG_DIR"

echo "=== Phalanx External Architect ==="
echo "Session: $SESSION"
echo "Model: $CLAUDE_MODEL"
echo "Monitor Log: $MONITOR_LOG"
echo "Intervention Log: $INTERVENTION_LOG"
echo ""
echo "Starting monitor stream..."
echo "Press Ctrl+C to stop monitoring (Claude continues running)"
echo ""

# Start background monitor
phalanx-ctl -s "$SESSION" monitor --json > "$MONITOR_LOG" &
MONITOR_PID=$!

# Cleanup on exit
cleanup() {
    echo ""
    echo "Stopping monitor (PID $MONITOR_PID)..."
    kill "$MONITOR_PID" 2>/dev/null || true
    wait "$MONITOR_PID" 2>/dev/null || true
    echo "Monitor stopped. Logs preserved in $LOG_DIR"
}
trap cleanup EXIT INT TERM

# Wait for monitor to initialize
sleep 2
if ! kill -0 "$MONITOR_PID" 2>/dev/null; then
    echo "ERROR: Monitor failed to start. Is session '$SESSION' running?"
    echo "Start it with: phalanx --listen --name $SESSION --model <MODEL>"
    exit 1
fi

echo "Monitor active. Launching Claude Code Architect..."
echo ""

# Launch Claude Code with architect briefing
claude \
    --model "$CLAUDE_MODEL" \
    --system "$(cat docs/architect-briefing.md)" \
    --prompt "You are now connected as the Phalanx Architect for session '${SESSION}'. 
Monitor ${MONITOR_LOG} for real-time activity. 
Log all proposed interventions to ${INTERVENTION_LOG} with timestamps.
Wait for human approval before executing any phalanx-ctl steer commands.
Begin by acknowledging this session and describing your observation strategy."

# Claude exits; monitor continues until Ctrl+C
wait "$MONITOR_PID"
