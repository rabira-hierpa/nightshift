import { describe, expect, it } from "vitest";
import type { TaskSummary } from "../board/board.js";
import { findTask, STARTABLE } from "./ondemand.js";

const t = (key: string, pageId: string, status = "Backlog"): TaskSummary => ({ key, pageId, status, title: key, app: "a", url: "", updatedAt: "" }) as TaskSummary;
const tasks = [t("NS-1", "aaaa-bbbb"), t("NS-12", "cccc-dddd", "Ready")];

describe("findTask", () => {
  it("finds by key, case-insensitively", () => expect(findTask(tasks, "ns-12")?.pageId).toBe("cccc-dddd"));
  it("finds by page ID with or without dashes", () => {
    expect(findTask(tasks, "aaaabbbb")?.key).toBe("NS-1");
    expect(findTask(tasks, "aaaa-bbbb")?.key).toBe("NS-1");
  });
  it("returns undefined for an unknown task", () => expect(findTask(tasks, "NS-99")).toBeUndefined());
});

describe("STARTABLE", () => {
  it("allows Backlog, Ready and Blocked only", () => {
    for (const s of ["Backlog", "Ready", "Blocked"]) expect(STARTABLE.has(s)).toBe(true);
    for (const s of ["Planning", "Coding", "Verifying", "In review", "Done"]) expect(STARTABLE.has(s)).toBe(false);
  });
});
