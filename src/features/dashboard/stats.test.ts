import { describe, expect, it } from "vitest";
import { computeStats, parseLine } from "./stats.js";

const LOG = `2026-12-03T09:00:00.000Z Not starting: This window already ran 3 task(s)
2026-12-03T09:50:00.000Z Starting NS-2 "Add CI" (Nota)
2026-12-03T09:50:10.000Z NS-2: worktree /tmp/x (new)
2026-12-03T09:51:00.000Z NS-2: planning with Claude Code
2026-12-03T09:53:00.000Z NS-2: coding with Cursor
2026-12-03T10:03:00.000Z NS-2: running checks (round 0)
2026-12-03T10:03:40.000Z NS-2: checks round 0: pass
2026-12-03T10:04:00.000Z NS-2: reviewing with Claude Code
2026-12-03T10:05:00.000Z NS-2: Ready for review. 3 files changed https://github.com/o/r/pull/9
2026-12-03T10:06:00.000Z Starting NS-3 "Release" (Nota)
2026-12-03T10:06:30.000Z NS-3: planning with Claude Code
2026-12-03T10:07:00.000Z NS-3: failed: git push failed: bun: command not found
2026-12-03T10:08:00.000Z Starting NS-7 "Harden CI" (Dandii)
2026-12-03T10:09:00.000Z NS-7: coding with Cursor
not a log line`.split("\n");

describe("dashboard stats", () => {
  const s = computeStats(LOG, new Date("2026-12-03T12:00:00Z"), 3);

  it("parses lines and skips noise", () => {
    expect(parseLine("garbage")).toBeUndefined();
    expect(parseLine("2026-12-03T09:00:00.000Z hi")?.message).toBe("hi");
  });

  it("follows each run to its outcome", () => {
    expect(s.runs.map((r) => [r.key, r.result])).toEqual([["NS-7", "running"], ["NS-3", "failed"], ["NS-2", "ready"]]);
    const ns2 = s.runs.find((r) => r.key === "NS-2")!;
    expect(ns2.prUrl).toBe("https://github.com/o/r/pull/9");
    expect(ns2.durationMs).toBe(15 * 60_000);
    expect(ns2.phaseMs.coding).toBe(10 * 60_000);
    expect(ns2.phaseMs.planning).toBe(2 * 60_000);
    expect(ns2.phaseMs.checks).toBe(60_000);
    expect(s.runs[0]!.phase).toBe("coding");
  });

  it("totals, rates and groups", () => {
    expect(s.totals).toMatchObject({ started: 3, ready: 1, failed: 1, running: 1 });
    expect(s.successRate).toBe(0.5);
    expect(s.byApp.Nota).toEqual({ started: 2, ready: 1, failed: 1 });
    expect(s.ticks).toBe(1);
    expect(s.days).toHaveLength(3);
    expect(s.days.reduce((a, d) => a + d.ready + d.failed, 0)).toBe(2);
  });
});
