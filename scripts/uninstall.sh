#!/bin/zsh
# Stops the schedule. Your config, state and worktrees in ~/.nightshift stay.
set -euo pipefail
LABEL="com.rzcodes.nightshift"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "nightshift unscheduled."
