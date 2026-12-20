import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, tail } from "../../shared/proc.js";

export const ASSETS_BRANCH = "nightshift-assets";

export function rawUrl(githubRepo: string, sha: string, path: string): string {
  return `https://github.com/${githubRepo}/raw/${sha}/${path}`;
}

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const res = await run("git", args, { cwd, env });
  return { code: res.code, stdout: res.stdout, stderr: res.stderr };
}

async function gitOk(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const res = await git(cwd, args, env);
  if (res.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${tail(res.stderr || res.stdout, 800)}`);
  return res.stdout.trim();
}

export async function publishAssets(repoPath: string, files: { path: string; file: string }[], message: string): Promise<string> {
  const tmp = mkdtempSync(join(tmpdir(), "nightshift-assets-"));
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: join(tmp, "index") };

  const attempt = async (): Promise<string> => {
    await git(repoPath, ["fetch", "origin", `+refs/heads/${ASSETS_BRANCH}:refs/remotes/origin/${ASSETS_BRANCH}`]);

    const parentRes = await git(repoPath, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${ASSETS_BRANCH}`]);
    const parent = parentRes.code === 0 ? parentRes.stdout.trim() : "";

    if (parent) await gitOk(repoPath, ["read-tree", parent], env);
    else await gitOk(repoPath, ["read-tree", "--empty"], env);

    for (const f of files) {
      const blob = await gitOk(repoPath, ["hash-object", "-w", f.file]);
      await gitOk(repoPath, ["update-index", "--add", "--cacheinfo", `100644,${blob},${f.path}`], env);
    }

    const tree = await gitOk(repoPath, ["write-tree"], env);
    const commitArgs = parent ? ["commit-tree", tree, "-p", parent, "-m", message] : ["commit-tree", tree, "-m", message];
    const commit = await gitOk(repoPath, commitArgs);

    const push = await git(repoPath, ["push", "origin", `${commit}:refs/heads/${ASSETS_BRANCH}`]);
    if (push.code !== 0) {
      const err = new Error(`git push origin ${ASSETS_BRANCH} failed: ${tail(push.stderr || push.stdout, 800)}`);
      (err as Error & { pushFailed?: boolean }).pushFailed = true;
      throw err;
    }
    return commit;
  };

  try {
    try {
      return await attempt();
    } catch (e) {
      if (e && typeof e === "object" && "pushFailed" in e) return await attempt();
      throw e;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
