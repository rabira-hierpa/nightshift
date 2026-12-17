# Contributing

## Setup

Node >= 22, then `npm ci`.

## Checks

`npm run typecheck`, `npm test` and `npm run build` must pass. CI runs them on ubuntu and macOS (see `.github/workflows/ci.yml`).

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
