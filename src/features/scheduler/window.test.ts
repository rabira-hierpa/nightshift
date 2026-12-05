import { describe, expect, it } from "vitest";
import { DEFAULT_ROLES } from "../../shared/agents.js";
import { applyClaudeRateLimit, decide, emptyState, refresh, resetWindow, type AgentSetup, type State } from "./window.js";

/** Claude Code alone: one subscription does all three jobs. */
const claudeOnly: AgentSetup = { available: ["claude"], roles: DEFAULT_ROLES };
const both: AgentSetup = { available: ["claude", "cursor"], roles: DEFAULT_ROLES };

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
    expect(decide(s, at(1), policy, claudeOnly).go).toBe(false);
  });

  it("hands Claude's jobs to Cursor once Claude is near its limit", () => {
    const s: State = { ...emptyState(t0), window: { startedAt: t0.toISOString(), tasksStarted: 0, claudeUtilization: 0.85 } };
    const d = decide(s, at(1), policy, both);
    expect(d.go).toBe(true);
    if (d.go) expect(d.agents).toEqual({ plan: "cursor", code: "cursor", review: "cursor" });
  });

  it("gives every job to the one agent that is installed", () => {
    const d = decide(emptyState(t0), t0, policy, claudeOnly);
    expect(d.go).toBe(true);
    if (d.go) expect(d.agents).toEqual({ plan: "claude", code: "claude", review: "claude" });
    const local = decide(emptyState(t0), t0, policy, { available: ["local"], roles: DEFAULT_ROLES });
    if (local.go) expect(local.agents.code).toBe("local");
    else throw new Error("expected go");
  });

  it("says why when no agent can take a job", () => {
    const d = decide(emptyState(t0), t0, policy, { available: [], roles: DEFAULT_ROLES });
    expect(d.go).toBe(false);
    if (!d.go) expect(d.why).toMatch(/Nothing can plan, code, review/);
  });

  it("honours timed pauses and clears them when they expire", () => {
    const s: State = { ...emptyState(t0), paused: { claude: { until: at(2).toISOString(), reason: "window" } } };
    const blocked = decide(s, at(1), policy, claudeOnly);
    expect(blocked.go).toBe(false);
    if (!blocked.go) expect(blocked.nextCheck).toEqual(at(2));
    const d = decide(s, at(2.1), policy, claudeOnly);
    expect(d.go).toBe(true);
    expect(d.state.paused.claude).toBeUndefined();
  });

  it("keeps manual pauses until resumed", () => {
    const s: State = { ...emptyState(t0), paused: { cursor: { until: "manual", reason: "paywall" } } };
    expect(decide(s, at(100), policy, { available: ["cursor"], roles: DEFAULT_ROLES }).go).toBe(false);
    // With Claude installed too, Claude takes the coding job meanwhile.
    const d = decide(s, at(100), policy, both);
    if (d.go) expect(d.agents.code).toBe("claude");
    else throw new Error("expected go");
  });

  it("keeps a weekly reserve: Claude stops above weeklyMaxUtilization", () => {
    const s: State = {
      ...emptyState(t0),
      claudeWeekly: { utilization: 0.85, resetsAt: at(48).toISOString(), updatedAt: t0.toISOString() },
    };
    const d = decide(s, at(1), { ...policy, weeklyMaxUtilization: 0.8 }, claudeOnly);
    expect(d.go).toBe(false);
    if (!d.go) {
      expect(d.why).toMatch(/weekly/);
      expect(d.nextCheck).toEqual(at(48));
    }
  });

  it("hands Claude's jobs to Cursor above the weekly reserve", () => {
    const s: State = {
      ...emptyState(t0),
      claudeWeekly: { utilization: 0.85, resetsAt: at(48).toISOString(), updatedAt: t0.toISOString() },
    };
    const d = decide(s, at(1), { ...policy, weeklyMaxUtilization: 0.8 }, both);
    expect(d.go).toBe(true);
    if (d.go) expect(d.agents).toEqual({ plan: "cursor", code: "cursor", review: "cursor" });
  });

  it("starts Claude below the weekly reserve, and ignores it when weeklyMaxUtilization is unset", () => {
    const below: State = {
      ...emptyState(t0),
      claudeWeekly: { utilization: 0.5, resetsAt: at(48).toISOString(), updatedAt: t0.toISOString() },
    };
    const dBelow = decide(below, at(1), { ...policy, weeklyMaxUtilization: 0.8 }, claudeOnly);
    expect(dBelow.go).toBe(true);
    if (dBelow.go) expect(dBelow.agents.plan).toBe("claude");

    const high: State = {
      ...emptyState(t0),
      claudeWeekly: { utilization: 0.95, resetsAt: at(48).toISOString(), updatedAt: t0.toISOString() },
    };
    expect(decide(high, at(1), policy, claudeOnly).go).toBe(true);
  });
});

