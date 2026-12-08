/**
 * Follows the pull requests nightshift opened: when you merge one, its task moves to Done
 * (and its worktree is removed); when you close one unmerged, the task is marked Blocked.
 * On Done, closes the linked GitHub issue (GitHub itself only auto-closes for the default branch).
 * When an app opts into autoMerge, enables GitHub squash auto-merge on ready, passing PRs.
 * Runs at the start of every tick and with `nightshift sync`. Needs only gh and Notion, no agent.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig, Config } from "../../shared/config.js";
import { run, tail } from "../../shared/proc.js";
import type { StateStore } from "../../shared/state.js";
import type { TaskSummary } from "../board/board.js";
import type { TaskSource } from "../board/source.js";
import { branchName, issueNumber } from "../git/git.js";

export type PrState = "OPEN" | "MERGED" | "CLOSED";

/** Statuses whose PR is worth checking: waiting on you, or blocked with a draft PR you may have finished. */
const WATCHED = new Set(["In review", "Blocked"]);

export interface SyncAction {
  task: TaskSummary;
  to: "Done" | "Blocked";
  reason: string;
}

export interface PrInfo {
  state: PrState;
  isDraft: boolean;
  /** GitHub auto-merge is already enabled on the PR. */
  autoMergeEnabled: boolean;
  reviewDecision: string; // "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | ""
  mergeable: string; // "MERGEABLE" | "CONFLICTING" | "UNKNOWN"
  /** One entry per check/status: done is false while it is queued or running. */
  checks: { name: string; done: boolean; ok: boolean }[];
}

export interface SyncDeps {
  prInfo(url: string): Promise<PrInfo | undefined>;
  enableAutoMerge(url: string): Promise<{ ok: boolean; output: string }>;
  commentOnPr(url: string, body: string): Promise<void>;
  issueState(url: string): Promise<"OPEN" | "CLOSED" | undefined>;
  closeIssue(url: string, comment: string): Promise<boolean>;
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

/** Maps `gh pr view --json …` output into PrInfo, or undefined when the payload is unusable. */
export function parsePrInfo(json: unknown): PrInfo | undefined {
  if (!json || typeof json !== "object") return undefined;
  const o = json as Record<string, unknown>;
  const state = o.state;
  if (state !== "OPEN" && state !== "MERGED" && state !== "CLOSED") return undefined;
  const checks: PrInfo["checks"] = [];
  const rollup = o.statusCheckRollup;
  if (Array.isArray(rollup)) {
    for (const entry of rollup) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      const name = (typeof e.name === "string" ? e.name : undefined) ?? (typeof e.context === "string" ? e.context : undefined) ?? "check";
      if (typeof e.status === "string" || "conclusion" in e) {
        // CheckRun
        const status = typeof e.status === "string" ? e.status : "";
        const conclusion = typeof e.conclusion === "string" ? e.conclusion : "";
        checks.push({
          name,
          done: status === "COMPLETED",
          ok: ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(conclusion),
        });
      } else if (typeof e.state === "string") {
        // StatusContext
        const st = e.state;
        checks.push({
          name,
          done: st !== "PENDING" && st !== "EXPECTED",
          ok: st === "SUCCESS",
        });
      }
    }
  }
  return {
    state,
    isDraft: o.isDraft === true,
    autoMergeEnabled: o.autoMergeRequest != null,
    reviewDecision: typeof o.reviewDecision === "string" ? o.reviewDecision : "",
    mergeable: typeof o.mergeable === "string" ? o.mergeable : "UNKNOWN",
    checks,
  };
}

export async function pullRequestInfo(url: string): Promise<PrInfo | undefined> {
  const r = await run(
    "gh",
    ["pr", "view", url, "--json", "state,isDraft,autoMergeRequest,reviewDecision,mergeable,statusCheckRollup"],
    { cwd: process.cwd(), timeoutMs: 30_000 },
  );
  if (r.code !== 0) return undefined;
  try {
    return parsePrInfo(JSON.parse(r.stdout));
  } catch {
    return undefined;
  }
}

const ghDeps: SyncDeps = {
  prInfo: pullRequestInfo,
  async enableAutoMerge(url) {
    const r = await run("gh", ["pr", "merge", url, "--auto", "--squash"], { cwd: process.cwd(), timeoutMs: 60_000 });
    return { ok: r.code === 0, output: `${r.stdout}${r.stderr}`.trim() };
  },
  async commentOnPr(url, body) {
    await run("gh", ["pr", "comment", url, "--body", body], { cwd: process.cwd(), timeoutMs: 60_000 });
  },
  async issueState(url) {
    const r = await run("gh", ["issue", "view", url, "--json", "state", "--jq", ".state"], { cwd: process.cwd(), timeoutMs: 60_000 });
    const s = r.stdout.trim();
    return r.code === 0 && (s === "OPEN" || s === "CLOSED") ? s : undefined;
  },
  async closeIssue(url, comment) {
    const r = await run("gh", ["issue", "close", url, "--comment", comment], { cwd: process.cwd(), timeoutMs: 60_000 });
    return r.code === 0;
  },
};

