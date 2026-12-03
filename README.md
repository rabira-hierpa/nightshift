<p align="center">
  <img src="docs/logo.svg" width="128" height="128" alt="nightshift logo: a developer coding at night beside an AI agent">
</p>

<h1 align="center">nightshift</h1>

<p align="center">Self-hosted, overnight coding agents that stay inside the subscriptions you already pay for.</p>

It runs on your own Mac. You write tasks in Notion. Claude Code plans and reviews them. Cursor writes the code. You merge the pull request.

nightshift never goes past your plans. When a tool hits a limit or a paywall, nightshift stops, marks the task **Blocked** with the reason, and notifies you. It never buys credits and never merges.

```
Notion "Ready" ─▶ GitHub issue ─▶ worktree + branch ─▶ Claude Code: plan (read-only)
      ▲                                                     │
      │                                    Cursor: write code ◀─┐
      │                                                     │    │ fix rounds
      │                               checks (typecheck/lint/test) │
      │                                  Claude Code: review ──────┘
      └──── "In review" + PR link ◀── push + PR (you merge)
```

## What you need

- A Mac (scheduling uses launchd) with **Node 22+**, `git` and `gh`.
- A **Claude** subscription with Claude Code (`claude`), signed in with your account, not an API key.
- A **Cursor** subscription with its CLI (`cursor-agent`).
- A **Notion** workspace, and the GitHub repos you want worked on, cloned locally.

## Set it up

1. **Turn off paid overflow on both plans.** This is what makes "never buy credits" a hard guarantee:
   - Claude: claude.ai → Settings → Usage → **Usage credits: off**.
   - Cursor: dashboard → Spending → **on-demand usage: off**.
2. **Sign in to the CLIs:** `claude auth login`, `cursor-agent login`, `gh auth login`.
3. **Clone and build:**
   ```sh
   git clone <this repo> nightshift && cd nightshift
   npm ci && npm run build
   node dist/cli.js setup        # creates nightshift.config.json and .env
   ```
4. **Notion:** create an internal integration at notion.so/profile/integrations with *Read, Update and Insert content* and *Read and Insert comments*. Put its secret in `.env` as `NOTION_TOKEN=…`. Make a page for nightshift, share it with the integration (••• → Connections), then create the Tasks board on it:
   ```sh
   node dist/cli.js setup --notion-page "<link to that page>"
   ```
   This creates every field nightshift uses and saves the board's id in your config.
5. **Your apps:** edit `apps` in `nightshift.config.json`: name (it must match an **App** option on the board), local repo path, GitHub repo, base branch, setup command and checks.
6. **Schedule it.** Run this **from the terminal you use every day**: the schedule copies that terminal's PATH, so the agents, git hooks and checks find the same tools you do (bun, pnpm, nvm's node and so on).
   ```sh
   ./scripts/install.sh             # run every 15 min + at login, dashboard always on
   node dist/cli.js doctor          # every line should be ✔
   node dist/cli.js doctor --live   # also sends one tiny prompt to each tool
   ```
   Installed a new tool or changed your PATH? Run `./scripts/install.sh` again. `doctor` tells you when the schedule's PATH differs from your terminal's.

## Daily use

- Write a task on the Notion **Tasks** board: title, App, Priority, Size and **Acceptance criteria** (the definition of done). Set Status to **Ready**.
- Within 15 minutes nightshift picks up the highest-priority Ready task. The plan, the review and the result are added to the task page, and the PR link goes in **PR**.
- **Dashboard:** http://127.0.0.1:4777 has three tabs:
  - **Overview:** delivery stats (PRs per week, success and first-pass rate, cycle time, queue, review wait, blocked), the usage window with a Reset button, outcomes per day, why runs fail, time per step, a per-app table, recent runs and the live log.
  - **Board:** the Notion tasks as columns by status, filtered by app, priority or search.
  - **Settings:** models, apps, scheduling and notifications, saved to `nightshift.config.json` (validated first). Secrets stay in `.env`.
- **App icons:** every task page in Notion gets its app's logo as its icon, so the board shows at a glance which app a task is for. nightshift finds the logo in the repo (`logo.png`, `icon.png`, `apple-touch-icon.png`, `favicon.png` and so on). Set `apps[].icon` to an emoji, an https image URL or an image path to choose another.

## Models

Claude Code plans and reviews, and Cursor writes the code. Unset means the tool's own default.

```sh
nightshift models                                   # what's in use
nightshift models --list                            # choices (Cursor's come from `cursor-agent models`)
nightshift models --plan opus --review sonnet --code auto
nightshift models --code default                    # back to the tool's default
```

The same fields are on the dashboard's Settings tab. Bigger models use more of your plan per task. nightshift still stops at the limit and never buys credits.

## Commands