describe("default policy (no task cap)", () => {
  const open = { hours: 5, stopAtUtilization: 1 };
  it("keeps starting tasks until Claude reports its limit", () => {
    const s: State = { ...emptyState(t0), window: { startedAt: t0.toISOString(), tasksStarted: 12, claudeUtilization: 0.97 } };
    expect(decide(s, at(1), open, claudeOnly).go).toBe(true);
    const full: State = { ...s, window: { ...s.window!, claudeUtilization: 1 } };
    expect(decide(full, at(1), open, claudeOnly).go).toBe(false);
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
    expect(decide(r.state, at(1), { hours: 5, stopAtUtilization: 1 }, { available: ["cursor"], roles: DEFAULT_ROLES }).go).toBe(false); // cursor still paused
  });
});

describe("refresh", () => {
  it("resets the monthly counter in a new month", () => {
    const s: State = { ...emptyState(t0), tasksThisMonth: 9 };
    expect(refresh(s, new Date("2027-01-01T09:00:00Z"), policy).tasksThisMonth).toBe(0);
  });

  it("drops weekly usage once its reset time passes", () => {
    const s: State = {
      ...emptyState(t0),
      claudeWeekly: { utilization: 0.9, resetsAt: at(2).toISOString(), updatedAt: t0.toISOString() },
    };
    expect(refresh(s, at(3), policy).claudeWeekly).toBeUndefined();
    expect(refresh(s, at(1), policy).claudeWeekly).toEqual(s.claudeWeekly);
  });
});

describe("applyClaudeRateLimit", () => {
  it("records seven_day into claudeWeekly without touching window utilization", () => {
    const s: State = {
      ...emptyState(t0),
      window: { startedAt: t0.toISOString(), tasksStarted: 1, claudeUtilization: 0.4 },
    };
    const next = applyClaudeRateLimit(
      s,
      { status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.82, resetsAt: 1_900_000_000 },
      5,
      t0,
    );
    expect(next.claudeWeekly?.utilization).toBe(0.82);
    expect(next.claudeWeekly?.resetsAt).toBe(new Date(1_900_000_000_000).toISOString());
    expect(next.window?.claudeUtilization).toBe(0.4);
  });

  it("records seven_day with no window open", () => {
    const next = applyClaudeRateLimit(
      emptyState(t0),
      { status: "allowed_warning", rateLimitType: "seven_day", utilization: 0.7, resetsAt: 1_900_000_000 },
      5,
      t0,
    );
    expect(next.claudeWeekly?.utilization).toBe(0.7);
    expect(next.window).toBeUndefined();
  });

  it("records five_hour into the window and realigns startedAt", () => {
    const s: State = {
      ...emptyState(t0),
      window: { startedAt: t0.toISOString(), tasksStarted: 1 },
      claudeWeekly: { utilization: 0.5, updatedAt: t0.toISOString() },
    };
    const resetsAt = 1_900_000_000;
    const next = applyClaudeRateLimit(
      s,
      { status: "allowed", rateLimitType: "five_hour", utilization: 0.61, resetsAt },
      5,
      t0,
    );
    expect(next.window?.claudeUtilization).toBe(0.61);
    expect(next.window?.startedAt).toBe(new Date(1_900_000_000_000 - 5 * 3600_000).toISOString());
    expect(next.claudeWeekly).toEqual(s.claudeWeekly);
  });

  it("leaves state unchanged when seven_day has no utilization", () => {
    const s: State = {
      ...emptyState(t0),
      window: { startedAt: t0.toISOString(), tasksStarted: 0, claudeUtilization: 0.3 },
    };
    const next = applyClaudeRateLimit(s, { status: "allowed_warning", rateLimitType: "seven_day", resetsAt: 1_900_000_000 }, 5, t0);
    expect(next).toBe(s);
  });
});
