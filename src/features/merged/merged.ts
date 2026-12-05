/**
 * Follows the pull requests nightshift opened: when you merge one, its task moves to Done
 * (and its worktree is removed); when you close one unmerged, the task is marked Blocked.
 * Runs at the start of every tick and with `nightshift sync`. Needs only gh and Notion, no agent.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig, Config } from "../../shared/config.js";
import { run } from "../../shared/proc.js";
import type { StateStore } from "../../shared/state.js";
import type { TaskSummary } from "../board/board.js";
import type { TaskSource } from "../board/source.js";
import { branchName } from "../git/git.js";

export type PrState = "OPEN" | "MERGED" | "CLOSED";

/** Statuses whose PR is worth checking: waiting on you, or blocked with a draft PR you may have finished. */
const WATCHED = new Set(["In review", "Blocked"]);

export interface SyncAction {
  task: TaskSummary;
  to: "Done" | "Blocked";
  reason: string;
}

/** GitHub pull request URLs only. */
export function isPullRequestUrl(url: string | undefined): url is string {
  return !!url && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/.test(url);
}

export function tasksToCheck(tasks: TaskSummary[]): TaskSummary[] {
  return tasks.filter((t) => WATCHED.has(t.status) && isPullRequestUrl(t.pr));
}

/** What to do with each task, given its PR's state. Pure, so it is unit-tested. */
export function planSync(tasks: TaskSummary[], states: Map<string, PrState>): SyncAction[] {
  const actions: SyncAction[] = [];
  for (const task of tasksToCheck(tasks)) {
    const state = states.get(task.pageId);
    if (state === "MERGED") actions.push({ task, to: "Done", reason: `PR merged: ${task.pr}` });
    // Only once: a Blocked task with a closed PR stays as it is.
    else if (state === "CLOSED" && task.status === "In review") actions.push({ task, to: "Blocked", reason: `The PR was closed without merging: ${task.pr}. Set the task to Ready to try again.` });
  }
  return actions;
}

export async function pullRequestState(url: string): Promise<PrState | undefined> {
  const r = await run("gh", ["pr", "view", url, "--json", "state", "--jq", ".state"], { cwd: process.cwd(), timeoutMs: 30_000 });
  const s = r.stdout.trim();
  return r.code === 0 && (s === "OPEN" || s === "MERGED" || s === "CLOSED") ? s : undefined;
}

/** Removes the task's worktree if one is left (Blocked tasks keep theirs). Best effort. */
async function removeWorktree(cfg: Config, app: AppConfig | undefined, task: TaskSummary): Promise<boolean> {
  if (!app) return false;
  const dir = join(cfg.stateDir, "worktrees", app.name, branchName(task).replace(/\//g, "__"));
  if (!existsSync(dir)) return false;
  const r = await run("git", ["worktree", "remove", "--force", dir], { cwd: app.repoPath, timeoutMs: 60_000 });
  return r.code === 0;
}

export interface SyncResult {
  checked: number;
  done: string[];
  blocked: string[];
  /** PRs gh couldn't read (not signed in, no access, offline). */
  unknown: string[];
}

export async function syncMergedPullRequests(cfg: Config, board: TaskSource, store: StateStore, log: (m: string) => void, getState = pullRequestState): Promise<SyncResult> {
  const candidates = tasksToCheck(await board.listTasks());
  const states = new Map<string, PrState>();
  const unknown: string[] = [];
  // A few at a time: one gh call per PR.
  for (let i = 0; i < candidates.length; i += 4) {
    await Promise.all(
      candidates.slice(i, i + 4).map(async (t) => {
        const s = await getState(t.pr!);
        if (s) states.set(t.pageId, s);
        else unknown.push(t.key);
      }),
    );
  }

  const result: SyncResult = { checked: candidates.length, done: [], blocked: [], unknown };
  for (const { task, to, reason } of planSync(candidates, states)) {
    await board.update(task.pageId, { status: to, blockedReason: to === "Done" ? null : reason });
    await board.appendSection(task.pageId, to === "Done" ? "Merged" : "PR closed", `${reason}${to === "Done" ? "\n\nMoved to Done." : ""}`).catch(() => undefined);
    if (to === "Done") {
      result.done.push(task.key);
      // A pause that parked this task must not put it back in Ready when it ends.
      store.update((s) => {
        const followUps = s.followUps ? { ...s.followUps } : undefined;
        if (followUps) delete followUps[task.pageId];
        return {
          ...s,
          paused: Object.fromEntries(Object.entries(s.paused).map(([k, p]) => [k, p?.taskId === task.pageId ? { ...p, taskId: undefined } : p])),
          followUps,
        };
      });
      const removed = await removeWorktree(cfg, cfg.apps.find((a) => a.name === task.app), task);
      log(`${task.key}: ${reason}; moved to Done${removed ? ", worktree removed" : ""}`);
    } else {
      result.blocked.push(task.key);
      log(`${task.key}: ${reason}`);
    }
  }
  return result;
}
