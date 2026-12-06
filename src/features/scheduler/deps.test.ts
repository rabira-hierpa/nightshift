import { describe, expect, it } from "vitest";
import type { TaskSummary } from "../board/board.js";
import { dependencyStates, pickNextReady, unmetDependencies } from "./deps.js";

const t = (key: string, status: string, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  pageId: `id-${key}`,
  key,
  title: key,
  app: "a",
  status,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "",
  url: "",
  ...extra,
});

describe("dependencyStates", () => {
  it("returns keys with done true/false in relation order", () => {
    const all = [t("NS-1", "Done"), t("NS-2", "Ready"), t("NS-3", "Ready", { dependsOn: ["id-NS-1", "id-NS-2"] })];
    expect(dependencyStates(all[2], all)).toEqual([
      { key: "NS-1", done: true },
      { key: "NS-2", done: false },
    ]);
  });
  it("skips ids that aren't on the board", () => {
    const all = [t("NS-1", "Done"), t("NS-3", "Ready", { dependsOn: ["id-NS-1", "gone"] })];
    expect(dependencyStates(all[1], all)).toEqual([{ key: "NS-1", done: true }]);
  });
  it("matches dashed and undashed page ids", () => {
    const all = [t("NS-1", "Done", { pageId: "aaaa-bbbb" }), t("NS-3", "Ready", { dependsOn: ["aaaabbbb"] })];
    expect(dependencyStates(all[1], all)).toEqual([{ key: "NS-1", done: true }]);
  });
});

describe("unmetDependencies", () => {
  it("lists dependencies that aren't Done", () => {
    const all = [t("NS-1", "In review"), t("NS-2", "Done"), t("NS-3", "Ready", { dependsOn: ["id-NS-1", "id-NS-2"] })];
    expect(unmetDependencies(all[2], all)).toEqual(["NS-1"]);
  });
  it("matches page IDs with or without dashes, and ignores dependencies no longer on the board", () => {
    const all = [t("NS-1", "Done", { pageId: "aaaa-bbbb" }), t("NS-3", "Ready", { dependsOn: ["aaaabbbb", "gone"] })];
    expect(unmetDependencies(all[1], all)).toEqual([]);
  });
});

describe("pickNextReady", () => {
  it("takes priority, then age, and skips tasks waiting on unmerged work", () => {
    const all = [
      t("NS-1", "In review"),
      t("NS-2", "Ready", { priority: "P1", dependsOn: ["id-NS-1"] }),
      t("NS-3", "Ready", { priority: "P2", createdAt: "2026-12-02T00:00:00Z" }),
      t("NS-4", "Ready", { priority: "P2" }),
      t("NS-5", "Ready", { priority: "P1", app: "other" }),
    ];
    const next = pickNextReady(all, ["a"]);
    expect(next.task?.key).toBe("NS-4");
    expect(next.waiting).toEqual([{ key: "NS-2", on: ["NS-1"] }]);
  });
  it("starts a dependent task once what it waits on is Done", () => {
    const all = [t("NS-1", "Done"), t("NS-2", "Ready", { dependsOn: ["id-NS-1"] })];
    expect(pickNextReady(all, ["a"]).task?.key).toBe("NS-2");
  });
  it("returns no task when everything Ready is waiting", () => {
    const all = [t("NS-1", "Coding"), t("NS-2", "Ready", { dependsOn: ["id-NS-1"] })];
    expect(pickNextReady(all, ["a"])).toEqual({ waiting: [{ key: "NS-2", on: ["NS-1"] }] });
  });
});