| Command | What it does |
|---|---|
| `nightshift run [--dry-run]` | One tick. The schedule runs this. `--dry-run` shows what would start. |
| `nightshift status` | Window, pauses and board counts in the terminal. |
| `nightshift dashboard [--port] [--host]` | Serves the dashboard. `install.sh` keeps one running. |
| `nightshift models [--plan] [--review] [--code] [--list]` | Shows or sets the planning, review and coding models. |
| `nightshift icons [--list] [--force]` | Puts each app's logo on its Notion task pages (also done on every run). |
| `nightshift reset [--no-run]` | Starts a fresh usage window now and kicks off a run. Also on the dashboard. |
| `nightshift resume [claude\|cursor\|all]` | Clears a pause after you've checked your plan. |
| `nightshift doctor [--live]` | Checks the setup, including what the scheduled job can see. |
| `nightshift setup [--notion-page <link>]` | Creates the config and .env, and the Notion board. |

Use them as `node dist/cli.js <command>` or `npm link` once for a global `nightshift`.

## The window and the budget

| Guard | What it does |
|---|---|
| Claude's 5-hour limit | nightshift keeps starting Ready tasks until Claude Code itself reports the 5-hour limit. It then pauses Claude until the reset time Claude gives, and the task goes back to **Ready** by itself. There's no fixed task count. |
| Headroom (optional) | Set `window.stopAtUtilization` (e.g. `0.8`) to stop starting tasks at that share of Claude's window, so you keep some for yourself. The default `1` uses it all. `window.maxTasksPerWindow` adds an optional task cap. |
| Manual reset | `nightshift reset`, or **Reset window** on the dashboard, starts a fresh window now, clears timed pauses and starts a run. Paywall pauses still need `nightshift resume`. If Claude's limit hasn't really reset, the run just stops at the limit again. |
| Weekly limit hit | The tool is paused until its reset. The task goes back to **Ready** by itself afterwards. |
| Paywall / plan used up | The tool is paused until you run `nightshift resume`. You get a notification and a Notion comment. |
| Paid overage detected | Claude Code reports `isUsingOverage`. nightshift kills the run at once. |
| Pay-per-token keys | API-key variables are removed from the agents' environment, and `doctor` fails if Claude is signed in with an API key. |
| Missing program | A `command not found` or `ENOENT` stops the whole run, so one setup problem doesn't fail every task in the window. |

Work done before a pause or failure stays on the task's branch and worktree (`~/.nightshift/worktrees`). On the next run nightshift reuses the saved plan and the code already written, so it doesn't spend usage on them again.

## Install settings

Environment variables for `scripts/install.sh`:

| Variable | Default | |
|---|---|---|
| `NIGHTSHIFT_INTERVAL_SECONDS` | `900` | How often the board is checked. |
| `NIGHTSHIFT_DASHBOARD_PORT` | `4777` | Dashboard port. |
| `NIGHTSHIFT_DASHBOARD` | `1` | `0` skips the always-on dashboard. |
| `NIGHTSHIFT_LABEL` | `dev.nightshift.run` | launchd label (the dashboard is `<label>.dashboard`). |

The dashboard listens on 127.0.0.1 only. To reach it from another machine, run `nightshift dashboard --host 0.0.0.0` with `NIGHTSHIFT_DASHBOARD_TOKEN` set, and open `http://<mac>:4777/?token=<token>`. It refuses to listen beyond localhost without a token. Prefer a private network such as Tailscale over the open internet.

`./scripts/uninstall.sh` removes both jobs. Config, state and worktrees stay.

## Project layout

Feature folders: each feature keeps its command, its logic and its tests together.

```
src/
  cli.ts                 entry point: the command list and help
  context.ts             wires config, state and the Notion board
  shared/                config, state store, process runner, notifications, command type
  features/
    scheduler/           `run` and `resume`, usage-window rules
    pipeline/            one task end to end: plan → code → checks → review → PR; prompts
    agents/              Claude Code and Cursor CLI drivers, limit/paywall detection
    board/               Notion Tasks board
    git/                 worktrees, branches, issues, PRs
    status/              `status` and the shared snapshot
    dashboard/           `dashboard`: HTTP server, log stats, the page (overview, board, settings)
    icons/               `icons`: logo detection, Notion page icons
    models/              `models`: model choices for each step
    doctor/              `doctor`
    setup/               `setup`, Notion board creation
```

## Notes

- The agents run unattended with file and shell access, limited to the task's worktree. Your own checkout is never touched, and nothing is merged automatically.
- Repo git hooks run on push, as they would for you. If one needs a tool the schedule can't find, the task stops with `command not found`. Run `./scripts/install.sh` again from your terminal.
- Logs: `~/.nightshift/nightshift.log` (also in the dashboard) and `~/.nightshift/launchd.*.log`.
- `npm test` runs the unit tests plus an end-to-end test that uses fake `claude`, `cursor-agent` and `gh` binaries against a real git repo.

## License

[MIT](LICENSE)
