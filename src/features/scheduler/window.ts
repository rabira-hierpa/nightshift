/**
 * The usage window, the pauses, and which agent does each job: one JSON state file.
 * Pure decision logic lives in `decide`, which is unit-tested.
 */
import { AGENT_IDS, AGENT_LABELS, DEFAULT_ROLES, type AgentId, type Role } from "../../shared/agents.js";
import { monthKey, type State, type WindowState } from "../../shared/state.js";
import { resolveRoles } from "../agents/registry.js";

export { emptyState, monthKey, type State } from "../../shared/state.js";

export interface WindowPolicy {
  hours: number;
  /** Unset: no cap; only the agents' own limits (and stopAtUtilization) end the window. */
  maxTasksPerWindow?: number;
  stopAtUtilization: number;
}

/** Which agents this machine has, and who should do each job, best first. */
export interface AgentSetup {
  available: AgentId[];
  roles: Record<Role, AgentId[]>;
}

const EVERYTHING: AgentSetup = { available: [...AGENT_IDS], roles: DEFAULT_ROLES };

export type Decision =
  | { go: true; state: State; windowEnd: Date; agents: Record<Role, AgentId> }
  | { go: false; state: State; why: string; nextCheck?: Date };

export function windowEnd(window: WindowState, hours: number): Date {
  return new Date(new Date(window.startedAt).getTime() + hours * 3600_000);
}

/** Clears pauses that have expired and rolls the window and month counters. */
export function refresh(state: State, now: Date, policy: WindowPolicy): State {
  const next: State = { ...state, paused: { ...state.paused } };
  for (const tool of AGENT_IDS) {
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

/**
 * Whether a new task may start now, and which agent does each job. An agent is skipped while it is
 * paused (or, for Claude, past stopAtUtilization), and its job falls to the next agent in line.
 * Opens a new window when none is active.
 */
export function decide(state: State, now: Date, policy: WindowPolicy, setup: AgentSetup = EVERYTHING): Decision {
  const s = refresh(state, now, policy);
  if (!s.window) s.window = { startedAt: now.toISOString(), tasksStarted: 0 };
  const end = windowEnd(s.window, policy.hours);
  if (policy.maxTasksPerWindow !== undefined && s.window.tasksStarted >= policy.maxTasksPerWindow) {
    return { go: false, state: s, why: `This window already ran ${s.window.tasksStarted} task(s); next window opens ${end.toLocaleString()}.`, nextCheck: end };
  }

  const claudeFull = s.window.claudeUtilization !== undefined && s.window.claudeUtilization >= policy.stopAtUtilization;
  const unusable = (id: AgentId): string | undefined => {
    if (!setup.available.includes(id)) return "not available";
    const pause = s.paused[id];
    if (pause) return `paused ${pause.until === "manual" ? "until you run `nightshift resume`" : `until ${new Date(pause.until).toLocaleString()}`}: ${pause.reason}`;
    if (id === "claude" && claudeFull) return `${Math.round(s.window!.claudeUtilization! * 100)}% of its window used; the rest is left for you until ${end.toLocaleString()}`;
    return undefined;
  };
  const { assignment, missing } = resolveRoles(setup.roles, (id) => !unusable(id));
  if (missing.length) {
    const blockers = [...new Set(missing.flatMap((r) => setup.roles[r]))];
    const reasons = blockers.map((id) => `${AGENT_LABELS[id]} ${unusable(id)}`);
    const resumes = blockers
      .map((id) => {
        const p = s.paused[id];
        if (p && p.until !== "manual") return new Date(p.until).getTime();
        if (id === "claude" && claudeFull) return end.getTime();
        return undefined;
      })
      .filter((t): t is number => t !== undefined);
    return {
      go: false,
      state: s,
      why: `Nothing can ${missing.join(", ")} right now: ${reasons.join("; ")}.`,
      nextCheck: resumes.length ? new Date(Math.min(...resumes)) : undefined,
    };
  }
  return { go: true, state: s, windowEnd: end, agents: assignment as Record<Role, AgentId> };
}

/**
 * Manual reset: forgets the current window (its start time, task count and last-known Claude usage)
 * and clears timed pauses. Pauses that wait for `nightshift resume` (paywall, overage, sign-in) stay.
 * Returns the new state and the task pages the cleared pauses had parked.
 */
export function resetWindow(state: State): { state: State; released: { tool: AgentId; taskId?: string }[] } {
  const next: State = { ...state, paused: { ...state.paused } };
  delete next.window;
  const released: { tool: AgentId; taskId?: string }[] = [];
  for (const tool of AGENT_IDS) {
    const pause = next.paused[tool];
    if (pause && pause.until !== "manual") {
      released.push({ tool, taskId: pause.taskId });
      delete next.paused[tool];
    }
  }
  return { state: next, released };
}
