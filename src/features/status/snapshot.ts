/** A point-in-time view of the scheduler: window, pauses, counters. Used by `status` and the dashboard. */
import type { Config } from "../../shared/config.js";
import { AGENT_IDS } from "../../shared/agents.js";
import type { StateStore, Tool } from "../../shared/state.js";
import { refresh, windowEnd } from "../scheduler/window.js";

export interface Snapshot {
  now: string;
  lastTick?: string;
  runningPid?: number;
  window?: { startedAt: string; endsAt: string; tasksStarted: number; maxTasks?: number; claudeUtilization?: number; stopAtUtilization: number };
  claudeWeekly?: { utilization: number; resetsAt?: string; type?: string; updatedAt: string };
  weeklyMaxUtilization: number;
  pauses: { tool: Tool; until: string | "manual"; reason: string }[];
  month: string;
  tasksThisMonth: number;
}

export function snapshot(cfg: Config, store: StateStore, now = new Date()): Snapshot {
  const s = refresh(store.read(now), now, cfg.window);
  return {
    now: now.toISOString(),
    lastTick: s.lastTick,
    runningPid: store.runningPid(),
    window: s.window && {
      startedAt: s.window.startedAt,
      endsAt: windowEnd(s.window, cfg.window.hours).toISOString(),
      tasksStarted: s.window.tasksStarted,
      maxTasks: cfg.window.maxTasksPerWindow,
      claudeUtilization: s.window.claudeUtilization,
      stopAtUtilization: cfg.window.stopAtUtilization,
    },
    claudeWeekly: s.claudeWeekly,
    weeklyMaxUtilization: cfg.window.weeklyMaxUtilization,
    pauses: AGENT_IDS.flatMap((tool) => {
      const p = s.paused[tool];
      return p ? [{ tool, until: p.until, reason: p.reason }] : [];
    }),
    month: s.month,
    tasksThisMonth: s.tasksThisMonth,
  };
}
