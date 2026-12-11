# Clean-machine install check

## Goal

On a machine (or fresh user/HOME and fresh clone path) that has never seen this repo, `npx nightshift setup --source markdown` plus one task in `tasks.md` produces one draft PR. Any config leakage from the dev clone is fixed. Steps and result are recorded here.

## Environment

- OS: macOS (darwin 25.3.0, arm64)
- Node: v22.23.4
- nightshift commit: `cf44297564735f253cb76386f68d78c952190e5b` (working tree includes the NS-49 setup changes)
- Agent used: Cursor coding agent (implementation and unit tests). No live Claude, Cursor, or nightshift agent run was started.

## Steps

Exact commands for a clean HOME and a fresh clone path, avoiding the dev clone's config:

1. In the dev clone: `npm ci && npm run build && npm pack`. This produces `nightshift-0.1.0.tgz`, so the installed-package path (`node_modules` → `~/.nightshift`) is exercised exactly as with npx.
2. `export HOME=$(mktemp -d)` (or a new OS user). Then `gh auth login` and `claude auth login` in that HOME.
3. `git clone https://github.com/<you>/<scratch-repo> $HOME/code/scratch && cd $HOME/code/scratch`. Do not run this inside the nightshift clone, where `./nightshift.config.json` would be picked up.
4. `npx --yes /path/to/nightshift-0.1.0.tgz setup --source markdown`. Expect the config at `$HOME/.nightshift/nightshift.config.json`, apps set to the scratch repo, and `tasks.md` written there.
5. Edit `tasks.md` so one task has `Status: Ready` with a small, concrete acceptance criterion.
6. `npx --yes /path/to/nightshift-0.1.0.tgz doctor`, then `npx --yes /path/to/nightshift-0.1.0.tgz run`.
7. `gh pr list --draft`, and confirm exactly one draft PR.

## Leakage found and fixed

Template placeholder apps caused setup to create `~/code/my-web-app` and `~/code/my-monorepo` with `tasks.md` inside. The github branch labelled the fake repos. The `npm ci` default failed on repos without a lockfile.

Fixes:

- When setup runs and `apps` is still only the example placeholders (`githubRepo` starts with `your-github-user/`), it detects the current clone if that clone has a GitHub `origin`, writes one app for that repo, and uses `setupCommand: "npm ci"` only when `package-lock.json` exists.
- Markdown setup skips an app whose `repoPath` does not exist, and does not create that directory.
- GitHub setup skips apps whose `githubRepo` still starts with `your-github-user/`.

Checked and found clean:

- Config lives in `~/.nightshift` for npm installs (`configDir` uses `homedir()/.nightshift` when the package root is under `node_modules`).
- The nightshift clone root is not used for those installs.
- `stateDir` in the example config is `~/.nightshift`.
- `src` has no hardcoded user paths; home-relative paths use `homedir()` or `~`.

## Result

The live clean-HOME install, `doctor`, agent `run`, and `gh pr list --draft` were not executed in this automated session. This environment was instructed not to run `nightshift`, `claude`, `cursor-agent`, or other agent CLIs, and a draft PR also needs a signed-in `gh` and agent plus a scratch GitHub repo.

Verified here:

- Unit tests cover GitHub remote parsing, template-app detection, replacing apps with the detected repo, and `detectRepoApp` on a temp git repo with a GitHub origin (and `undefined` outside git).
- Source review of config lookup, `stateDir`, and path handling, as listed above.

Pending:

- Steps 2–7 of the clean-HOME check, including producing one draft PR.
- No PR URL is recorded, because no draft PR was produced in this session.
