# Contributing

## Setup

Node >= 22, then `npm ci`.

## Checks

`npm run typecheck`, `npm test` and `npm run build` must pass. CI runs them on ubuntu and macOS (see `.github/workflows/ci.yml`).

The `ubuntu first-run smoke` job (`scripts/smoke-first-run.sh`) runs `setup --source markdown`, `install`, `doctor` and `run --dry-run` in a clean HOME and an empty repo with a local bare remote, with `claude`, `cursor-agent`, `gh`, `systemctl` and `crontab` stubbed. It does not cover real agents (no real Claude/Cursor/Codex calls or sign-ins) or real systemd/cron scheduling (the scheduler is stubbed, so no timer or cron entry is ever installed or fired). You can run the script locally on Linux after `npm run build`.

## Branches

Work on a branch off `dev` and open PRs against `dev`. `main` is the release branch. Releases follow `docs/releasing.md`.

## Pull requests

Keep them small. Add or update tests. Add a line under `## [Unreleased]` in `CHANGELOG.md`. Include before/after screenshots for dashboard/UI changes.

## Issues

Use the issue templates. Task issues should have an `Acceptance criteria` section, because nightshift reads GitHub Issues as tasks.

## Security

See [SECURITY.md](SECURITY.md).

## License

Contributions are under MIT ([LICENSE](LICENSE)).
