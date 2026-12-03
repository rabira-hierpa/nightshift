import { describe, expect, it } from "vitest";
import { decide, emptyState, refresh, resetWindow, type State } from "./window.js";

const policy = { hours: 5, maxTasksPerWindow: 2, stopAtUtilization: 0.8 };
const t0 = new Date("2026-12-02T08:00:00Z");
const at = (h: number): Date => new Date(t0.getTime() + h * 3600_000);

describe("decide", () => {
  it("opens a window on the first task", () => {
    const d = decide(emptyState(t0), t0, policy);
    expect(d.go).toBe(true);
    expect(d.state.window?.startedAt).toBe(t0.toISOString());
    if (d.go) expect(d.windowEnd).toEqual(at(5));
  });

  it("stops at the per-window task cap, then reopens after 5 hours", () => {
    const s: State = { ...emptyState(t0), window: { startedAt: t0.toISOString(), tasksStarted: 2 } };
    const blocked = decide(s, at(1), policy);
    expect(blocked.go).toBe(false);
    if (!blocked.go) expect(blocked.nextCheck).toEqual(at(5));
    const later = decide(s, at(5.01), policy);
    expect(later.go).toBe(true);
    expect(later.state.window?.tasksStarted).toBe(0);
  });

  it("leaves headroom once Claude reports high utilization", () => {
    const s: State = { ...emptyState(t0), window: { startedAt: t0.toISOString(), tasksStarted: 0, claudeUtilization: 0.85 } };
    expect(decide(s, at(1), policy).go).toBe(false);
  });

  it("honours timed pauses and clears them when they expire", () => {
    const s: State = { ...emptyState(t0), paused: { claude: { until: at(2).toISOString(), reason: "window" } } };
    expect(decide(s, at(1), policy).go).toBe(false);
    const d = decide(s, at(2.1), policy);
    expect(d.go).toBe(true);
    expect(d.state.paused.claude).toBeUndefined();
  });

  it("keeps manual pauses until resumed", () => {
    const s: State = { ...emptyState(t0), paused: { cursor: { until: "manual", reason: "paywall" } } };
    expect(decide(s, at(100), policy).go).toBe(false);
  });
});

describe("default policy (no task cap)", () => {
  const open = { hours: 5, stopAtUtilization: 1 };
  it("keeps starting tasks until Claude reports its limit", () => {
    const s: State = { ...emptyState(t0), window: { startedAt: t0.toISOString(), tasksStarted: 12, claudeUtilization: 0.97 } };
    expect(decide(s, at(1), open).go).toBe(true);
    const full: State = { ...s, window: { ...s.window!, claudeUtilization: 1 } };
    expect(decide(full, at(1), open).go).toBe(false);
  });
});

describe("resetWindow", () => {
  it("drops the window and timed pauses, keeps manual ones", () => {
    const s: State = {
      ...emptyState(t0),
      window: { startedAt: t0.toISOString(), tasksStarted: 3, claudeUtilization: 1 },
      paused: { claude: { until: at(4).toISOString(), reason: "five_hour", taskId: "p1" }, cursor: { until: "manual", reason: "paywall" } },
    };
    const r = resetWindow(s);
    expect(r.state.window).toBeUndefined();
    expect(r.state.paused.claude).toBeUndefined();
    expect(r.state.paused.cursor?.until).toBe("manual");
    expect(r.released).toEqual([{ tool: "claude", taskId: "p1" }]);
    expect(decide(r.state, at(1), { hours: 5, stopAtUtilization: 1 }).go).toBe(false); // cursor still paused
  });
});

describe("refresh", () => {
  it("resets the monthly counter in a new month", () => {
    const s: State = { ...emptyState(t0), tasksThisMonth: 9 };
    expect(refresh(s, new Date("2027-01-01T09:00:00Z"), policy).tasksThisMonth).toBe(0);
  });
});
