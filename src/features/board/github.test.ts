import { describe, expect, it } from "vitest";
import {
  GitHubTaskSource,
  blockedFromComments,
  prFromComments,
  priorityFromLabels,
  sizeFromLabels,
  splitAcceptance,
  statusFromLabels,
  statusLabel,
  type GhRunner,
} from "./github.js";
import { TASK_STATUSES } from "./source.js";

const app = { name: "Acme", repoPath: "/tmp/app", githubRepo: "acme/app", baseBranch: "main", setupCommand: "", checks: [], createIssues: true, draftPullRequests: true, autoMerge: false };

function fakeGh(handlers: (args: string[]) => string | undefined): { gh: GhRunner; calls: string[][] } {
  const calls: string[][] = [];
  const gh: GhRunner = async (args) => {
    calls.push(args);
    const out = handlers(args);
    if (out === undefined) throw new Error(`unexpected gh ${args.join(" ")}`);
    return out;
  };
  return { gh, calls };
}

describe("GitHub label helpers", () => {
  it("round-trips every TASK_STATUS through statusLabel / statusFromLabels", () => {
    for (const s of TASK_STATUSES) {
      expect(statusFromLabels([statusLabel(s)])).toBe(s);
    }
    expect(statusLabel("In review")).toBe("nightshift:in-review");
    expect(statusFromLabels(["nightshift:in-review"])).toBe("In review");
  });

  it("reads priority and size labels", () => {
    expect(priorityFromLabels(["bug", "P2"])).toBe("P2");
    expect(priorityFromLabels(["priority:P1"])).toBe("P1");
    expect(priorityFromLabels(["other"])).toBeUndefined();
    expect(sizeFromLabels(["size:M"])).toBe("M");
    expect(sizeFromLabels(["size:x"])).toBeUndefined();
  });

  it("picks the last PR comment and blocked reason", () => {
    expect(
      prFromComments([
        { body: "nightshift · PR: https://github.com/acme/app/pull/1" },
        { body: "noise" },
        { body: "nightshift · PR: https://github.com/acme/app/pull/9" },
      ]),
    ).toBe("https://github.com/acme/app/pull/9");
    expect(blockedFromComments([{ body: "nightshift · Blocked: first" }, { body: "nightshift · Blocked: second" }])).toBe("second");
  });

  it("extracts an Acceptance criteria section", () => {
    const { acceptanceCriteria, body } = splitAcceptance("# Title\n\nIntro\n\n## Acceptance criteria\n- a\n- b\n\n## Other\nmore");
    expect(acceptanceCriteria).toBe("- a\n- b");
    expect(body).toContain("Intro");
    expect(body).toContain("## Other");
    expect(body).not.toContain("Acceptance criteria");
  });
});

describe("GitHubTaskSource", () => {
  it("nextReady sorts P1 before unprioritised and older first", async () => {
    const issues = [
      {
        number: 11,
        title: "later P1",
        body: "",
        labels: [{ name: "nightshift:ready" }, { name: "P1" }],
        url: "https://github.com/acme/app/issues/11",
        createdAt: "2026-01-02T00:00:00Z",
        updatedAt: "2026-01-02T00:00:00Z",
        comments: [],
      },
      {
        number: 12,
        title: "older P1",
        body: "## Acceptance criteria\n- done",
        labels: [{ name: "nightshift:ready" }, { name: "P1" }],
        url: "https://github.com/acme/app/issues/12",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        comments: [],
      },
      {
        number: 13,
        title: "no priority",
        body: "",
        labels: [{ name: "nightshift:ready" }],
        url: "https://github.com/acme/app/issues/13",
        createdAt: "2025-01-01T00:00:00Z",
        updatedAt: "2025-01-01T00:00:00Z",
        comments: [],
      },
    ];
    const { gh } = fakeGh((args) => {
      if (args[0] === "issue" && args[1] === "list") return JSON.stringify(issues);
      return undefined;
    });
    const src = new GitHubTaskSource([app], gh);
    const task = await src.nextReady(["Acme"]);
    expect(task?.pageId).toBe("acme/app#12");
    expect(task?.key).toBe("app-12");
    expect(task?.githubIssue).toBe("https://github.com/acme/app/issues/12");
    expect(task?.acceptanceCriteria).toBe("- done");
  });

  it("listTasks skips unlabelled issues and fills pr from comments", async () => {
    const issues = [
      {
        number: 1,
        title: "ready",
        body: "",
        labels: [{ name: "nightshift:ready" }],
        url: "https://github.com/acme/app/issues/1",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        comments: [{ body: "nightshift · PR: https://github.com/acme/app/pull/3" }],
      },
      {
        number: 2,
        title: "plain",
        body: "",
        labels: [{ name: "bug" }],
        url: "https://github.com/acme/app/issues/2",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
        comments: [],
      },
    ];
    const { gh } = fakeGh((args) => {
      if (args[0] === "issue" && args[1] === "list") return JSON.stringify(issues);
      return undefined;
    });
    const list = await new GitHubTaskSource([app], gh).listTasks();
    expect(list).toHaveLength(1);
    expect(list[0]!.pr).toBe("https://github.com/acme/app/pull/3");
  });

  it("update({status}) creates labels once then edits add/remove", async () => {
    const { gh, calls } = fakeGh((args) => {
      if (args[0] === "label" && args[1] === "create") return "";
      if (args[0] === "issue" && args[1] === "view") return JSON.stringify({ labels: [{ name: "nightshift:ready" }, { name: "bug" }] });
      if (args[0] === "issue" && args[1] === "edit") return "";
      return undefined;
    });
    const src = new GitHubTaskSource([app], gh);
    await src.update("acme/app#12", { status: "Coding" });
    await src.update("acme/app#12", { status: "Verifying" });
    const creates = calls.filter((a) => a[0] === "label" && a[1] === "create");
    expect(creates).toHaveLength(TASK_STATUSES.length);
    const edits = calls.filter((a) => a[0] === "issue" && a[1] === "edit");
    expect(edits[0]).toEqual(expect.arrayContaining(["--add-label", "nightshift:coding", "--remove-label", "nightshift:ready"]));
  });

  it("update({pr}) and appendSection post comments", async () => {
    const { gh, calls } = fakeGh((args) => {
      if (args[0] === "issue" && args[1] === "comment") return "";
      return undefined;
    });
    const src = new GitHubTaskSource([app], gh);
    await src.update("acme/app#12", { pr: "https://github.com/acme/app/pull/4" });
    await src.appendSection("acme/app#12", "Plan", "do the thing");
    expect(calls[0]).toEqual(["issue", "comment", "12", "--repo", "acme/app", "--body", "nightshift · PR: https://github.com/acme/app/pull/4"]);
    expect(calls[1]).toEqual(["issue", "comment", "12", "--repo", "acme/app", "--body", "### nightshift · Plan\n\ndo the thing"]);
  });
});
