import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, Config } from "../../shared/config.js";
import type { StateStore } from "../../shared/state.js";
import type { TaskSummary } from "../board/board.js";
import type { TaskSource } from "../board/source.js";
import {
  autoMergeBlocker,
  isPullRequestUrl,
  parsePrInfo,
  planSync,
  syncMergedPullRequests,
  tasksToCheck,
  type PrInfo,
  type PrState,
  type SyncDeps,
} from "./merged.js";

const task = (key: string, status: string, pr?: string): TaskSummary => ({ pageId: `id-${key}`, key, title: key, app: "app", status, pr, createdAt: "", updatedAt: "", url: "" });

describe("merged PRs", () => {
  const tasks = [
    task("NS-1", "In review", "https://github.com/o/r/pull/1"),
    task("NS-2", "Blocked", "https://github.com/o/r/pull/2"),
    task("NS-3", "In review", "https://github.com/o/r/pull/3"),
    task("NS-4", "Done", "https://github.com/o/r/pull/4"),
    task("NS-5", "In review"),
    task("NS-6", "Blocked", "https://github.com/o/r/pull/6"),
    task("NS-7", "Coding", "https://github.com/o/r/pull/7"),
  ];

  it("checks only In review and Blocked tasks that have a GitHub PR", () => {
    expect(tasksToCheck(tasks).map((t) => t.key)).toEqual(["NS-1", "NS-2", "NS-3", "NS-6"]);
    expect(isPullRequestUrl("https://github.com/o/r/issues/1")).toBe(false);
  });

  it("moves merged tasks to Done and blocks review tasks whose PR was closed", () => {
    const states = new Map<string, PrState>([
      ["id-NS-1", "MERGED"],
      ["id-NS-2", "MERGED"],
      ["id-NS-3", "CLOSED"],
      ["id-NS-6", "CLOSED"],
    ]);
    const actions = planSync(tasks, states).map((a) => `${a.task.key}→${a.to}`);
    expect(actions).toEqual(["NS-1→Done", "NS-2→Done", "NS-3→Blocked"]);
  });

  it("leaves open or unreadable PRs alone", () => {
    expect(planSync(tasks, new Map([["id-NS-1", "OPEN"]]))).toEqual([]);
  });
});

describe("autoMergeBlocker", () => {
  const baseApp = { name: "app", autoMerge: true } as AppConfig;
  const baseTask = task("NS-1", "In review", "https://github.com/o/r/pull/1");
  const basePr = (): PrInfo => ({
    state: "OPEN",
    isDraft: false,
    autoMergeEnabled: false,
    reviewDecision: "APPROVED",
    mergeable: "MERGEABLE",
    checks: [{ name: "ci", done: true, ok: true }],
  });

  it("returns undefined when everything passes", () => {
    expect(autoMergeBlocker(baseApp, baseTask, basePr())).toBeUndefined();
  });

  it("returns a reason for each blocking case", () => {
    expect(autoMergeBlocker({ ...baseApp, autoMerge: false }, baseTask, basePr())).toBe("off");
    expect(autoMergeBlocker(undefined, baseTask, basePr())).toBe("off");
    expect(autoMergeBlocker(baseApp, baseTask, { ...basePr(), isDraft: true })).toBe("draft");
    expect(autoMergeBlocker(baseApp, baseTask, { ...basePr(), autoMergeEnabled: true })).toBe("already on");
    expect(autoMergeBlocker(baseApp, task("NS-1", "Blocked", "https://github.com/o/r/pull/1"), basePr())).toBe("Blocked");
    expect(autoMergeBlocker(baseApp, baseTask, { ...basePr(), reviewDecision: "CHANGES_REQUESTED" })).toBe("CHANGES_REQUESTED");
    expect(autoMergeBlocker(baseApp, baseTask, { ...basePr(), reviewDecision: "REVIEW_REQUIRED" })).toBe("REVIEW_REQUIRED");
    expect(autoMergeBlocker(baseApp, baseTask, { ...basePr(), mergeable: "CONFLICTING" })).toBe("CONFLICTING");
    expect(autoMergeBlocker(baseApp, baseTask, { ...basePr(), checks: [{ name: "ci", done: false, ok: false }] })).toBe("checks pending");
    expect(autoMergeBlocker(baseApp, baseTask, { ...basePr(), checks: [{ name: "ci", done: true, ok: false }] })).toBe("checks failing");
  });
});

