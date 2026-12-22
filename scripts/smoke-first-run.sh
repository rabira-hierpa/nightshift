#!/usr/bin/env bash
# Ubuntu first-run smoke: setup, install, doctor and run --dry-run in a throwaway HOME.
# Agents, gh, systemctl and crontab are stubbed. No secrets, no network, no real agents.
set -euo pipefail

CLI="$(cd "$(dirname "$0")/.." && pwd)/dist/cli.js"
if [[ ! -f "$CLI" ]]; then
  echo "run npm run build first" >&2
  exit 1
fi

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
export HOME="$WORK/home"
mkdir -p "$HOME"
unset XDG_CONFIG_HOME NIGHTSHIFT_LABEL NIGHTSHIFT_INTERVAL_SECONDS NIGHTSHIFT_DASHBOARD NIGHTSHIFT_DASHBOARD_PORT GH_TOKEN GITHUB_TOKEN
export NIGHTSHIFT_CONFIG="$HOME/.nightshift/nightshift.config.json"

BIN="$WORK/bin"
mkdir -p "$BIN"

cat >"$BIN/claude" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "auth" && "${2:-}" == "status" && "${3:-}" == "--json" && $# -eq 3 ]]; then
  echo '{"loggedIn":true,"authMethod":"claude.ai"}'
  exit 0
fi
if [[ "${1:-}" == "--version" && $# -eq 1 ]]; then
  echo "0.0.0-smoke (Claude Code)"
  exit 0
fi
echo "smoke stub: unexpected claude $*" >&2
exit 2
EOF

cat >"$BIN/cursor-agent" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "--help" && $# -eq 1 ]]; then
  echo "Usage: cursor-agent [options]  -p --force --trust --output-format stream-json"
  exit 0
fi
if [[ "${1:-}" == "status" && $# -eq 1 ]]; then
  echo "Logged in as smoke@example.invalid"
  exit 0
fi
if [[ "${1:-}" == "--version" && $# -eq 1 ]]; then
  echo "0.0.0-smoke"
  exit 0
fi
echo "smoke stub: unexpected cursor-agent $*" >&2
exit 2
EOF

cat >"$BIN/gh" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "auth" && "${2:-}" == "status" && $# -eq 2 ]]; then
  echo "✓ Logged in to github.com account smoke (stub)"
  exit 0
fi
echo "smoke stub: unexpected gh $*" >&2
exit 2
EOF

cat >"$BIN/systemctl" <<'EOF'
#!/usr/bin/env bash
exit 1
EOF

cat >"$BIN/crontab" <<'EOF'
#!/usr/bin/env bash
file="$HOME/.smoke-crontab"
if [[ "${1:-}" == "-l" && $# -eq 1 ]]; then
  if [[ -f "$file" ]]; then
    cat "$file"
    exit 0
  fi
  exit 1
fi
if [[ "${1:-}" == "-" && $# -eq 1 ]]; then
  cat >"$file"
  exit 0
fi
echo "smoke stub: unexpected crontab $*" >&2
exit 2
EOF

chmod +x "$BIN/claude" "$BIN/cursor-agent" "$BIN/gh" "$BIN/systemctl" "$BIN/crontab"
export PATH="$BIN:$PATH"

REMOTE="$WORK/remotes/github.com/smoke/app.git"
mkdir -p "$(dirname "$REMOTE")"
git init --bare -b main "$REMOTE"
REPO="$WORK/app"
git init -b main "$REPO"
cd "$REPO"
echo "smoke" > README.md
git add README.md
git -c user.name=smoke -c user.email=smoke@example.invalid commit -m init
git remote add origin "$REMOTE"
git push -u origin main
git remote set-head origin main

echo "== setup --source markdown =="
node "$CLI" setup --source markdown
test -f "$NIGHTSHIFT_CONFIG"
test -f "$REPO/tasks.md"
grep -q '"githubRepo": "smoke/app"' "$NIGHTSHIFT_CONFIG"

echo "== install --no-dashboard =="
node "$CLI" install --no-dashboard
grep -q 'nightshift' "$HOME/.smoke-crontab"

echo "== doctor =="
node "$CLI" doctor

echo "== run --dry-run =="
sed -i.bak 's/^Status: Backlog$/Status: Ready/' "$REPO/tasks.md"
rm tasks.md.bak
out=$(node "$CLI" run --dry-run)
echo "$out"
grep -q 'Dry run: would start MD-1' <<<"$out"

echo "smoke: ok"