/** Why auto-merge must not be enabled yet, or undefined when it may be. */
export function autoMergeBlocker(app: AppConfig | undefined, task: TaskSummary, pr: PrInfo): string | undefined {
  if (!app?.autoMerge) return "off";
  if (task.status !== "In review") return task.status;
  if (pr.state !== "OPEN") return pr.state;
  if (pr.isDraft) return "draft";
  if (pr.autoMergeEnabled) return "already on";
  if (pr.mergeable === "CONFLICTING") return "CONFLICTING";
  if (pr.reviewDecision === "CHANGES_REQUESTED" || pr.reviewDecision === "REVIEW_REQUIRED") return pr.reviewDecision;
  if (pr.checks.some((c) => !c.done)) return "checks pending";
  if (pr.checks.some((c) => !c.ok)) return "checks failing";
  return undefined;
}

export function closeIssueComment(prUrl: string): string {
  return `Closed by PR ${prUrl} (merged by you; nightshift closes the issue because the PR targets a non-default branch).`;
}

/** Removes the task's worktree if one is left (Blocked tasks keep theirs). Best effort. */
async function removeWorktree(cfg: Config, app: AppConfig | undefined, task: TaskSummary): Promise<boolean> {
  if (!app) return false;
  const dir = join(cfg.stateDir, "worktrees", app.name, branchName(task).replace(/\//g, "__"));
  if (!existsSync(dir)) return false;
  const r = await run("git", ["worktree", "remove", "--force", dir], { cwd: app.repoPath, timeoutMs: 60_000 });
  return r.code === 0;
}

async function closeLinkedIssue(
  board: TaskSource,
  task: TaskSummary,
  d: SyncDeps,
  log: (m: string) => void,
): Promise<boolean> {
  try {
    const full = await board.getTask(task.pageId);
    const url = full.githubIssue;
    if (!url || !issueNumber(url)) return false;
    if ((await d.issueState(url)) !== "OPEN") return false;
    const ok = await d.closeIssue(url, closeIssueComment(task.pr!));
    if (ok) log(`${task.key}: closed ${url}`);
    else log(`${task.key}: couldn't close ${url}`);
    return ok;
  } catch {
    return false;
  }
}

export interface SyncResult {
  checked: number;
  done: string[];
  blocked: string[];
  /** PRs gh couldn't read (not signed in, no access, offline). */
  unknown: string[];
  /** Tasks whose linked GitHub issue was closed after merge. */
  issuesClosed: string[];
  /** Tasks where GitHub auto-merge was enabled this pass. */
  autoMerged: string[];
}

export async function syncMergedPullRequests(
  cfg: Config,
  board: TaskSource,
  store: StateStore,
  log: (m: string) => void,
  deps: Partial<SyncDeps> = {},
): Promise<SyncResult> {
  const d = { ...ghDeps, ...deps };
  const candidates = tasksToCheck(await board.listTasks());
  const infos = new Map<string, PrInfo>();
  const states = new Map<string, PrState>();
  const unknown: string[] = [];
  // A few at a time: one gh call per PR.
  for (let i = 0; i < candidates.length; i += 4) {
    await Promise.all(
      candidates.slice(i, i + 4).map(async (t) => {
        const info = await d.prInfo(t.pr!);
        if (info) {
          infos.set(t.pageId, info);
          states.set(t.pageId, info.state);
        } else unknown.push(t.key);
      }),
    );
  }

  const result: SyncResult = { checked: candidates.length, done: [], blocked: [], unknown, issuesClosed: [], autoMerged: [] };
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
      if (await closeLinkedIssue(board, task, d, log)) result.issuesClosed.push(task.key);
      const removed = await removeWorktree(cfg, cfg.apps.find((a) => a.name === task.app), task);
      log(`${task.key}: ${reason}; moved to Done${removed ? ", worktree removed" : ""}`);
    } else {
      result.blocked.push(task.key);
      log(`${task.key}: ${reason}`);
    }
  }

  for (const t of candidates) {
    const info = infos.get(t.pageId);
    if (!info) continue;
    const app = cfg.apps.find((a) => a.name === t.app);
    if (autoMergeBlocker(app, t, info)) continue;
    const { ok, output } = await d.enableAutoMerge(t.pr!);
    if (ok) {
      await board
        .appendSection(
          t.pageId,
          "Auto-merge",
          `Auto-merge (squash) enabled on ${t.pr}. GitHub merges it once required checks and reviews pass.`,
        )
        .catch(() => undefined);
      await d
        .commentOnPr(
          t.pr!,
          "nightshift · Auto-merge (squash) enabled for this app. GitHub will merge this PR once required checks and reviews pass; branch protection still applies.",
        )
        .catch(() => undefined);
      log(`${t.key}: auto-merge enabled on ${t.pr}`);
      result.autoMerged.push(t.key);
    } else {
      log(`${t.key}: couldn't enable auto-merge: ${tail(output, 300)}`);
    }
  }

  return result;
}
