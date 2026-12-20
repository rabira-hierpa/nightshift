# Clean-machine install check

## Goal

On a machine (or fresh user/HOME and fresh clone path) that has never seen this repo, `npx @rzcodes/nightshift setup --source markdown` plus one task in `tasks.md` produces one draft PR. Any config leakage from the dev clone is fixed. Steps and result are recorded here.

## Environment

- OS: macOS (darwin 25.3.0, arm64)
- Node: v22.23.4
- nightshift commit: `3af0cfdb4bcc65fcc5317e12b58f48fe2f9e878c` plus the follow-up fixes in this working tree
- Implementation and unit tests: Cursor coding agent, without a live run.
- Live run: 2026-12-16 at commit `5854ff5`, with Claude Code and `gh` signed in and Cursor deliberately left signed out.

## Steps

Exact commands for a clean HOME and a fresh clone path, avoiding the dev clone's config:

1. In the dev clone: `npm ci && npm run build && npm pack`. This produces `nightshift-0.1.0.tgz`, so the installed-package path (`node_modules` → `~/.nightshift`) is exercised exactly as with npx.
2. `export HOME=$(mktemp -d)` (or a new OS user). Then `unset NIGHTSHIFT_CONFIG` so an inherited value from a development install cannot point setup, doctor, or run at that other config. Then `gh auth login`, `gh auth setup-git` and `claude auth login` in that HOME.
3. `git clone https://github.com/<you>/<scratch-repo> $HOME/code/scratch && cd $HOME/code/scratch`. Do not run this inside the nightshift clone, where `./nightshift.config.json` would be picked up.
4. `npx --yes --package /path/to/nightshift-0.1.0.tgz nightshift setup --source markdown`. Expect the config at `$HOME/.nightshift/nightshift.config.json`, apps set to the scratch repo, and `tasks.md` written there.
5. Edit `tasks.md` so one task has `Status: Ready` with a small, concrete acceptance criterion.
6. `npx --yes --package /path/to/nightshift-0.1.0.tgz nightshift doctor`, then `npx --yes --package /path/to/nightshift-0.1.0.tgz nightshift run`.
7. `gh pr list --draft`, and confirm exactly one draft PR.

## Leakage found and fixed

Template placeholder apps caused setup to create `~/code/my-web-app` and `~/code/my-monorepo` with `tasks.md` inside. The github branch labelled the fake repos. The `npm ci` default failed on repos without a lockfile.

An inherited `NIGHTSHIFT_CONFIG` pointing at an existing development config would make a fresh HOME read and write that other install's file. A clean HOME check unsets `NIGHTSHIFT_CONFIG` so setup, doctor, and run use `$HOME/.nightshift/nightshift.config.json`. An explicit `NIGHTSHIFT_CONFIG` is always honored, including a scheduled job whose config lives outside HOME and the working directory.

Setup and check commands run through `runShell`. On macOS, bash reads `~/.bashrc` when stdin is still an open socket, and Node's pipes are sockets. That rewrote PATH (the macOS CI failure in `keeps the caller's PATH`). bash is now started with `--noprofile --norc`, and zsh with `-f`, so setup and checks keep the caller's PATH.

Fixes:

- When setup runs and `apps` is still only the example placeholders (`githubRepo` starts with `your-github-user/`), it detects the current clone if that clone has a GitHub `origin`, writes one app for that repo, and uses `setupCommand: "npm ci"` only when `package-lock.json` exists.
- Markdown setup skips an app whose `repoPath` does not exist, and does not create that directory.
- GitHub setup skips apps whose `githubRepo` still starts with `your-github-user/`. Apps with no `githubRepo` are left alone instead of throwing.
- `runShell` keeps the caller's PATH when bash or zsh would otherwise read startup files.

Checked and found clean:

- Config lives in `~/.nightshift` for npm installs (`configDir` uses `homedir()/.nightshift` when the package root is under `node_modules`).
- The nightshift clone root is not used for those installs.
- `stateDir` in the example config is `~/.nightshift`.
- `src` has no hardcoded user paths; home-relative paths use `homedir()` or `~`.

## Result

**Passed on the third run, 2026-12-16.** A fresh HOME, the packed tarball and one Ready task in `tasks.md` produced exactly one draft PR in a private scratch repo. The successful run took 39 seconds.

This was a fresh HOME on a development Mac, not a separate machine: Node, git, `gh`, `claude` and `cursor-agent` were already installed. `npx @rzcodes/nightshift` from the npm registry is still untested because the package is not published. `nightshift install` (the schedule) was skipped, because its launchd job would have replaced the live one.

What happened:

1. `setup --source markdown` detected the repo and wrote the config, `.env` and `tasks.md`. `checks` was set to `["npm test"]` by hand, because setup left it empty.
2. `doctor` flagged the missing Claude, Cursor and `gh` sign-ins.
3. Run 1 was Blocked: `git fetch` had no GitHub credentials, although `gh` was signed in and doctor passed. Fixed with `gh auth setup-git`.
4. Run 2 was Blocked by a network timeout during `git fetch`.
5. Run 3: Claude planned, Cursor was paused as signed out, Claude took over the code, `npm test` passed, Claude reviewed, and the draft PR was opened.

## First-run fixes (MVP 2b)

The live run found these problems. They are fixed and covered by unit tests; the clean-HOME run has not been repeated since.

- `doctor` probes each app's origin with no prompt (`GIT_TERMINAL_PROMPT=0`); auth failures hint `gh auth setup-git`, network failures get a different message.
- Temporary git/gh network errors retry with short backoff, then requeue the task to Ready (up to 3 times) before Blocked; the log says why.
- `setup` fills empty `checks` from `package.json` scripts (typecheck, lint, test), skipping npm's default test placeholder; existing checks are never overwritten.
- `doctor` warns when `git` has no `user.name` / `user.email` and shows the config commands; nightshift never sets them.
- `status` shows an installed but signed-out agent as `signed out` (same sign-in check as doctor), not ready.

## Still to fix

- `.env` is created with mode 0644. It can hold a Notion token and should be 0600 (covered by MVP 7).
