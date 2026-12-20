# Security

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.2.x   | Yes       |
| < 0.2   | No        |

## Reporting a vulnerability

Report privately through [GitHub private vulnerability reporting](https://github.com/rabira-hierpa/nightshift/security/advisories/new). Do not open a public issue.

Expect an acknowledgement within 7 days.

## Scope

nightshift runs coding agents unattended on your machine with your credentials.

**In scope:** anything that breaks the safety promises. That includes:

- pushing outside a nightshift branch
- force-pushing or skipping git hooks
- writing outside the worktree
- leaking tokens such as `NOTION_TOKEN` or the `gh` auth token into logs, PR bodies or the dashboard
- a dashboard reachable from beyond localhost (foreign `Host` headers when no token is set)
- spending past the budget/billing switches (API keys and usage credits for Claude)
- merging a PR when Auto-merge is off
- routing a local model to a hosted endpoint when `allowRemote` is false

**Out of scope:** vulnerabilities in Claude Code, Cursor, Codex or the model providers themselves.
