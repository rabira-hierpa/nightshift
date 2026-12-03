#!/usr/bin/env bash
# macOS and Linux: stops the schedule and the dashboard. Config, state and worktrees in ~/.nightshift stay.
set -euo pipefail
cd "$(dirname "$0")/.."
node dist/cli.js uninstall "$@"
