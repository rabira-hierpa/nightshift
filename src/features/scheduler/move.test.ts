import { describe, expect, it, vi } from "vitest";
import type { TaskSummary } from "../board/board.js";
import type { TaskSource } from "../board/source.js";
import { MOVE_TARGETS, checkMovable, moveTask, parseMoveRequest } from "./move.js";

const t = (key: string, pageId: string, status = "Backlog", extra: Partial<TaskSummary> = {}): TaskSummary =>
  ({ key, pageId, status, title: key, app: "a", url: "", updatedAt: "", ...extra }) as TaskSummary;

describe("parseMoveRequest", () => {
  it('throws "Send { task, status }" for bad bodies', () => {
    for (const body of [null, "x", {}, { task: "", status: "Ready" }, { task: "NS-1" }]) {
      expect(() => parseMoveRequest(body)).toThrow(/Send \{ task, status \}/);
    }
  });

  it("rejects nightshift-owned and unknown statuses", () => {
    for (const status of ["Planning", "Coding", "Verifying", "Nope"]) {
      expect(() => parseMoveRequest({ task: "NS-1", status })).toThrow(/set by nightshift/);
    }
  });

  it("accepts each MOVE_TARGETS status", () => {
    for (const status of MOVE_TARGETS) {
      expect(parseMoveRequest({ task: " NS-1 ", status })).toEqual({ task: "NS-1", status });
    }
  });
});

describe("moveTask", () => {
  it("throws for an unknown task", async () => {
    const board = { listTasks: vi.fn(async () => [t("NS-1", "aaaa")]), update: vi.fn(async () => {}) } as unknown as TaskSource;
    await expect(moveTask(board, { task: "NS-99", status: "Ready" })).rejects.toThrow("No task NS-99 on the board.");
  });

  it("refuses a task nightshift is working on", async () => {
    const board = {
      listTasks: vi.fn(async () => [t("NS-1", "aaaa", "Coding")]),
      update: vi.fn(async () => {}),
    } as unknown as TaskSource;
    await expect(moveTask(board, { task: "NS-1", status: "Ready" })).rejects.toThrow(/nightshift is working on it/);
    expect(board.update).not.toHaveBeenCalled();
  });

  it("moving Blocked to Ready clears blockedReason", async () => {
    const task = t("NS-1", "aaaa", "Blocked", { blockedReason: "waiting on API" });
    const board = { listTasks: vi.fn(async () => [task]), update: vi.fn(async () => {}) } as unknown as TaskSource;
    const out = await moveTask(board, { task: "NS-1", status: "Ready" });
    expect(board.update).toHaveBeenCalledWith("aaaa", { status: "Ready", blockedReason: null });
    expect(out.status).toBe("Ready");
    expect(out.blockedReason).toBeUndefined();
  });

  it("moving to Done keeps blockedReason and does not send it in update", async () => {
    const task = t("NS-1", "aaaa", "Blocked", { blockedReason: "waiting on API" });
    const board = { listTasks: vi.fn(async () => [task]), update: vi.fn(async () => {}) } as unknown as TaskSource;
    const out = await moveTask(board, { task: "NS-1", status: "Done" });
    expect(board.update).toHaveBeenCalledWith("aaaa", { status: "Done" });
    expect(out.status).toBe("Done");
    expect(out.blockedReason).toBe("waiting on API");
  });

  it("skips update when status is unchanged", async () => {
    const board = { listTasks: vi.fn(async () => [t("NS-1", "aaaa", "Ready")]), update: vi.fn(async () => {}) } as unknown as TaskSource;
    const out = await moveTask(board, { task: "NS-1", status: "Ready" });
    expect(board.update).not.toHaveBeenCalled();
    expect(out.status).toBe("Ready");
  });

  it("finds the task by page ID", async () => {
    const board = { listTasks: vi.fn(async () => [t("NS-1", "aaaa-bbbb", "Backlog")]), update: vi.fn(async () => {}) } as unknown as TaskSource;
    const out = await moveTask(board, { task: "aaaabbbb", status: "In review" });
    expect(board.update).toHaveBeenCalledWith("aaaa-bbbb", { status: "In review" });
    expect(out.status).toBe("In review");
  });
});

describe("checkMovable", () => {
  it("throws for Coding", () => {
    expect(() => checkMovable(t("NS-1", "a", "Coding"))).toThrow(/nightshift is working on it/);
  });
});
