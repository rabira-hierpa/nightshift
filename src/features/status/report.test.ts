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
  it("lists In review with PR links, Blocked with reasons, skips others, none for empty, newest first", () => {
    const tasks = [
      task({ key: "NS-1", title: "Old review", status: "In review", updatedAt: "2024-01-01T10:00:00.000Z", pr: "https://gh/1", app: "A" }),
      task({ key: "NS-2", title: "New review", status: "In review", updatedAt: "2024-01-02T10:00:00.000Z", url: "https://notion.so/2", app: "B" }),
      task({ key: "NS-3", title: "Old block", status: "Blocked", updatedAt: "2024-01-01T12:00:00.000Z", blockedReason: "checks failed", app: "A" }),
      task({ key: "NS-4", title: "New block", status: "Blocked", updatedAt: "2024-01-03T12:00:00.000Z", pr: "https://gh/4", app: "B" }),
      task({ key: "NS-5", title: "Coding", status: "Coding", updatedAt: "2024-01-04T12:00:00.000Z" }),
      task({ key: "NS-6", title: "Ready", status: "Ready", updatedAt: "2024-01-05T12:00:00.000Z" }),
    ];

    const lines = overnightReport(tasks);
    expect(lines[0]).toBe("Ready for review:");
    expect(lines[1]).toBe("  NS-2 New review (B) → https://notion.so/2");
    expect(lines[2]).toBe("  NS-1 Old review (A) → https://gh/1");
    expect(lines[3]).toBe("Blocked:");
    expect(lines[4]).toBe("  NS-4 New block (B): no reason given → https://gh/4");
    expect(lines[5]).toBe("  NS-3 Old block (A): checks failed");
    expect(lines.join("\n")).not.toMatch(/NS-5|NS-6/);
  });

  it("prints none under empty sections", () => {
    expect(overnightReport([])).toEqual(["Ready for review:", "  none", "Blocked:", "  none"]);
  });
});
