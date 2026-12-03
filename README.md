# nightshift 🌙

Automated coding for Rabira's apps. You write tasks in Notion. Claude Code plans and reviews them. Cursor writes the code. You merge the pull request.

nightshift runs on your Mac, inside your usage windows, and never past your plans: when a tool hits a limit or a paywall, nightshift stops, marks the task **Blocked** with the reason, and notifies you.

```
Notion "Ready" ─▶ GitHub issue ─▶ worktree + branch ─▶ Claude Code: plan (read-only)
      ▲                                                     │
      │                                    Cursor: write code ◀─┐
      │                                                     │    │ fix rounds
      │                               checks (typecheck/lint/test) │
      │                                  Claude Code: review ──────┘
      └──── "In review" + PR link ◀── push + PR (you merge)
```

## Setup (once)

1. **Turn off paid overflow on both plans.** This is what makes "never buy credits" a hard guarantee, not a hope:
   - Claude: claude.ai → Settings → Usage → **Usage credits: off**.
   - Cursor: dashboard → Spending → **on-demand usage: off**. On The X Subscription: grok.com/dashboard/billing → *Monthly additional usage limit* → 0.
2. **Install the CLIs** and sign in with your subscriptions (not API keys):
   - `claude` (Claude Code) → `claude auth login`
   - Cursor CLI → `curl https://cursor.com/install -fsS | bash`, then `cursor-agent login`
   - `gh auth login`
3. **Notion integration:** create an internal integration at notion.so/profile/integrations with *Read content, Update content, Insert content, Read comments, Insert comments*. Share the **nightshift** page with it (••• → Connections), then put the secret in `.env` as `NOTION_TOKEN=…`.
4. **Install and schedule:**
   ```sh
   ./scripts/install.sh        # npm ci, build, launchd every 15 min + at login
   node dist/cli.js doctor     # every line should be ✔
   node dist/cli.js doctor --live   # also sends one tiny prompt to each tool
   ```

## Daily use

- Write a task in the Notion **Tasks** board: title, App, Priority, Size, and **Acceptance criteria** (the definition of done). Set Status to **Ready**.
- That's it. Within 15 minutes nightshift picks up the highest-priority Ready task. The plan, the review and the result get added to the task page, and the PR link goes in **PR**.
- `node dist/cli.js status` shows the window, any pauses, and the board counts.
- `node dist/cli.js run --dry-run` shows what would start now, without starting it.

## The window and the budget

| Guard | What it does |
|---|---|
| 5-hour window | At most `maxTasksPerWindow` tasks per window. The window lines up with Claude's real one, using the reset time Claude reports. |
| Headroom | Stops starting new tasks once Claude reports `stopAtUtilization` (default 80%) of the window used, so you keep some for yourself. |
| Window/weekly limit hit | The tool is paused until its reset. The task goes back to **Ready** by itself afterwards. |
| Paywall / plan used up | The tool is paused until you run `nightshift resume`. You get a notification and a Notion comment. |
| Paid overage detected | Claude Code reports `isUsingOverage`. nightshift kills the run at once. |
| Pay-per-token keys | API-key variables are removed from the agents' environment, and `doctor` fails if Claude is signed in with an API key. |

Work done before a pause stays on the task's branch and worktree (`~/.nightshift/worktrees`). On resume, nightshift reuses the saved plan, so it doesn't spend usage planning again.

## Adding an app

Add an entry to `apps` in `nightshift.config.json` (name, repoPath, githubRepo, baseBranch, setupCommand, checks). Then add the same name as an option of the **App** property in Notion.

## Notes

- The agents run unattended with file and shell access, limited to the task's worktree. Your own checkout is never touched, and nothing is merged automatically.
- Cursor's CLI docs currently redirect to Grok Build's docs. The Cursor flags in `cursor.args` come from Cursor's CLI as of 2026; `doctor` checks them against `cursor-agent --help` on your Mac.
- Logs: `~/.nightshift/nightshift.log` and `~/.nightshift/launchd.*.log`.
- `npm test` runs the unit tests plus an end-to-end test that uses fake `claude`, `cursor-agent` and `gh` binaries against a real git repo.
