import { describe, expect, it } from "vitest";
import type { TaskSummary } from "../board/board.js";
import { FOLLOW_UP_MARKER } from "../pipeline/prompts.js";
import {
  actionableComments,
  decideFollowUp,
  feedbackSection,
  followUpCandidates,
  isFailing,
  type PrSnapshot,
} from "./followup.js";

const task = (key: string, status: string, pr?: string): TaskSummary => ({
  pageId: `id-${key}`,
  key,
  title: key,
  app: "app",
  status,
  pr,
  createdAt: "",
  updatedAt: "",
  url: "",
});

const pr = (overrides: Partial<PrSnapshot> = {}): PrSnapshot => ({
  url: "https://github.com/o/r/pull/1",
  number: 1,
  state: "OPEN",
  isDraft: true,
  headRefName: "nightshift/ns-1-x",
  headSha: "abc",
  baseRefName: "main",
  mergeable: "MERGEABLE",
  checks: [{ name: "ci", conclusion: "SUCCESS" }],
  comments: [],
  reviews: [],
  authorIsBot: {},
  ...overrides,
});

describe("followUpCandidates", () => {
  it("keeps only In review tasks with a GitHub PR URL", () => {
    const tasks = [
      task("NS-1", "In review", "https://github.com/o/r/pull/1"),
      task("NS-2", "Blocked", "https://github.com/o/r/pull/2"),
      task("NS-3", "Done", "https://github.com/o/r/pull/3"),
      task("NS-4", "Coding", "https://github.com/o/r/pull/4"),
      task("NS-5", "In review"),
      task("NS-6", "In review", "https://github.com/o/r/issues/6"),
      task("NS-7", "In review", "https://github.com/o/r/pull/7"),
    ];
    expect(followUpCandidates(tasks).map((t) => t.key)).toEqual(["NS-1", "NS-7"]);
  });
});

describe("isFailing", () => {
  it("treats FAILURE, TIMED_OUT, CANCELLED and ERROR as failing", () => {
    expect(isFailing({ name: "a", conclusion: "FAILURE" })).toBe(true);
    expect(isFailing({ name: "a", conclusion: "TIMED_OUT" })).toBe(true);
    expect(isFailing({ name: "a", conclusion: "CANCELLED" })).toBe(true);
    expect(isFailing({ name: "a", conclusion: "ERROR" })).toBe(true);
  });

  it("ignores SUCCESS, NEUTRAL, SKIPPED, PENDING and empty", () => {
    expect(isFailing({ name: "a", conclusion: "SUCCESS" })).toBe(false);
    expect(isFailing({ name: "a", conclusion: "NEUTRAL" })).toBe(false);
    expect(isFailing({ name: "a", conclusion: "SKIPPED" })).toBe(false);
    expect(isFailing({ name: "a", conclusion: "PENDING" })).toBe(false);
    expect(isFailing({ name: "a", conclusion: "" })).toBe(false);
  });
});

