import { describe, expect, it } from "vitest";
import type { TaskSummary } from "../board/board.js";
import { overnightReport } from "./report.js";

function task(partial: Partial<TaskSummary> & Pick<TaskSummary, "key" | "title" | "status" | "updatedAt">): TaskSummary {
  return {
    pageId: partial.pageId ?? "p",
    app: partial.app ?? "Nota",
    createdAt: partial.createdAt ?? "2024-01-01T00:00:00.000Z",
    url: partial.url ?? "https://notion.so/x",
    ...partial,
  };
}

describe("overnightReport", () => {
  it("prints a three-point summary per app, newest first within each point, skips Done/Ready/Backlog", () => {
    const tasks = [
      task({ key: "NS-1", title: "Old review", status: "In review", updatedAt: "2024-01-01T10:00:00.000Z", pr: "https://gh/1", app: "A" }),
      task({ key: "NS-2", title: "New review", status: "In review", updatedAt: "2024-01-02T10:00:00.000Z", url: "https://notion.so/2", app: "B" }),
      task({ key: "NS-3", title: "Old block", status: "Blocked", updatedAt: "2024-01-01T12:00:00.000Z", blockedReason: "checks failed", app: "A" }),
      task({ key: "NS-4", title: "New block", status: "Blocked", updatedAt: "2024-01-03T12:00:00.000Z", pr: "https://gh/4", app: "B" }),
      task({ key: "NS-5", title: "Coding now", status: "Coding", updatedAt: "2024-01-04T12:00:00.000Z", app: "A" }),
      task({ key: "NS-6", title: "Ready", status: "Ready", updatedAt: "2024-01-05T12:00:00.000Z", app: "A" }),
      task({ key: "NS-7", title: "Planning", status: "Planning", updatedAt: "2024-01-06T12:00:00.000Z", app: "B" }),
    ];

    expect(overnightReport(tasks)).toEqual([
      "A:",
      "  Ready for review: NS-1 Old review → https://gh/1",
      "  Blocked: NS-3 Old block: checks failed",
      "  In progress: NS-5 Coding now (Coding)",
      "B:",
      "  Ready for review: NS-2 New review → https://notion.so/2",
      "  Blocked: NS-4 New block: no reason given → https://gh/4",
      "  In progress: NS-7 Planning (Planning)",
    ]);
  });

  it("prints none when nothing overnight-relevant, skips Ready/Done/Backlog-only apps", () => {
    expect(overnightReport([])).toEqual(["Ready for review: none", "Blocked: none", "In progress: none"]);
    expect(
      overnightReport([task({ key: "NS-1", title: "Only ready", status: "Ready", updatedAt: "2024-01-01T00:00:00.000Z", app: "Solo" })]),
    ).toEqual(["Ready for review: none", "Blocked: none", "In progress: none"]);
    expect(
      overnightReport([
        task({ key: "NS-2", title: "Blocked only", status: "Blocked", updatedAt: "2024-01-02T00:00:00.000Z", blockedReason: "paywall", app: "Solo" }),
      ]),
    ).toEqual(["Solo:", "  Ready for review: none", "  Blocked: NS-2 Blocked only: paywall", "  In progress: none"]);
  });
});
