#!/usr/bin/env bash
# macOS and Linux: builds nightshift and schedules it (launchd, systemd or cron): a run every
# 15 minutes, plus an always-on dashboard at http://127.0.0.1:4777.
# Run it from the terminal you use every day: the schedule copies that terminal's PATH.
#
# Settings (environment variables, or pass flags through: ./scripts/install.sh --interval 600):
#   NIGHTSHIFT_INTERVAL_SECONDS=900   how often the board is checked
#   NIGHTSHIFT_DASHBOARD_PORT=4777    dashboard port; NIGHTSHIFT_DASHBOARD=0 skips the dashboard
#   NIGHTSHIFT_LABEL=dev.nightshift.run
set -euo pipefail
cd "$(dirname "$0")/.."

command -v node >/dev/null || { echo "Node 22 or newer is required (not found on PATH)."; exit 1; }
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || { echo "Node 22 or newer is required."; exit 1; }
npm ci
npm run build
if [[ ! -f nightshift.config.json || ! -f .env ]]; then
  node dist/cli.js setup
fi
node dist/cli.js install "$@"
