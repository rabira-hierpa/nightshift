# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `nightshift doctor --report` prints a redacted block to paste into an issue; doctor and the dashboard checklist link to a new Setup stalled issue form when anything is red; the dashboard asks "How did your first night go?" once after the first PR (dismissable). No telemetry (NS-61).

### Changed

- One pitch across CLI help, README and site (tasks.md / GitHub Issues / Notion → plan, code, review agents → PR, inside your subscription); README gains a "How it differs" section; Windows is labelled "beta, not tested in CI" (NS-60).

### Fixed

- `nightshift install` now saves Homebrew's stable `opt` node link (e.g. `/opt/homebrew/opt/node@22/bin/node`) in place of the versioned Cellar path, so a `brew upgrade` no longer breaks every scheduled run. New doctor and dashboard line "scheduled node exists" fails when the job's node is missing or a different major than this terminal's, with a hint to run `nightshift install` again (NS-62).
- `nightshift <command> --help` / `-h` now prints that command's usage instead of running it (run, install, reset…), and an unknown flag exits 1 with the usage line instead of being ignored (NS-59).

## [0.2.0] - 2026-12-20

### Added

- CHANGELOG, SECURITY, CONTRIBUTING, and the issue and PR templates (NS-54).
- Codex CLI as an agent, experimental (NS-28).
- Safety-promise regression tests (NS-53).
- Dashboard first-run checklist (NS-52).
- npm release as `@rzcodes/nightshift` with a provenance workflow (NS-50).
- Quickstart rewrite with tasks.md and GitHub Issues first (NS-51).
- First-run fixes from the live install test (NS-58).
- Clean-machine install check (NS-49).
- CI on pull requests for ubuntu and macOS.
- Before/after screenshots in PR descriptions for UI changes (NS-57).
- Horizontal scrolling on the dashboard Board (NS-56).
- Optional auto-merge, plus closing GitHub issues when their PR merges (NS-46).
- One-line install / npm (NS-29).
- The 9-part dashboard redesign (NS-37..45).
- Task sources beyond Notion: GitHub Issues and tasks.md (NS-27).
- Claude Code, Cursor or local models.
- MIT license.

### Changed

- Cross-platform and model-agnostic agent support.

[Unreleased]: https://github.com/rabira-hierpa/nightshift/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/rabira-hierpa/nightshift/releases/tag/v0.2.0
