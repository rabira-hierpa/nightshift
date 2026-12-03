# Windows: removes the scheduled tasks. Config, state and worktrees in ~\.nightshift stay.
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
node dist/cli.js uninstall @args
exit $LASTEXITCODE
