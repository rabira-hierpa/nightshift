# Windows: builds nightshift and schedules it with Task Scheduler: a run every 15 minutes, plus a
# dashboard at http://127.0.0.1:4777 started at logon.
# Run it from the PowerShell you use every day: the schedule copies this window's PATH.
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 [--interval 600] [--port 4777] [--no-dashboard]
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw "Node 22 or newer is required (not found on PATH)." }
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'
if ($LASTEXITCODE -ne 0) { throw "Node 22 or newer is required." }
npm ci; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not (Test-Path nightshift.config.json) -or -not (Test-Path .env)) {
  node dist/cli.js setup; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
node dist/cli.js install @args
exit $LASTEXITCODE
