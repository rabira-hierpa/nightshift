---
name: nightshift
description: Run nightshift, which works Notion tasks overnight with coding agents and opens draft PRs. Use to set nightshift up, queue the current conversation as a task, report what happened overnight (PRs ready, blocked tasks), or resume a paused agent.
---

Call the CLI as `nightshift <cmd>` if it is on PATH, otherwise `node <nightshift checkout>/dist/cli.js <cmd>`. The CLI refuses to run when `NIGHTSHIFT=1` (inside nightshift's own agent sessions).

## Set up

1. If `nightshift` is not on PATH and there is no checkout: `npm install -g @rzcodes/nightshift` (config then lives in `~/.nightshift`).
2. Run `nightshift setup`.
3. Ask the user for the Notion integration secret, then write `NOTION_TOKEN=` to `.env` yourself (never echo it back).
4. Ask for the Notion page link, then run `nightshift setup --notion-page "<link>"`.
5. Fill `apps` in `nightshift.config.json` with the user's repo path, GitHub repo, base branch and checks.
6. Schedule with `nightshift install`. From a source checkout, use `./scripts/install.sh` (macOS/Linux) or `scripts\install.ps1` (Windows).
7. Run `nightshift doctor`. For each ✘ line, fix what its detail names, then run doctor again until nothing fails. Lines with – are optional agents.
8. Remind the user to turn off paid overflow (README [Billing switches](#billing-switches) / Quickstart step 1).

## Queue this conversation

1. Summarize the conversation into a title (imperative, under 80 characters), acceptance criteria (a checkable definition of done), and a body holding the context and decisions so far.
2. Choose App from `nightshift doctor` / config apps, Priority P1–P3 and Size S/M/L; ask the user only if unclear.
3. Run `nightshift add --title ... --app ... --priority ... --size ... --criteria ... --body ...`.
4. Report the key and link it prints.

## Report overnight

1. Run `nightshift status`.
2. For each app in the overnight section, relay its three points: PRs ready for review (with links), blocked tasks and why, and in-progress work. Also mention paused agents and window usage.
3. Suggest a next step for each blocked task.
4. Mention `nightshift sync` to pick up merges right away.

## Resume a pause

1. Run `nightshift status` to see the paused agent and its reason.
2. For a paywall or plan-used-up pause, ask the user to confirm the plan has room again (and paid overflow is still off).
3. Run `nightshift resume <claude|cursor|codex|local|all>`. Its task goes back to Ready.