describe("decideFollowUp", () => {
  const t = task("NS-1", "In review", "https://github.com/o/r/pull/1");
  const writers = new Set(["alice"]);

  it("returns undefined for a clean open PR", () => {
    expect(decideFollowUp(t, pr(), writers, undefined, 3)).toBeUndefined();
  });

  it("returns undefined for MERGED or CLOSED even when checks fail", () => {
    const failing = pr({ state: "MERGED", checks: [{ name: "ci", conclusion: "FAILURE" }] });
    expect(decideFollowUp(t, failing, writers, undefined, 3)).toBeUndefined();
    expect(decideFollowUp(t, { ...failing, state: "CLOSED" }, writers, undefined, 3)).toBeUndefined();
  });

  it("gives work for a failing check once per headSha", () => {
    const snap = pr({ checks: [{ name: "lint", conclusion: "FAILURE", url: "https://example/run/1" }] });
    const d = decideFollowUp(t, snap, writers, undefined, 3);
    expect(d).toMatchObject({ action: "work", ciSha: "abc", branch: "nightshift/ns-1-x" });
    if (d?.action === "work") {
      expect(d.work.failingChecks).toEqual([{ name: "lint", url: "https://example/run/1" }]);
    }
    expect(decideFollowUp(t, snap, writers, { rounds: 1, handled: [], ciSha: "abc" }, 3)).toBeUndefined();
    const again = decideFollowUp(t, { ...snap, headSha: "def" }, writers, { rounds: 1, handled: [], ciSha: "abc" }, 3);
    expect(again).toMatchObject({ action: "work", ciSha: "def" });
  });

  it("counts CONFLICTING once per headSha", () => {
    const snap = pr({ mergeable: "CONFLICTING" });
    const d = decideFollowUp(t, snap, writers, undefined, 3);
    expect(d).toMatchObject({ action: "work", conflictSha: "abc" });
    if (d?.action === "work") expect(d.work.conflict).toBe(true);
    expect(decideFollowUp(t, snap, writers, { rounds: 1, handled: [], conflictSha: "abc" }, 3)).toBeUndefined();
  });

  it("filters comments by writer, bot, marker, handled and empty body", () => {
    const snap = pr({
      comments: [
        { id: "1", author: "alice", body: "please fix", url: "u1", kind: "thread" },
        { id: "2", author: "bob", body: "from a reader", url: "u2", kind: "comment" },
        { id: "3", author: "dependabot[bot]", body: "bump", url: "u3", kind: "comment" },
        { id: "4", author: "alice", body: `${FOLLOW_UP_MARKER}\nnightshift reply`, url: "u4", kind: "comment" },
        { id: "5", author: "alice", body: "already done", url: "u5", kind: "thread" },
        { id: "6", author: "alice", body: "   ", url: "u6", kind: "comment" },
      ],
      authorIsBot: { "other-bot": true },
    });
    const d = decideFollowUp(t, snap, writers, { rounds: 0, handled: ["5"] }, 3);
    expect(d?.action).toBe("work");
    if (d?.action === "work") {
      expect(d.work.comments.map((c) => c.id)).toEqual(["1"]);
    }
  });

  it("includes CHANGES_REQUESTED reviews and excludes APPROVED", () => {
    const snap = pr({
      reviews: [
        { id: "r1", author: "alice", state: "CHANGES_REQUESTED", body: "", url: "ur1" },
        { id: "r2", author: "alice", state: "APPROVED", body: "lgtm", url: "ur2" },
      ],
    });
    const d = decideFollowUp(t, snap, writers, undefined, 3);
    expect(d?.action).toBe("work");
    if (d?.action === "work") {
      expect(d.work.comments).toEqual([
        {
          id: "r1",
          author: "alice",
          body: "(changes requested, no summary; see the review's inline comments)",
          url: "ur1",
          kind: "review",
        },
      ]);
    }
  });

  it("includes COMMENTED reviews with a body and excludes empty ones", () => {
    const snap = pr({
      reviews: [
        { id: "r1", author: "alice", state: "COMMENTED", body: "please rename this", url: "ur1" },
        { id: "r2", author: "alice", state: "COMMENTED", body: "  ", url: "ur2" },
      ],
    });
    const d = decideFollowUp(t, snap, writers, undefined, 3);
    expect(d?.action).toBe("work");
    if (d?.action === "work") {
      expect(d.work.comments).toEqual([
        { id: "r1", author: "alice", body: "please rename this", url: "ur1", kind: "review" },
      ]);
    }
  });

  it("blocks when rounds are exhausted with pending work", () => {
    const snap = pr({ checks: [{ name: "ci", conclusion: "FAILURE" }] });
    const d = decideFollowUp(t, snap, writers, { rounds: 3, handled: [] }, 3);
    expect(d).toMatchObject({ action: "block" });
    if (d?.action === "block") {
      expect(d.reason).toContain("https://github.com/o/r/pull/1");
      expect(d.reason).toContain("3 follow-up round");
    }
  });

  it("returns undefined when rounds are exhausted but nothing is pending", () => {
    expect(decideFollowUp(t, pr(), writers, { rounds: 3, handled: [] }, 3)).toBeUndefined();
  });
});

describe("actionableComments", () => {
  it("skips authors marked as bots via authorIsBot", () => {
    const snap = pr({
      comments: [{ id: "1", author: "renovate", body: "bump", url: "u", kind: "comment" }],
      authorIsBot: { renovate: true },
    });
    expect(actionableComments(snap, new Set(["renovate"]), new Set())).toEqual([]);
  });
});

describe("feedbackSection", () => {
  it("lists comments with file and line, failing checks and conflicts", () => {
    const text = feedbackSection({
      prUrl: "https://github.com/o/r/pull/3",
      conflict: true,
      failingChecks: [{ name: "build", url: "https://ci/1" }],
      comments: [
        { id: "a", author: "rz", body: "Add a\nsummary", url: "https://c/a", path: "src/x.ts", line: 4, kind: "thread" },
        { id: "b", author: "rz", body: "x".repeat(400), url: "https://c/b", kind: "review" },
      ],
    });
    expect(text).toContain("From https://github.com/o/r/pull/3:");
    expect(text).toContain("- rz on src/x.ts:4: Add a summary (https://c/a)");
    expect(text).toContain(`- rz: ${"x".repeat(297)}... (https://c/b)`);
    expect(text).toContain("- Failing check: build (https://ci/1)");
    expect(text).toContain("- Merge conflict with the base branch");
  });
});
