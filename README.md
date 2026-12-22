<p align="center">
  <img src="docs/logo.svg" width="128" height="128" alt="nightshift logo: a developer coding at night beside an AI agent">
</p>

<h1 align="center">nightshift</h1>

<p align="center">Self-hosted, overnight coding agents that stay inside the subscriptions you already pay for.</p>

<p align="center"><strong>tasks.md / GitHub Issues / Notion → plan, code, review agents → PR, inside your subscription</strong></p>

<p align="center"><a href="https://github.com/rabira-hierpa/nightshift/actions/workflows/ci.yml"><img src="https://github.com/rabira-hierpa/nightshift/actions/workflows/ci.yml/badge.svg?branch=dev" alt="CI status"></a></p>

It runs on your own computer: macOS (supported), Linux (beta) and Windows (beta, not tested in CI). You write tasks in a local `tasks.md`, GitHub Issues, or Notion. An agent plans each one, an agent writes the code, an agent reviews it, and you merge the pull request.

The agents are the ones you already have: **Claude Code**, **Cursor**, **Codex** (experimental), or a **local model** through any OpenAI-compatible server (Ollama, LM Studio, llama.cpp, vLLM). One of them is enough. With several, each job goes to your preferred one, and to the next when it hits its limit.

nightshift never goes past your plans. When an agent hits a limit or a paywall, nightshift pauses it and carries on with another agent if there is one. Otherwise it marks the task **Blocked** with the reason and notifies you. It never buys credits and never merges unless you turn on Auto-merge for an app.

```
Task "Ready" (tasks.md / Issues / Notion) ─▶ GitHub issue ─▶ worktree + branch ─▶ plan agent (read-only)
      ▲                                                     │
      │                                         code agent ◀─┐
      │                                                     │    │ fix rounds
      │                               checks (typecheck/lint/test) │
      │                                      review agent ─────────┘
      └──── "In review" + draft PR ◀── push + PR (you merge) ─▶ "Done"
```

## How it differs

