/**
 * nightshift's persistent state: the usage window, pauses and counters (state.json),
 * the single-run lock, and the run log. Shared by the scheduler, status and dashboard.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

import type { AgentId } from "./agents.js";

/** An agent that can be paused: Claude Code, Cursor, Codex or the local model server. */
export type Tool = AgentId;

export interface WindowState {
  startedAt: string;
  tasksStarted: number;
  /** Latest share of Claude's window used, 0–1, from Claude's own rate-limit events. */
  claudeUtilization?: number;
}

export interface Pause {
  until: string | "manual";
  reason: string;
  taskId?: string;
}

export interface FollowUpState {
  /** Follow-up rounds spent on this PR. */
  rounds: number;
  /** Comment/review ids (GraphQL node ids) already handled: each one is acted on once. */
  handled: string[];
  /** Head commit whose failing CI was already handled, so the same failure isn't retried every run. */
  ciSha?: string;
  /** Head commit whose merge conflict was already handled. */
  conflictSha?: string;
}

export interface ClaudeWeeklyState {
  utilization: number; /* 0–1 */
  resetsAt?: string; /* ISO */
  type?: string; /* e.g. seven_day, seven_day_opus */
  updatedAt: string; /* ISO */
}

export interface State {
  window?: WindowState;
  /** Latest share of Claude's weekly limit used, from its seven_day rate-limit events. Kept across windows. */
  claudeWeekly?: ClaudeWeeklyState;
  paused: Partial<Record<Tool, Pause>>;
  month: string;
  tasksThisMonth: number;
  lastTick?: string;
  /** Per-task PR follow-up tracking, keyed by the task's Notion pageId. */
  followUps?: Record<string, FollowUpState>;
  /** Network-failure requeues per task pageId; capped so a task can't loop forever. */
  networkRetries?: Record<string, number>;
  /** When the user dismissed the dashboard's first-night feedback line (ISO). */
  feedbackDismissedAt?: string;
}

/** Records a network failure for pageId. Requeues while attempt <= max; otherwise clears and stops. */
export function noteNetworkFailure(state: State, pageId: string, max: number): { state: State; requeue: boolean; attempt: number } {
  const attempt = (state.networkRetries?.[pageId] ?? 0) + 1;
  if (attempt <= max) {
    return { state: { ...state, networkRetries: { ...state.networkRetries, [pageId]: attempt } }, requeue: true, attempt };
  }
  return { state: clearNetworkRetries(state, pageId), requeue: false, attempt };
}

/** Removes the network-retry counter for pageId. Returns the same object when the key is absent. */
export function clearNetworkRetries(state: State, pageId: string): State {
  if (!state.networkRetries || !(pageId in state.networkRetries)) return state;
  const { [pageId]: _, ...rest } = state.networkRetries;
  return { ...state, networkRetries: Object.keys(rest).length ? rest : undefined };
}

export const emptyState = (now: Date): State => ({ paused: {}, month: monthKey(now), tasksThisMonth: 0 });

export const monthKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

/** Records one follow-up round: increments rounds, unions handled ids, sets ciSha/conflictSha when given. */
export function recordFollowUp(state: State, pageId: string, done: { commentIds: string[]; ciSha?: string; conflictSha?: string }): State {
  const prev = state.followUps?.[pageId];
  const handled = [...new Set([...(prev?.handled ?? []), ...done.commentIds])];
  const entry: FollowUpState = {
    rounds: (prev?.rounds ?? 0) + 1,
    handled,
    ciSha: done.ciSha !== undefined ? done.ciSha : prev?.ciSha,
    conflictSha: done.conflictSha !== undefined ? done.conflictSha : prev?.conflictSha,
  };
  return { ...state, followUps: { ...state.followUps, [pageId]: entry } };
}

export class StateStore {
  private readonly file: string;
  private readonly lock: string;
  readonly logFile: string;

  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "state.json");
    this.lock = join(dir, "run.lock");
    this.logFile = join(dir, "nightshift.log");
  }

  read(now = new Date()): State {
    if (!existsSync(this.file)) return emptyState(now);
    try {
      return { ...emptyState(now), ...(JSON.parse(readFileSync(this.file, "utf8")) as State) };
    } catch {
      return emptyState(now);
    }
  }

  write(state: State): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    renameSync(tmp, this.file);
  }

  update(fn: (s: State) => State): State {
    const next = fn(this.read());
    this.write(next);
    return next;
  }

  /** One run at a time. A stale lock (dead pid) is taken over. */
  acquire(): boolean {
    if (existsSync(this.lock)) {
      const pid = Number(readFileSync(this.lock, "utf8"));
      if (pid && isAlive(pid)) return false;
    }
    writeFileSync(this.lock, String(process.pid));
    return true;
  }

  /** pid of the run in progress, if any. */
  runningPid(): number | undefined {
    if (!existsSync(this.lock)) return undefined;
    const pid = Number(readFileSync(this.lock, "utf8"));
    return pid && isAlive(pid) ? pid : undefined;
  }

  release(): void {
    if (existsSync(this.lock) && Number(readFileSync(this.lock, "utf8")) === process.pid) rmSync(this.lock);
  }

  log(message: string): void {
    const line = `${new Date().toISOString()} ${message}`;
    console.log(line);
    appendFileSync(this.logFile, `${line}\n`);
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
