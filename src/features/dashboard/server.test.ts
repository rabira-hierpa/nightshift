import { appendFileSync, mkdtempSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { parseConfig, type Config } from "../../shared/config.js";
import { StateStore } from "../../shared/state.js";
import type { TaskSource } from "../board/source.js";
import type { TaskSummary } from "../board/board.js";
import { boardResponse, readBoard, startDashboard, withDependencies, type BoardCache } from "./server.js";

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

  it("withDependencies maps Depends on to keys with done flags", () => {
    const done = { ...task("NS-1"), pageId: "page-1", status: "Done" };
    const ready = { ...task("NS-2"), pageId: "page-2", status: "Ready" };
    const waiting = { ...task("NS-3"), pageId: "page-3", dependsOn: ["page-1", "page-2"] };
    const plain = task("NS-4");
    const out = withDependencies([done, ready, waiting, plain]);
    expect(out[2]).toMatchObject({
      key: "NS-3",
      deps: [
        { key: "NS-1", done: true },
        { key: "NS-2", done: false },
      ],
    });
    expect(out[3]).not.toHaveProperty("deps");
  });
});

describe("POST /api/task/status", () => {
  const tmp = mkdtempSync(join(tmpdir(), "ns-"));
  const tasks: TaskSummary[] = [
    {
      pageId: "page-1",
      key: "NS-1",
      title: "One",
      app: "App",
      status: "Backlog",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      url: "https://example.com/1",
    },
    {
      pageId: "page-2",
      key: "NS-2",
      title: "Two",
      app: "App",
      status: "Ready",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      url: "https://example.com/2",
      dependsOn: ["page-1"],
    },
  ];
  const fakeBoard = {
    listTasks: vi.fn(async () => tasks.map((t) => ({ ...t }))),
    update: vi.fn(async () => {}),
    statusOptions: vi.fn(async () => ["Done", "Backlog", "Ready", "Blocked", "In review"]),
    boardUrl: vi.fn(async () => "https://www.notion.so/abc"),
  } as unknown as TaskSource;
  let server: Awaited<ReturnType<typeof startDashboard>>;
  let base: string;

  const post = (body: unknown, headers: Record<string, string> = { "x-nightshift": "1" }) =>
    fetch(`${base}/api/task/status`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  beforeAll(async () => {
    server = await startDashboard(
      {
        configPath: join(tmp, "c.json"),
        cfg: { apps: [], roles: {} } as unknown as Config,
        store: new StateStore(tmp),
        board: fakeBoard,
      },
      { host: "127.0.0.1", port: 0 },
    );
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("refuses without x-nightshift", async () => {
    const r = await post({ task: "NS-1", status: "Ready" }, {});
    expect(r.status).toBe(403);
  });

  it("GET gives 405", async () => {
    const r = await fetch(`${base}/api/task/status`, { headers: { "x-nightshift": "1" } });
    expect(r.status).toBe(405);
  });

  it("rejects a nightshift-owned status with 400", async () => {
    const r = await post({ task: "NS-1", status: "Coding" });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/set by nightshift/);
  });

  it("invalid JSON gives 400", async () => {
    const r = await post("{", { "x-nightshift": "1", "content-type": "application/json" });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBeTruthy();
  });

  it("valid move returns 200 and calls update", async () => {
    vi.mocked(fakeBoard.update).mockClear();
    const r = await post({ task: "NS-1", status: "Ready" });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ ok: true, task: { status: "Ready" } });
    expect(fakeBoard.update).toHaveBeenCalled();
  });

  it("foreign Origin gives 403", async () => {
    const r = await post(
      { task: "NS-1", status: "Ready" },
      { "x-nightshift": "1", origin: "https://evil.example" },
    );
    expect(r.status).toBe(403);
  });

  it("foreign Host header gives 403", async () => {
    const rawGet = (path: string, host: string): Promise<number> =>
      new Promise((resolve, reject) => {
        const u = new URL(base);
        request({ hostname: u.hostname, port: u.port, path, headers: { host } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        })
          .on("error", reject)
          .end();
      });
    const port = new URL(base).port;
    expect(await rawGet("/", "evil.example")).toBe(403);
    expect(await rawGet("/api/summary", `evil.example:${port}`)).toBe(403);
    expect(await rawGet("/", `localhost:${port}`)).toBe(200);
  });

  it("Notion refusal becomes 400 with the message", async () => {
    vi.mocked(fakeBoard.update).mockRejectedValueOnce(new Error("notion said no"));
    tasks[0]!.status = "Backlog";
    const r = await post({ task: "NS-1", status: "Blocked" });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe("notion said no");
  });

  it("clears the board cache after a move", async () => {
    vi.mocked(fakeBoard.listTasks).mockClear();
    tasks[0]!.status = "Backlog";
    await post({ task: "NS-1", status: "In review" });
    vi.mocked(fakeBoard.listTasks).mockClear();
    await fetch(`${base}/api/board`);
    expect(fakeBoard.listTasks).toHaveBeenCalled();
  });

  it("/api/board returns statuses from statusOptions", async () => {
    const r = await fetch(`${base}/api/board?refresh=1`);
    const body = await r.json();
    expect(body.statuses).toEqual(["Done", "Backlog", "Ready", "Blocked", "In review"]);
  });

  it("/api/board returns notionUrl and deps", async () => {
    const r = await fetch(`${base}/api/board?refresh=1`);
    const body = await r.json();
    expect(body.notionUrl).toBe("https://www.notion.so/abc");
    const waiting = body.tasks.find((t: { key: string }) => t.key === "NS-2");
    expect(waiting.deps).toEqual([{ key: "NS-1", done: false }]);
  });
});