- **Separate plan, code and review agents:** a read-only plan agent, a code agent and a review agent with fix rounds, not one agent marking its own work.
- **Stays inside your subscriptions:** it refuses per-token / usage-based billing, never buys credits, and pauses or switches agents at a limit (see [Billing switches](#billing-switches)).
- **Runs locally on a schedule with a usage window:** launchd / systemd / Task Scheduler on your machine, inside the hours you set (see [The window and the budget](#the-window-and-the-budget)).
- **The safety promises are tested in CI** by regression tests: never merges unless you opt in, never buys credits, and refuses to run inside its own agent sessions.

Hosted coding agents (for example GitHub Copilot coding agent, Cursor background agents) run in the vendor's cloud and are billed by that vendor; nightshift runs on your computer and drives the agent CLIs you already subscribe to. Other open-source overnight runners: compare on the points above: separate review agent, billing guard, usage window, CI-tested safety.

## What you need

- **macOS** (supported), **Linux** or **Windows** (beta, see [Platform support](#platform-support)), with **Node 22+**, `git` and `gh`.
- **At least one agent:**
  - a **Claude** subscription with Claude Code (`claude`), signed in with your account, not an API key;
  - a **Cursor** subscription with its CLI (`cursor-agent`);
  - a **ChatGPT** plan with the Codex CLI (`codex`, experimental), signed in with ChatGPT, not an API key;
  - a **local model** served over an OpenAI-compatible API (see [Local models](#local-models)).
- A **task source**: a `tasks.md` file in your repo (simplest), GitHub Issues, or optionally Notion — and the GitHub repos you want worked on, cloned locally.

## Quickstart

About 5 minutes from zero to your first draft PR, with no Notion account needed.

1. **Turn off paid overflow.** Do this first — see [Billing switches](#billing-switches).
2. **Sign in:** `claude auth login`, `cursor-agent login` and/or `codex login`, then `gh auth login` and `gh auth setup-git`. Without `gh auth setup-git`, `git fetch` fails even when `gh` itself is signed in.
3. **Set up from inside your repo.** Install the CLI once, then run setup in the repo you want worked on:
   ```sh
   npm install -g @rzcodes/nightshift
   cd ~/code/your-repo        # a clone with a GitHub origin
   nightshift setup --source markdown
   ```
   This creates `~/.nightshift/nightshift.config.json` and `.env`, adds this repo as the app, fills `checks` from `package.json` scripts (typecheck / lint / test) when they are empty, and writes `tasks.md`. Alternative — GitHub Issues: `nightshift setup --source github` creates the `nightshift:*` labels; label an issue `nightshift:ready`.
4. **Write one task.** In `tasks.md`:
   ```md
   ## MD-1: Add dark mode
   Status: Ready

   ### Acceptance criteria
   - Toggle switches themes without a reload
   ```
   Or label a GitHub issue `nightshift:ready`.
5. **Check and run once** (still in your app repo):
   ```sh
   nightshift doctor
   nightshift run
   ```
   Then `gh pr list --draft` shows the PR. `doctor` flags missing sign-ins and a missing git `user.name` / `user.email`.
6. **Schedule it (optional).** With the global `nightshift` from step 3, run this **from the terminal you use every day** — the schedule copies that terminal's PATH, so the agents, git hooks and checks find the same tools you do (bun, pnpm, nvm's node and so on):
   ```sh
   nightshift install
   ```
   It uses the OS's own scheduler:

   | OS | Runs every 15 min with | Dashboard |
   |---|---|---|
   | macOS (supported) | launchd (`~/Library/LaunchAgents`) | launchd, always on |
   | Linux (beta) | a systemd user timer, or cron without systemd | systemd service, or cron `@reboot` |
   | Windows (beta) | Task Scheduler (`nightshift\…` tasks, no console window) | started at logon |

   Then check everything:
   ```sh
   nightshift doctor --live     # also sends one tiny prompt to each available agent
   nightshift doctor --report   # redacted block to paste into a Setup stalled issue
   ```
   Installed a new tool or changed your PATH? Run `nightshift install` again. `doctor` tells you when the schedule's PATH differs from your terminal's. On Linux, `loginctl enable-linger $USER` keeps the systemd timer running while you're logged out.

To add more repos, edit `apps` in the config or on the dashboard's Settings tab.

From source: `git clone <this repo> nightshift && cd nightshift`, `npm ci && npm run build`, then `node dist/cli.js setup` (config stays in the clone folder). Or `./scripts/install.sh` (macOS / Linux) / `powershell -ExecutionPolicy Bypass -File scripts\install.ps1` (Windows) to build and schedule.

## Billing switches

- [ ] Claude: claude.ai → Settings → Usage → **Usage credits: off**.
- [ ] Cursor: dashboard → Spending → **on-demand usage: off**.
- [ ] Codex: don't buy Codex credits (chatgpt.com → Codex → Usage); an exhausted limit pauses Codex until it resets.
- [ ] Claude Code is signed in with your subscription, not an API key (`nightshift doctor` fails otherwise). Remove `ANTHROPIC_API_KEY` from your shell profile.
- [ ] Codex is signed in with ChatGPT, not an API key (`nightshift doctor` fails otherwise).
- [ ] Local model: leave `agents.local.allowRemote` false so hosted pay-per-token endpoints are refused.
- [ ] Optional: `window.stopAtUtilization` to keep headroom for yourself.

nightshift also strips API-key variables from agent environments and kills a run that reports overage (see [The window and the budget](#the-window-and-the-budget)).

## Task sources

Config:

```json
"source": { "type": "notion" | "github" | "markdown", "path": "tasks.md" }
```

`path` is used only for markdown (relative to each app's `repoPath`, or absolute). Unset `source` means Notion for backward compatibility; the [Quickstart](#quickstart) passes `--source markdown` explicitly.

### Markdown (`tasks.md`)

`nightshift setup --source markdown` writes a `tasks.md` in each app repo that exists:

```md
# Tasks

## MD-1: Add dark mode
Status: Ready
Priority: P1
Size: S

Free text brief…

### Acceptance criteria
- …
```

Set `Status: Ready` to queue a task. Prefer a `KEY-n:` heading prefix so renaming the title doesn't orphan plan files or branches. nightshift edits `tasks.md` in your main clone (not committed, not in the PR); worktrees branch from `origin/<base>`, so the PR is unaffected.

### GitHub Issues

`nightshift setup --source github` creates the `nightshift:*` status labels in each app's repo. Label an issue `nightshift:ready` to queue it. nightshift moves the label through planning / coding / verifying / in-review / blocked / done, and posts the plan, review, result and PR link as comments. Optional labels: `P1` / `P2` / `P3` (or `priority:P1`) and `size:S` / `size:M` / `size:L`. Put an `## Acceptance criteria` section in the issue body for the definition of done. Very large repos are listed with `--limit 300`; older labelled issues may not appear on the dashboard.

## Notion (optional)

Create an internal integration at [notion.so/profile/integrations](https://www.notion.so/profile/integrations) with *Read, Update and Insert content* and *Read and Insert comments*. Put its secret in `.env` as `NOTION_TOKEN=…`. Make a page for nightshift, share it with the integration (••• → Connections), then create the Tasks board on it:

```sh
nightshift setup --notion-page "<link to that page>"
```

This creates every field nightshift uses and saves the board's id in your config. The **App** option on the board must match the app name in your config.

**Notion-only features:** page icons and syncing **App** select options apply only to the Notion source; GitHub and markdown skip them. `nightshift add` and `nightshift icons` are Notion-only too — with markdown or GitHub Issues, write the task in `tasks.md` or label an issue instead.

**Order and dependencies:** to make tasks that edit the same files run one after another, link them with the optional **Depends on** relation (add it to the board as a relation to the board itself; its other side can be called **Blocks**). A Ready task waits until every task it depends on is **Done**, that is until you merge that PR, so each one starts from a base branch that already has the work before it and the PRs don't conflict. Start now refuses a task that is still waiting.

**App icons:** every task page in Notion gets its app's logo as its icon, so the board shows at a glance which app a task is for. nightshift finds the logo in the repo (`logo.png`, `icon.png`, `apple-touch-icon.png`, `favicon.png` and so on). Set `apps[].icon` to an emoji, an https image URL or an image path to choose another.

## Daily use

- Queue a task: `Status: Ready` in tasks.md, the `nightshift:ready` label on an issue, or Status **Ready** on the Notion board. Give it **Acceptance criteria** (the definition of done).
- Within 15 minutes nightshift picks up the highest-priority Ready task. The plan, the review and the result are added to the task as comments / page content, and the PR link goes in **PR**.
- **Merging:** when you merge a task's PR, nightshift moves the task to **Done** on its next run and removes the task's worktree. This works for **In review** tasks and for **Blocked** tasks whose draft PR you finished yourself. If you close an **In review** PR without merging, the task goes to **Blocked**. To check now instead of waiting for the next run, use `nightshift sync`. It uses `gh`, so it needs no agent and no window. When the task moves to **Done**, nightshift closes the linked GitHub issue with a "Closed by PR …" comment, because GitHub only auto-closes issues for PRs into the default branch and nightshift PRs target `baseBranch` (e.g. `dev`).
- **Auto-merge (opt-in):** per-app `autoMerge` (default false; Settings → app → Auto-merge). PRs still open as drafts. Once you mark one ready and it has no failing or pending checks, no blocking review and no conflicts, nightshift runs `gh pr merge --auto --squash`, so GitHub merges it when the required checks and reviews pass. It never uses `--admin` and never bypasses branch protection or hooks. Logged on the task and on the PR. The repo must have GitHub's "Allow auto-merge" setting on, or the call fails and is only logged (not written to the task) until the next tick.
- **After the PR:** each run, before new tasks, checks the open PR of every **In review** task for failing CI, merge conflicts with the base branch, and unresolved review comments or "changes requested" reviews. Only comments from people with write access to the repo count; bots and nightshift's own replies are ignored. The code agent fixes the PR in the task's worktree on the same branch. The CI log tail and the comment text go in its prompt as data, not instructions. Then the checks and the review agent run, nightshift pushes to the same branch (never force) and replies on the PR with what changed. Each comment is handled once. After `maxFollowUpRounds` rounds (default 3; `0` turns follow-ups off) the task goes to **Blocked** with the reason. It uses the same jobs, window, pauses and limits as new tasks. It never merges unless you turn on Auto-merge for that app and never marks a draft ready. A merge conflict is resolved by merging the base branch in, never by rebasing.
- **Dashboard:** http://127.0.0.1:4777 has three tabs:
  - **Overview:** delivery stats (PRs per week, success and first-pass rate, cycle time, queue, review wait, blocked), the usage window with a Reset button, outcomes per day, why runs fail, time per step, a per-app table, recent runs and the live log.
  - **Board:** tasks as columns by status, filtered by app, priority or search.
  - **Settings:** agents and jobs, the local model server, apps, scheduling and notifications, saved to `nightshift.config.json` (validated first). Secrets stay in `.env`.
- **Before / after screenshots (opt-in):** when an app sets `screenshots` and the task diff touches `.html` / `.htm` / `.css` / `.scss` / `.sass` / `.less` / `.tsx` / `.jsx` / `.vue` / `.svelte` (or `screenshots.ui` is `true`), nightshift starts `startCommand` on the base commit (in a temporary worktree, after `setupCommand`) and on the task branch, then takes headless Chrome/Chromium/Edge screenshots of each URL at each viewport. Images are added only when the share of differing pixels exceeds `diffThreshold` (default `0.001`); otherwise the PR says `No visible change`. They are stored on an orphan `nightshift-assets` branch in the app's own GitHub repo and linked by commit-pinned `github.com` raw URLs, so the PR diff stays clean and nothing goes to a third-party host. A failure never blocks the PR; the reason is in the run log. `nightshift doctor` shows whether a browser was found. The after server may write build artifacts into the task worktree; keep those paths in the app's `.gitignore` so a later follow-up does not commit them.

  ```json
  "screenshots": { "startCommand": "npm run dev -- --port 4173", "urls": ["http://localhost:4173/", "http://localhost:4173/settings"], "viewports": [{ "width": 1280, "height": 800 }, { "width": 390, "height": 844 }], "diffThreshold": 0.001 }
  ```

  | Field | Default | |
  |---|---|---|
  | `startCommand` | required | Starts the app's dev/preview server in the worktree. Must keep running. |
  | `urls` | required | Absolute http(s) URLs to capture. The first one is polled until it answers. |
  | `viewports` | `[{ "width": 1280, "height": 800 }]` | Viewport sizes (width and height 200–4000). |
  | `diffThreshold` | `0.001` | Share of pixels (0–1) that must differ before the images are added. |
  | `ui` | `false` | Treat every task for this app as a UI change, whatever files it touches. |
  | `startTimeoutSeconds` | `120` | How long to wait for the first URL to answer. |
  | `browserCommand` | auto | Chrome/Chromium/Edge binary. Unset: found automatically. |

## Troubleshooting

Still stuck? Run `nightshift doctor --report` and paste the block into a [Setup stalled issue](https://github.com/rabira-hierpa/nightshift/issues/new?template=setup_stalled.yml). It shows versions and check results only: no .env values, tokens, paths, repo or app names, and nothing is sent anywhere.

| Symptom | Fix |
|---|---|
| Task **Blocked** with a git fetch auth error | `gh auth setup-git`. `doctor` probes the origin. |
| Network timeout during fetch | Temporary errors are retried and the task is requeued to Ready, up to 3 times. |
| `command not found` in a scheduled run | Re-run `nightshift install` from your daily terminal. |
| `doctor` shows an agent as signed out | `claude auth login` / `cursor-agent login` / `codex login`; `status` shows `signed out`. |
| `doctor` warns about missing git `user.name` / `user.email` | `git config --global user.name …` (and `user.email`); nightshift never sets them. |
| `nightshift add` errors on the markdown / github source | Write the task in `tasks.md` or Issues instead. |
| Checks are empty or wrong | Edit `apps[].checks`. |
| Wrong config being used | `NIGHTSHIFT_CONFIG` overrides the location; unset it. |
| Where the logs are | `~/.nightshift/nightshift.log` and the dashboard. |

## Platform support

| OS | Status | |
|---|---|---|
| macOS | **Supported** | Used daily; launchd. |
| Linux | **Beta** | systemd user timer or cron; covered by unit tests and a first-run smoke test in CI (stubbed agents and scheduler, see CONTRIBUTING). |
| Windows | **Beta** | Task Scheduler; covered by unit tests, not tested in CI. |

Windows: beta, not tested in CI.

Reports welcome — open a [GitHub issue](https://github.com/rabira-hierpa/nightshift/issues).

## Use it from your agent (skill)

The `skill/` folder is an agent skill: set nightshift up, queue this conversation as a Ready task, report what happened overnight (PRs ready, blocked tasks), and resume a pause. Every step calls the nightshift CLI.

Build a zip for upload with `npm run skill:zip` → `dist/nightshift-skill.zip`. The archive contains no `.env`, config, state or `node_modules`.

Install it in your agent:

- **Claude Code:** copy or symlink `skill/` to `~/.claude/skills/nightshift/` (or `.claude/skills/nightshift/` in a project), or upload the zip in claude.ai Settings → Capabilities → Skills.
- **Codex:** copy it to `~/.codex/skills/nightshift/`.
- **Cursor:** copy it to `.cursor/skills/nightshift/`, or reference `skill/SKILL.md` from a rule.

## Agents and jobs

nightshift has three jobs: **plan** and **review** (read-only) and **code**. Each job has an order of agents. It goes to the first one that is installed, turned on and not paused:

| Job | Default order |
|---|---|
| plan | Claude Code → Cursor → Codex → local model |
| code | Cursor → Claude Code → Codex → local model |
| review | Claude Code → Cursor → Codex → local model |

So with only Claude Code, Claude does all three. With only a local model, it does all three. With Claude and Cursor, Cursor takes over planning and review when Claude reaches its 5-hour limit, and Claude takes over coding when Cursor is paused. Codex support is **experimental**: it is covered by unit tests but hasn't yet been proven on real overnight runs. Codex runs `codex exec` with `--sandbox read-only` for plan and review and `--sandbox workspace-write` for code, and never with `--dangerously-bypass-approvals-and-sandbox`; its usage limits pause it like Claude's and Cursor's. A task stuck on a limit mid-way goes straight back in line for the next agent. The work done so far (the plan, the code on the branch) is kept.

```sh
nightshift models                                       # who does each job, with which model
nightshift models --list                                # model choices for each agent
nightshift models --plan claude:opus --review claude:sonnet --code cursor:auto
nightshift models --code local:qwen3-coder              # put the local model first for coding
nightshift models --review haiku                        # model for the job's first agent
nightshift models --code cursor:default                 # back to the agent's default model
```

An agent name alone (`--code claude`) moves it to the front for that job. The order and the models are also on the dashboard's Settings tab, along with an On switch per agent. Set `roles` in the config to change the full order. Bigger models use more of your plan per task. nightshift still stops at the limit and never buys credits.

## Local models

Any server with an OpenAI-compatible `/v1/chat/completions` endpoint works. nightshift runs the agent loop itself: the model gets tools to list, read and search files, and when coding, to write and edit files and run commands. All of them are confined to the task's worktree, and `.git` is off limits. The model **must support tool calls**. Good choices: `qwen3-coder`, `qwen2.5-coder`, `gpt-oss`, `devstral`, `llama3.1`+.

**Ollama:**
```sh
ollama pull qwen3-coder
OLLAMA_CONTEXT_LENGTH=32768 ollama serve      # the 4k default is too small for coding
```
**LM Studio:** load a model and start the server (Developer tab). It listens on `http://localhost:1234/v1`.

Then turn it on, in Settings → Local model on the dashboard, or in the config:
```json
"agents": {
  "local": { "enabled": true, "baseUrl": "http://localhost:11434/v1", "model": "qwen3-coder" }
}
```

| Setting | Default | |
|---|---|---|
| `baseUrl` | `http://localhost:11434/v1` | The server's OpenAI-compatible base URL. |
| `model` | the server's first model | Default model. `models.plan/code/review` override it per job. |
| `apiKeyEnv` | none | Name of a variable in `.env` holding a key, for servers that want one. |
| `maxSteps` | `80` | Tool calls per job before giving up. |
| `timeoutMinutes` | `60` | Per job. |
| `allowRemote` | `false` | nightshift refuses servers outside this machine and your private network (LAN, Tailscale) because hosted APIs bill per token. Set to `true` only if you mean it. |

Local models are free to run but slower and less capable than Claude or Cursor. They do well with small, well-specified tasks. A good setup is the local model coding and Claude reviewing, or the local model as the last fallback.

## Commands

| Command | What it does |
|---|---|
| `nightshift run [--dry-run] [--task NS-12]` | One tick. The schedule runs this. `--dry-run` shows what would start; `--task` takes that Ready task first. On the dashboard: **Run now** in the header, **Start now** on a Backlog, Ready or Blocked task. |
| `nightshift sync` | Moves tasks whose PR you merged to Done (each run does this too). |
| `nightshift status` | Window, pauses, board counts, and a three-point overnight summary per app (PRs to review, blocked with reasons, in progress). |
| `nightshift add --title … --app … --priority … --size … --criteria … [--body …] [--backlog]` | Queue a task on the Notion board (Ready unless `--backlog`). |
| `nightshift dashboard [--port] [--host]` | Serves the dashboard. `install` keeps one running. |
| `nightshift models [--plan] [--code] [--review] [--list]` | Shows or sets which agent and model does each job. |
| `nightshift icons [--list] [--force]` | Puts each app's logo on its Notion task pages (also done on every run). |
| `nightshift reset [--no-run]` | Starts a fresh usage window now and kicks off a run. Also on the dashboard. |
| `nightshift resume [claude\|cursor\|codex\|local\|all]` | Clears a pause after you've checked your plan. |
| `nightshift doctor [--live] [--report]` | Checks the setup, including what the scheduled job can see. `--report` prints a redacted block to paste into an issue. |
| `nightshift setup [--source notion\|github\|markdown] [--notion-page <link>]` | Creates the config and .env, and sets up the task source. |
| `nightshift install [--interval] [--port] [--no-dashboard]` | Schedules runs and the dashboard with launchd, systemd/cron or Task Scheduler. |
| `nightshift uninstall` | Removes the schedule. Config, state and worktrees stay. |
| `nightshift --version` | Prints the installed package version (`-v` and `version` work too). |

They work anywhere after `npm install -g @rzcodes/nightshift`. From a source checkout, use `node dist/cli.js <command>`, or run `npm link` once for a global `nightshift`.

## The window and the budget

| Guard | What it does |
|---|---|
| Claude's 5-hour limit | nightshift keeps starting Ready tasks until Claude Code itself reports the 5-hour limit. It then pauses Claude until the reset time Claude gives. Claude's jobs go to the next agent in line; with no other agent, the task goes back to **Ready** by itself after the reset. There's no fixed task count. |
| Headroom (optional) | Set `window.stopAtUtilization` (e.g. `0.8`) to stop starting tasks at that share of Claude's window, so you keep some for yourself. The default `1` uses it all. `window.maxTasksPerWindow` adds an optional task cap. `window.weeklyMaxUtilization` (default `0.8`) stops starting Claude jobs at that share of Claude's weekly limit, and other agents can still take the job. |
| Manual reset | `nightshift reset`, or **Reset window** on the dashboard, starts a fresh window now, clears timed pauses and starts a run. Paywall pauses still need `nightshift resume`. If Claude's limit hasn't really reset, the run just stops at the limit again. |
| Weekly limit hit | The tool is paused until its reset. The task goes back to **Ready** by itself afterwards. |
| Paywall / plan used up | The agent is paused until you run `nightshift resume`. You get a notification and a Notion comment. |
| Local server limits | HTTP 429 pauses the local model until its Retry-After time. 402 (payment) and 401/403 (key refused) pause it until `nightshift resume`. |
| Paid overage detected | Claude Code reports `isUsingOverage`. nightshift kills the run at once. |
| Pay-per-token keys | API-key variables are removed from the agents' environment, and `doctor` fails if Claude is signed in with an API key. |
| Missing program | A `command not found`, `ENOENT`, or a local model server that isn't answering stops the whole run, so one setup problem doesn't fail every task in the window. |

Work done before a pause or failure stays on the task's branch and worktree (`~/.nightshift/worktrees`). On the next run nightshift reuses the saved plan and the code already written, so it doesn't spend usage on them again.

## Install settings

`nightshift install` flags, or environment variables for the install scripts:

| Flag | Variable | Default | |
|---|---|---|---|
| `--interval <s>` | `NIGHTSHIFT_INTERVAL_SECONDS` | `900` | How often the board is checked (cron and Task Scheduler round to minutes). |
| `--port <n>` | `NIGHTSHIFT_DASHBOARD_PORT` | `4777` | Dashboard port. |
| `--no-dashboard` | `NIGHTSHIFT_DASHBOARD=0` | | Skips the always-on dashboard. |
| `--label <l>` | `NIGHTSHIFT_LABEL` | `dev.nightshift.run` | Job name (the dashboard is `<label>.dashboard`). |

The dashboard listens on 127.0.0.1 only. To reach it from another machine, run `nightshift dashboard --host 0.0.0.0` with `NIGHTSHIFT_DASHBOARD_TOKEN` set, and open `http://<host>:4777/?token=<token>`. It refuses to listen beyond localhost without a token. Prefer a private network such as Tailscale over the open internet.

`nightshift uninstall` (or `scripts/uninstall.sh` / `scripts\uninstall.ps1`) removes both jobs. Config, state and worktrees stay.

## Project layout

Feature folders: each feature keeps its command, its logic and its tests together.

```
skill/                   agent skill (SKILL.md): setup, queue, overnight report, resume
templates/               runtime examples: config, env, launchd plists (shipped on npm)
src/
  cli.ts                 entry point: the command list and help
  context.ts             wires config, state and the task source (Notion, GitHub Issues or tasks.md)
  shared/                config, state store, process runner, notifications, command type
  features/
    scheduler/           `run`, `reset` and `resume`, usage-window rules, who does each job
    schedule/            `install`/`uninstall`: launchd, systemd, cron, Task Scheduler
    pipeline/            one task end to end: plan → code → checks → review → PR; prompts
    followup/            after the PR: CI failures, conflicts, review comments → fix, push, reply
    agents/              agent drivers (Claude Code, Cursor CLI, Codex CLI, local OpenAI-compatible
                         agent loop and its tools), detection, limit/paywall detection
    board/               task sources: Notion (`add`), GitHub Issues, tasks.md
    git/                 worktrees, branches, issues, PRs
    screenshots/         before/after capture, PNG diff, assets branch
    status/              `status` and the shared snapshot
    skill/               skill zip packer (`npm run skill:zip`)
    dashboard/           `dashboard`: HTTP server, log stats, the page (overview, board, settings)
    icons/               `icons`: logo detection, Notion page icons
    models/              `models`: agent order and model for each job
    doctor/              `doctor`
    setup/               `setup`, Notion board creation
site/                    the product website (GitHub Pages)
```

## Notes

- Releases are published from GitHub Actions with npm provenance; see [docs/releasing.md](docs/releasing.md).
- The agents run unattended with file and shell access, limited to the task's worktree. Your own checkout is never touched, and nothing is merged automatically unless you turn on Auto-merge for that app.
- Repo git hooks run on push, as they would for you. If one needs a tool the schedule can't find, the task stops with `command not found`. Run `nightshift install` again from your terminal.
- Logs: `~/.nightshift/nightshift.log` (also in the dashboard), plus the scheduler's own output in `~/.nightshift/` (`launchd.*.log`, `systemd.*.log`, `cron.out.log` or `task.out.log`).
- `npm test` runs the unit tests, an end-to-end test with fake `claude`, `cursor-agent` and `gh` binaries against a real git repo, and the local agent loop against a scripted OpenAI-compatible server.
- Platform status for Linux and Windows: see [Platform support](#platform-support).


## License

[MIT](LICENSE)
