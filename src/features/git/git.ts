import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "../../shared/config.js";
import type { Task } from "../board/board.js";
import { TransientNetworkError, runWithNetworkRetry } from "../../shared/network.js";
import { run, tail } from "../../shared/proc.js";

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await runWithNetworkRetry("git", args, { cwd });
  if (res.code !== 0) {
    const msg = `git ${args.join(" ")} failed: ${tail(res.stderr || res.stdout, 800)}`;
    throw res.transient ? new TransientNetworkError(msg) : new Error(msg);
  }
  return res.stdout.trim();
}

async function gh(cwd: string, args: string[]): Promise<string> {
  const res = await runWithNetworkRetry("gh", args, { cwd });
  if (res.code !== 0) {
    const msg = `gh ${args.slice(0, 2).join(" ")} failed: ${tail(res.stderr || res.stdout, 800)}`;
    throw res.transient ? new TransientNetworkError(msg) : new Error(msg);
  }
  return res.stdout.trim();
}

export function slugify(text: string, max = 40): string {
  const slug = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_-]+/g, "-")
    .slice(0, max)
    .replace(/-+$/g, "");
  return slug || "task";
}

export function branchName(task: Pick<Task, "key" | "title">): string {
  return `nightshift/${task.key.toLowerCase()}-${slugify(task.title)}`;
}

export interface Workspace {
  dir: string;
  branch: string;
  base: string;
  /** True when this run picked up an earlier run's worktree. */
  resumed: boolean;
}

/**
 * Each task gets its own git worktree under the state folder, so your own checkout
 * (and whatever you have uncommitted there) is never touched.
 */
export async function prepareWorkspace(app: AppConfig, task: Task, stateDir: string, branchOverride?: string): Promise<Workspace> {
  const branch = branchOverride ?? branchName(task);
  const dir = join(stateDir, "worktrees", app.name, branch.replace(/\//g, "__"));
  const base = `origin/${app.baseBranch}`;
  await git(app.repoPath, ["fetch", "origin", app.baseBranch]);
  if (existsSync(join(dir, ".git"))) return { dir, branch, base, resumed: true };
  mkdirSync(join(stateDir, "worktrees", app.name), { recursive: true });
  const localBranch = await run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: app.repoPath });
  if (localBranch.code === 0) await git(app.repoPath, ["worktree", "add", dir, branch]);
  else await git(app.repoPath, ["worktree", "add", "-b", branch, dir, base]);
  return { dir, branch, base, resumed: false };
}

/** Reuses (or recreates) the task worktree on an existing PR branch and fast-forwards remote commits. */
export async function prepareFollowUpWorkspace(app: AppConfig, task: Task, stateDir: string, branch: string): Promise<Workspace> {
  await git(app.repoPath, ["fetch", "origin", branch]);
  const localBranch = await run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: app.repoPath });
  if (localBranch.code !== 0) await git(app.repoPath, ["branch", branch, `origin/${branch}`]);
  const ws = await prepareWorkspace(app, task, stateDir, branch);
  if (await hasUncommitted(ws.dir)) await commitAll(ws.dir, `${task.key}: work left from an earlier run`);
  try {
    await git(ws.dir, ["merge", "--ff-only", `origin/${branch}`]);
  } catch {
    throw new Error(`The local branch ${branch} has diverged from the PR branch; resolve it by hand.`);
  }
  return ws;
}

/**
 * Merges the base branch into the worktree (never rebases). Returns true when clean
 * (merge commit or already up to date); false when conflicts are left for the coder.
 */
export async function mergeBaseBranch(ws: Workspace): Promise<boolean> {
  const r = await run("git", ["merge", "--no-edit", ws.base], { cwd: ws.dir });
  return r.code === 0;
}

/** Paths that still contain conflict markers. Exit code 1 from git grep means none. */
export async function conflictMarkers(dir: string): Promise<string[]> {
  const r = await run("git", ["grep", "-l", "-E", "^(<<<<<<<|>>>>>>>) "], { cwd: dir });
  if (r.code !== 0) return [];
  return r.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export async function commentOnPullRequest(app: AppConfig, prUrl: string, body: string): Promise<void> {
  await gh(app.repoPath, ["pr", "comment", prUrl, "--body", body]);
}

export async function removeWorkspace(app: AppConfig, ws: Workspace): Promise<void> {
  await git(app.repoPath, ["worktree", "remove", "--force", ws.dir]);
}

export async function hasUncommitted(dir: string): Promise<boolean> {
  return (await git(dir, ["status", "--porcelain"])).length > 0;
}

export async function commitAll(dir: string, message: string): Promise<boolean> {
  if (!(await hasUncommitted(dir))) return false;
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "-m", message]);
  return true;
}

export async function diffStat(ws: Workspace): Promise<string> {
  return git(ws.dir, ["diff", "--stat", `${ws.base}...HEAD`]);
}

export async function diffAgainstBase(ws: Workspace, maxChars = 120_000): Promise<string> {
  return tail(await git(ws.dir, ["diff", `${ws.base}...HEAD`]), maxChars);
}

export async function commitsAhead(ws: Workspace): Promise<number> {
  return Number(await git(ws.dir, ["rev-list", "--count", `${ws.base}..HEAD`]));
}

export async function push(ws: Workspace): Promise<void> {
  await git(ws.dir, ["push", "-u", "origin", ws.branch]);
}

export async function createIssue(app: AppConfig, title: string, body: string): Promise<string> {
  return (await gh(app.repoPath, ["issue", "create", "--repo", app.githubRepo, "--title", title, "--body", body])).split("\n").pop()!.trim();
}

/** Opens the PR, or returns the existing one for this branch. */
export async function openPullRequest(app: AppConfig, ws: Workspace, title: string, body: string, draft: boolean): Promise<string> {
  const existing = await run("gh", ["pr", "view", ws.branch, "--repo", app.githubRepo, "--json", "url", "--jq", ".url"], { cwd: ws.dir });
  if (existing.code === 0 && existing.stdout.trim()) return existing.stdout.trim();
  const args = ["pr", "create", "--repo", app.githubRepo, "--base", app.baseBranch, "--head", ws.branch, "--title", title, "--body", body];
  if (draft) args.push("--draft");
  return (await gh(ws.dir, args)).split("\n").pop()!.trim();
}

export function issueNumber(url: string | undefined): string | undefined {
  return url ? /\/issues\/(\d+)/.exec(url)?.[1] : undefined;
}

export async function changedFiles(ws: Workspace): Promise<string[]> {
  const out = await git(ws.dir, ["diff", "--name-only", `${ws.base}...HEAD`]);
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export async function addDetachedWorktree(repoPath: string, dir: string, ref: string): Promise<void> {
  if (existsSync(dir)) {
    try {
      await git(repoPath, ["worktree", "remove", "--force", dir]);
    } catch {
      // ignore: leftover dir may not be a registered worktree
    }
  }
  await git(repoPath, ["worktree", "add", "--detach", dir, ref]);
}

export async function removeWorktreeDir(repoPath: string, dir: string): Promise<void> {
  await git(repoPath, ["worktree", "remove", "--force", dir]);
}

export async function headSha(dir: string): Promise<string> {
  return git(dir, ["rev-parse", "HEAD"]);
}