describe("/api/checklist", () => {
  const tmp = mkdtempSync(join(tmpdir(), "ns-checklist-"));
  const fakeBoard = {
    listTasks: vi.fn(async () => []),
  } as unknown as TaskSource;
  const checks = vi.fn(async () => [
    { name: "schedule (launchd)", ok: false, detail: "not installed" },
  ]);
  let server: Awaited<ReturnType<typeof startDashboard>>;
  let base: string;

  beforeAll(async () => {
    server = await startDashboard(
      {
        configPath: join(tmp, "c.json"),
        cfg: { apps: [], roles: {} } as unknown as Config,
        store: new StateStore(tmp),
        board: fakeBoard,
      },
      { host: "127.0.0.1", port: 0, checks },
    );
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("GET returns checklist with last run and schedule hint", async () => {
    checks.mockClear();
    const r = await fetch(`${base}/api/checklist`);
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.allGreen).toBe(false);
    expect(body.items.find((i: { name: string }) => i.name === "last run")).toMatchObject({
      detail: "no runs yet",
    });
    const schedule = body.items.find((i: { name: string }) => i.name.startsWith("schedule"));
    expect(schedule.hint).toContain("nightshift install");
    expect(checks).toHaveBeenCalledOnce();
  });

  it("caches within TTL; ?refresh=1 and POST behave", async () => {
    checks.mockClear();
    await fetch(`${base}/api/checklist`);
    expect(checks).not.toHaveBeenCalled();
    await fetch(`${base}/api/checklist?refresh=1`);
    expect(checks).toHaveBeenCalledOnce();
    const post = await fetch(`${base}/api/checklist`, { method: "POST" });
    expect(post.status).toBe(405);
  });
});

describe("first-night feedback", () => {
  const tmp = mkdtempSync(join(tmpdir(), "ns-feedback-"));
  const store = new StateStore(tmp);
  const fakeBoard = {
    listTasks: vi.fn(async () => []),
  } as unknown as TaskSource;
  let server: Awaited<ReturnType<typeof startDashboard>>;
  let base: string;

  beforeAll(async () => {
    server = await startDashboard(
      {
        configPath: join(tmp, "c.json"),
        cfg: parseConfig({
          source: { type: "markdown" },
          apps: [{ name: "Nota", repoPath: tmp, githubRepo: "o/r" }],
        }),
        store,
        board: fakeBoard,
      },
      { host: "127.0.0.1", port: 0, checks: async () => [] },
    );
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("shows feedback after the first PR and hides it after dismiss", async () => {
    const first = await fetch(`${base}/api/summary`).then((r) => r.json());
    expect(first.feedback.show).toBe(false);

    appendFileSync(store.logFile, `2026-12-03T09:50:00.000Z Starting NS-2 "Add CI" (Nota)\n`);
    appendFileSync(store.logFile, `2026-12-03T10:05:00.000Z NS-2: Ready for review. 3 files changed https://github.com/o/r/pull/9\n`);

    const afterPr = await fetch(`${base}/api/summary`).then((r) => r.json());
    expect(afterPr.feedback.show).toBe(true);

    const get = await fetch(`${base}/api/feedback/dismiss`);
    expect(get.status).toBe(405);
    const noHeader = await fetch(`${base}/api/feedback/dismiss`, { method: "POST" });
    expect(noHeader.status).toBe(403);

    const dismiss = await fetch(`${base}/api/feedback/dismiss`, {
      method: "POST",
      headers: { "x-nightshift": "1" },
    });
    expect(dismiss.status).toBe(200);
    const afterDismiss = await fetch(`${base}/api/summary`).then((r) => r.json());
    expect(afterDismiss.feedback.show).toBe(false);
    expect(store.read().feedbackDismissedAt).toBeTruthy();
  });
});

