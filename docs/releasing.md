# Releasing nightshift

Owner steps only. Do not run these from an agent PR.

## 1. Before the first release

1. The package is `@rzcodes/nightshift`: npm refuses the unscoped `nightshift` as too similar to `night-shift`. The command it installs is still `nightshift`. It has nothing to do with the `night-shift` or `nightshift-cli` packages. `npm view @rzcodes/nightshift` should return a 404 before the first publish.
2. Sign in with `npm login` and enable 2FA on the npm account.

## 2. First publish (one time, by hand)

An npm trusted publisher can only be linked to a package that already exists, so 0.2.0 is published from your machine (without provenance).

1. `git checkout main && git pull`
2. `npm ci && npm run typecheck && npm test && npm run build`
3. `npm pack --dry-run` — confirm it lists only `dist/`, `templates/`, `package.json`, `README.md` and `LICENSE`
4. `npm publish --access public` (no `--provenance`; provenance needs CI)
5. `git tag v0.2.0 && git push origin v0.2.0`

Pushing that tag starts the Release workflow. Its publish step fails because 0.2.0 already exists — expect that. Cancel or ignore that run, then create the GitHub release by hand:

```bash
gh release create v0.2.0 --generate-notes
```

Alternatively, create the GitHub release first and push the tag after linking the trusted publisher. Prefer `gh release create` and ignoring/cancelling that first workflow run.

## 3. Link the trusted publisher

1. On npmjs.com → package **@rzcodes/nightshift** → **Settings** → **Trusted Publisher** → **GitHub Actions**:
   - Organization or user: `rabira-hierpa`
   - Repository: `nightshift`
   - Workflow filename: `release.yml`
   - Environment: `npm`
2. In the GitHub repo: **Settings** → **Environments** → create an environment named `npm` (optional required reviewers).
3. Under npm **Publishing access**, choose **Require two-factor authentication and disallow tokens**.

No npm token is ever stored in the repo or in GitHub secrets. Trusted publishing uses OIDC.

## 4. Every later release

On a branch:

1. `npm version <x.y.z> --no-git-tag-version`
2. Open a PR and merge it to `main`
3. `git checkout main && git pull && git tag v<x.y.z> && git push origin v<x.y.z>`

Or run the **Release** workflow with **Run workflow** on `main`, which tags `v<version>` itself.

The workflow checks that the tag matches `package.json`, runs `npm ci`, typecheck, test and build, publishes with provenance, and creates the GitHub release.

## 5. Verify

- `npm view @rzcodes/nightshift version`
- Provenance badge on npmjs.com
- `npx @rzcodes/nightshift@latest --version`

## 6. If something fails

- A failed publish can be re-run from the Actions tab.
- Versions cannot be republished — bump the patch number.
- Prefer `npm deprecate` over unpublish.
