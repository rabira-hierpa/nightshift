#!/bin/zsh
# Stops the schedule and the dashboard. Your config, state and worktrees in ~/.nightshift stay.
set -euo pipefail
LABEL="${NIGHTSHIFT_LABEL:-dev.nightshift.run}"
for label in "$LABEL" "$LABEL.dashboard" com.rzcodes.nightshift; do
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  rm -f "$HOME/Library/LaunchAgents/$label.plist"
done
echo "nightshift unscheduled."