describe("parsePrInfo", () => {
  it("maps CheckRun and StatusContext and autoMergeRequest", () => {
    const info = parsePrInfo({
      state: "OPEN",
      isDraft: false,
      autoMergeRequest: { enabledAt: "2024-01-01" },
      reviewDecision: "APPROVED",
      mergeable: "MERGEABLE",
      statusCheckRollup: [
        { name: "build", status: "IN_PROGRESS", conclusion: null },
        { context: "lint", state: "SUCCESS" },
      ],
    });
    expect(info).toEqual({
      state: "OPEN",
      isDraft: false,
      autoMergeEnabled: true,
      reviewDecision: "APPROVED",
      mergeable: "MERGEABLE",
      checks: [
        { name: "build", done: false, ok: false },
        { name: "lint", done: true, ok: true },
      ],
    });
  });

  it("returns undefined for garbage", () => {
    expect(parsePrInfo(null)).toBeUndefined();
    expect(parsePrInfo("nope")).toBeUndefined();
    expect(parsePrInfo({ state: "WEIRD" })).toBeUndefined();
  });
});

describe("syncMergedPullRequests", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function setup(opts: {
    tasks: TaskSummary[];
    githubIssue?: string | null;
    prInfos: Record<string, PrInfo | undefined>;
    issueState?: "OPEN" | "CLOSED" | undefined;
    autoMerge?: boolean;
    enableOk?: boolean;
  }) {
    const dir = mkdtempSync(join(tmpdir(), "ns-sync-"));
    dirs.push(dir);
    const listTasks = vi.fn(async () => opts.tasks);
    const update = vi.fn(async () => undefined);
    const appendSection = vi.fn(async () => undefined);
    const getTask = vi.fn(async () => ({
      pageId: opts.tasks[0]!.pageId,
      key: opts.tasks[0]!.key,
      title: opts.tasks[0]!.title,
      app: "app",
      status: opts.tasks[0]!.status,
      pr: opts.tasks[0]!.pr,
      githubIssue: opts.githubIssue === null ? undefined : (opts.githubIssue ?? "https://github.com/o/r/issues/9"),
      createdAt: "",
      updatedAt: "",
      url: "",
      brief: "",
      acceptance: [],
    }));
    const board = { listTasks, update, appendSection, getTask } as unknown as TaskSource;
    const store = { update: (fn: (s: { paused: Record<string, unknown> }) => unknown) => fn({ paused: {} }) } as unknown as StateStore;
    const cfg = {
      stateDir: dir,
      apps: [{ name: "app", autoMerge: opts.autoMerge ?? true, repoPath: "/nonexistent", githubRepo: "o/r", baseBranch: "dev", setupCommand: "", checks: [], createIssues: true, draftPullRequests: true }],
    } as unknown as Config;
    const logs: string[] = [];
    const deps: Partial<SyncDeps> = {
      prInfo: vi.fn(async (url: string) => opts.prInfos[url]),
      enableAutoMerge: vi.fn(async () => ({ ok: opts.enableOk !== false, output: opts.enableOk === false ? "denied" : "" })),
      commentOnPr: vi.fn(async () => undefined),
      issueState: vi.fn(async () => opts.issueState),
      closeIssue: vi.fn(async () => true),
    };
    return { board, store, cfg, deps, logs, log: (m: string) => logs.push(m) };
  }

  it("closes an open linked issue when a PR is merged", async () => {
    const t = task("NS-1", "In review", "https://github.com/o/r/pull/1");
    const { board, store, cfg, deps, log } = setup({
      tasks: [t],
      githubIssue: "https://github.com/o/r/issues/9",
      issueState: "OPEN",
      prInfos: { "https://github.com/o/r/pull/1": { state: "MERGED", isDraft: false, autoMergeEnabled: false, reviewDecision: "", mergeable: "MERGEABLE", checks: [] } },
    });
    const r = await syncMergedPullRequests(cfg, board, store, log, deps);
    expect(deps.closeIssue).toHaveBeenCalledWith("https://github.com/o/r/issues/9", expect.stringContaining("Closed by PR https://github.com/o/r/pull/1"));
    expect(r.issuesClosed).toEqual(["NS-1"]);
    expect(r.done).toEqual(["NS-1"]);
  });

  it("does not close an already-closed issue", async () => {
    const t = task("NS-1", "In review", "https://github.com/o/r/pull/1");
    const { board, store, cfg, deps, log } = setup({
      tasks: [t],
      issueState: "CLOSED",
      prInfos: { "https://github.com/o/r/pull/1": { state: "MERGED", isDraft: false, autoMergeEnabled: false, reviewDecision: "", mergeable: "MERGEABLE", checks: [] } },
    });
    await syncMergedPullRequests(cfg, board, store, log, deps);
    expect(deps.closeIssue).not.toHaveBeenCalled();
  });

  it("does not close when there is no githubIssue", async () => {
    const t = task("NS-1", "In review", "https://github.com/o/r/pull/1");
    const { board, store, cfg, deps, log } = setup({
      tasks: [t],
      githubIssue: null,
      issueState: "OPEN",
      prInfos: { "https://github.com/o/r/pull/1": { state: "MERGED", isDraft: false, autoMergeEnabled: false, reviewDecision: "", mergeable: "MERGEABLE", checks: [] } },
    });
    await syncMergedPullRequests(cfg, board, store, log, deps);
    expect(deps.closeIssue).not.toHaveBeenCalled();
  });

  it("enables auto-merge on an OPEN non-draft passing PR", async () => {
    const t = task("NS-1", "In review", "https://github.com/o/r/pull/1");
    const { board, store, cfg, deps, log } = setup({
      tasks: [t],
      autoMerge: true,
      prInfos: {
        "https://github.com/o/r/pull/1": {
          state: "OPEN",
          isDraft: false,
          autoMergeEnabled: false,
          reviewDecision: "APPROVED",
          mergeable: "MERGEABLE",
          checks: [{ name: "ci", done: true, ok: true }],
        },
      },
    });
    const r = await syncMergedPullRequests(cfg, board, store, log, deps);
    expect(deps.enableAutoMerge).toHaveBeenCalledTimes(1);
    expect(deps.commentOnPr).toHaveBeenCalledTimes(1);
    expect(board.appendSection).toHaveBeenCalledWith("id-NS-1", "Auto-merge", expect.stringContaining("Auto-merge"));
    expect(r.autoMerged).toEqual(["NS-1"]);
  });

  it("does not enable auto-merge on a draft PR", async () => {
    const t = task("NS-1", "In review", "https://github.com/o/r/pull/1");
    const { board, store, cfg, deps, log } = setup({
      tasks: [t],
      autoMerge: true,
      prInfos: {
        "https://github.com/o/r/pull/1": {
          state: "OPEN",
          isDraft: true,
          autoMergeEnabled: false,
          reviewDecision: "APPROVED",
          mergeable: "MERGEABLE",
          checks: [{ name: "ci", done: true, ok: true }],
        },
      },
    });
    await syncMergedPullRequests(cfg, board, store, log, deps);
    expect(deps.enableAutoMerge).not.toHaveBeenCalled();
  });

  it("does not enable auto-merge when the app has autoMerge false", async () => {
    const t = task("NS-1", "In review", "https://github.com/o/r/pull/1");
    const { board, store, cfg, deps, log } = setup({
      tasks: [t],
      autoMerge: false,
      prInfos: {
        "https://github.com/o/r/pull/1": {
          state: "OPEN",
          isDraft: false,
          autoMergeEnabled: false,
          reviewDecision: "APPROVED",
          mergeable: "MERGEABLE",
          checks: [{ name: "ci", done: true, ok: true }],
        },
      },
    });
    await syncMergedPullRequests(cfg, board, store, log, deps);
    expect(deps.enableAutoMerge).not.toHaveBeenCalled();
  });
});
