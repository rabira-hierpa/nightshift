import { describe, expect, it } from "vitest";
import type { TaskSummary } from "../board/board.js";
import { isPullRequestUrl, planSync, tasksToCheck, type PrState } from "./merged.js";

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
