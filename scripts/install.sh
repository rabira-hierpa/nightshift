#!/bin/zsh
# Builds nightshift and schedules it with launchd (every 15 minutes and at login).
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.rzcodes.nightshift"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGDIR="$HOME/.nightshift"
INTERVAL="${NIGHTSHIFT_INTERVAL_SECONDS:-900}"

cd "$DIR"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || { echo "Node 22 or newer is required."; exit 1; }
npm ci
npm run build

if [[ ! -f nightshift.config.json ]]; then
  cp nightshift.config.example.json nightshift.config.json
  echo "Created nightshift.config.json: check repo paths in it."
fi
if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "Created .env: paste your Notion integration secret into it."
fi

# launchd starts with a bare PATH, and zsh -l only reads ~/.zprofile, so tools that
# ~/.zshrc puts on PATH (claude and cursor-agent in ~/.local/bin, nvm's node) would be
# missing. Record where each one is now, so the schedule finds the same programs.
JOBPATH="$HOME/.local/bin"
for tool in node claude cursor-agent gh git; do
  bin="$(command -v "$tool" || true)"
  [[ -n "$bin" ]] || { echo "Not found on PATH: $tool. Install it, then run this again."; exit 1; }
  JOBPATH="$JOBPATH:$(dirname "$bin")"
done
JOBPATH="$JOBPATH:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
JOBPATH="$(printf '%s' "$JOBPATH" | awk -v RS=: '!seen[$0]++' | paste -sd: -)"  # drop repeats

mkdir -p "$LOGDIR" "$HOME/Library/LaunchAgents"
sed -e "s|__DIR__|$DIR|g" -e "s|__LOGDIR__|$LOGDIR|g" -e "s|__INTERVAL__|$INTERVAL|g" -e "s|__PATH__|$JOBPATH|g" \
  launchd/$LABEL.plist.template > "$PLIST"
plutil -lint "$PLIST" >/dev/null

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "Scheduled: $PLIST (every $INTERVAL s)."
echo "Next: node dist/cli.js doctor"
