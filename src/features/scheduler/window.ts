/**
 * The usage window and the pause bookkeeping, kept in one JSON state file.
 * Pure decision logic lives in `decide`, which is unit-tested.
 */
import { monthKey, type State, type WindowState } from "../../shared/state.js";

export { emptyState, monthKey, type State } from "../../shared/state.js";

export interface WindowPolicy {
  hours: number;
  maxTasksPerWindow: number;
  stopAtUtilization: number;
}

export type Decision =
  | { go: true; state: State; windowEnd: Date }
  | { go: false; state: State; why: string; nextCheck?: Date };

export function windowEnd(window: WindowState, hours: number): Date {
  return new Date(new Date(window.startedAt).getTime() + hours * 3600_000);
}

/** Clears pauses that have expired and rolls the window and month counters. */
export function refresh(state: State, now: Date, policy: WindowPolicy): State {
  const next: State = { ...state, paused: { ...state.paused } };
  for (const tool of ["claude", "cursor"] as const) {
    const pause = next.paused[tool];
    if (pause && pause.until !== "manual" && new Date(pause.until).getTime() <= now.getTime()) delete next.paused[tool];
  }
  if (next.window && windowEnd(next.window, policy.hours).getTime() <= now.getTime()) delete next.window;
  if (next.month !== monthKey(now)) {
    next.month = monthKey(now);
    next.tasksThisMonth = 0;
  }
  return next;
}

/** Whether a new task may start now. Opens a new window when none is active. */
export function decide(state: State, now: Date, policy: WindowPolicy): Decision {
  const s = refresh(state, now, policy);
  for (const tool of ["claude", "cursor"] as const) {
    const pause = s.paused[tool];
    if (pause) {
      const nextCheck = pause.until === "manual" ? undefined : new Date(pause.until);
      const when = pause.until === "manual" ? "until you run `nightshift resume`" : `until ${nextCheck!.toLocaleString()}`;
      return { go: false, state: s, why: `${tool} is paused ${when}: ${pause.reason}`, nextCheck };
    }
  }
  if (!s.window) s.window = { startedAt: now.toISOString(), tasksStarted: 0 };
  const end = windowEnd(s.window, policy.hours);
  if (s.window.tasksStarted >= policy.maxTasksPerWindow) {
    return { go: false, state: s, why: `This window already ran ${s.window.tasksStarted} task(s); next window opens ${end.toLocaleString()}.`, nextCheck: end };
  }
  if (s.window.claudeUtilization !== undefined && s.window.claudeUtilization >= policy.stopAtUtilization) {
    const pct = Math.round(s.window.claudeUtilization * 100);
    return { go: false, state: s, why: `Claude's window is ${pct}% used; leaving the rest for you until ${end.toLocaleString()}.`, nextCheck: end };
  }
  return { go: true, state: s, windowEnd: end };
}
