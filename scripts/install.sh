#!/bin/zsh
# Builds nightshift and schedules it with launchd: a run every 15 minutes (and at login),
# plus an always-on dashboard at http://127.0.0.1:4777.
# Run it from the terminal you use every day: the schedule copies that terminal's PATH.
#
# Settings (environment variables):
#   NIGHTSHIFT_LABEL=dev.nightshift.run     launchd label prefix
#   NIGHTSHIFT_INTERVAL_SECONDS=900         how often the board is checked
#   NIGHTSHIFT_DASHBOARD_PORT=4777          dashboard port; NIGHTSHIFT_DASHBOARD=0 skips the dashboard
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="${NIGHTSHIFT_LABEL:-dev.nightshift.run}"
AGENTS="$HOME/Library/LaunchAgents"
LOGDIR="$HOME/.nightshift"
INTERVAL="${NIGHTSHIFT_INTERVAL_SECONDS:-900}"
PORT="${NIGHTSHIFT_DASHBOARD_PORT:-4777}"
DASHBOARD="${NIGHTSHIFT_DASHBOARD:-1}"
DOMAIN="gui/$(id -u)"

cd "$DIR"
NODE="$(command -v node || true)"
[[ -n "$NODE" ]] || { echo "Node 22 or newer is required (not found on PATH)."; exit 1; }
"$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || { echo "Node 22 or newer is required."; exit 1; }
npm ci
npm run build

if [[ ! -f nightshift.config.json || ! -f .env ]]; then
  "$NODE" dist/cli.js setup
fi

# launchd starts jobs with a bare PATH, and login shells skip ~/.zshrc, where tools like
# claude, cursor-agent, bun or nvm's node usually get added. So the jobs get this terminal's
# PATH, plus the folders of the required tools, plus the system defaults.
JOBPATH="$PATH"
for tool in node claude cursor-agent gh git; do
  bin="$(command -v "$tool" || true)"
  [[ -n "$bin" ]] || { echo "Not found on PATH: $tool. Install it, then run this again."; exit 1; }
  JOBPATH="$JOBPATH:$(dirname "$bin")"
done
JOBPATH="$JOBPATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
# Keep absolute folders that exist, without repeats.
JOBPATH="$(printf '%s' "$JOBPATH" | tr ':' '\n' | awk '/^\// && !seen[$0]++' | while read -r d; do [[ -d "$d" ]] && print -r -- "$d"; done | paste -sd: -)"

render() { # template → plist
  sed -e "s|__DIR__|$DIR|g" -e "s|__LOGDIR__|$LOGDIR|g" -e "s|__INTERVAL__|$INTERVAL|g" -e "s|__PATH__|$JOBPATH|g" \
      -e "s|__LABEL__|$LABEL|g" -e "s|__NODE__|$NODE|g" -e "s|__HOME__|$HOME|g" -e "s|__PORT__|$PORT|g" "$1" > "$2"
  plutil -lint "$2" >/dev/null
}
load() { # plist label
  launchctl bootout "$DOMAIN/$2" 2>/dev/null || true
  # bootout returns before the job is gone; bootstrapping too soon fails with error 5.
  for _ in {1..20}; do launchctl print "$DOMAIN/$2" >/dev/null 2>&1 || break; sleep 0.5; done
  launchctl bootstrap "$DOMAIN" "$1"
}

mkdir -p "$LOGDIR" "$AGENTS"

# Older installs used another label: remove it so nothing runs twice.
for old in com.rzcodes.nightshift; do
  if [[ "$old" != "$LABEL" ]]; then
    launchctl bootout "$DOMAIN/$old" 2>/dev/null || true
    rm -f "$AGENTS/$old.plist"
  fi
done

render launchd/run.plist.template "$AGENTS/$LABEL.plist"
load "$AGENTS/$LABEL.plist" "$LABEL"
echo "Scheduled: $LABEL (every $INTERVAL s)."

if [[ "$DASHBOARD" != "0" ]]; then
  render launchd/dashboard.plist.template "$AGENTS/$LABEL.dashboard.plist"
  load "$AGENTS/$LABEL.dashboard.plist" "$LABEL.dashboard"
  echo "Dashboard: http://127.0.0.1:$PORT"
else
  launchctl bootout "$DOMAIN/$LABEL.dashboard" 2>/dev/null || true
  rm -f "$AGENTS/$LABEL.dashboard.plist"
fi
echo "Next: node dist/cli.js doctor"
