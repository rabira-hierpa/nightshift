import { describe, expect, it, vi } from "vitest";
import { boardResponse, readBoard, type BoardCache } from "./server.js";
import type { TaskSummary } from "../board/board.js";

const task = (key: string): TaskSummary => ({
  pageId: key,
  key,
  title: key,
  app: "App",
  status: "Ready",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  url: "https://example.com/" + key,
});

describe("readBoard / boardResponse", () => {
  it("first call with prev undefined fetches; okAt equals now; no error; fetchedAt is ISO of now", async () => {
    const now = 1_700_000_000_000;
    const list = vi.fn(async () => [task("NS-1")]);
    const c = await readBoard(undefined, list, { now: () => now });
    expect(list).toHaveBeenCalledOnce();
    expect(c.tasks).toEqual([task("NS-1")]);
    expect(c.okAt).toBe(now);
    expect(c.at).toBe(now);
    expect(c.error).toBeUndefined();
    expect(boardResponse(c)).toEqual({
      tasks: [task("NS-1")],
      error: undefined,
      fetchedAt: new Date(now).toISOString(),
    });
  });

  it("second call within TTL returns the same object and does not call list again", async () => {
    const now = 1_700_000_000_000;
    const list = vi.fn(async () => [task("NS-1")]);
    const first = await readBoard(undefined, list, { now: () => now });
    list.mockClear();
    const second = await readBoard(first, list, { now: () => now + 30_000, ttlMs: 60_000 });
    expect(list).not.toHaveBeenCalled();
    expect(second).toBe(first);
  });

  it("force: true inside the TTL calls list again", async () => {
    const now = 1_700_000_000_000;
    const list = vi.fn(async () => [task("NS-1")]);
    const first = await readBoard(undefined, list, { now: () => now });
    list.mockImplementation(async () => [task("NS-2")]);
    const forced = await readBoard(first, list, { force: true, now: () => now + 1_000, ttlMs: 60_000 });
    expect(list).toHaveBeenCalledTimes(2);
    expect(forced.tasks).toEqual([task("NS-2")]);
    expect(forced.okAt).toBe(now + 1_000);
  });

  it("failure after success keeps tasks and okAt and sets error; fetchedAt stays the old okAt", async () => {
    const t0 = 1_700_000_000_000;
    const t1 = t0 + 120_000;
    const list = vi.fn(async () => [task("NS-1")]);
    const ok = await readBoard(undefined, list, { now: () => t0 });
    list.mockRejectedValue(new Error("notion down"));
    const failed = await readBoard(ok, list, { force: true, now: () => t1 });
    expect(failed.tasks).toEqual([task("NS-1")]);
    expect(failed.okAt).toBe(t0);
    expect(failed.error).toBe("notion down");
    expect(failed.at).toBe(t1);
    expect(boardResponse(failed).fetchedAt).toBe(new Date(t0).toISOString());
  });

  it("failure with no prev gives tasks and fetchedAt undefined and error set", async () => {
    const now = 1_700_000_000_000;
    const list = vi.fn(async () => {
      throw new Error("no board");
    });
    const c = await readBoard(undefined, list, { now: () => now });
    expect(c.tasks).toBeUndefined();
    expect(c.okAt).toBeUndefined();
    expect(c.error).toBe("no board");
    expect(boardResponse(c)).toEqual({ tasks: undefined, error: "no board", fetchedAt: undefined });
  });

  it("success after a failure clears error", async () => {
    const t0 = 1_700_000_000_000;
    const bad: BoardCache = { at: t0, error: "old", tasks: [task("NS-1")], okAt: t0 };
    const list = vi.fn(async () => [task("NS-9")]);
    const c = await readBoard(bad, list, { force: true, now: () => t0 + 1 });
    expect(c.error).toBeUndefined();
    expect(c.tasks).toEqual([task("NS-9")]);
    expect(c.okAt).toBe(t0 + 1);
  });
});
