/**
 * nightshift's persistent state: the usage window, pauses and counters (state.json),
 * the single-run lock, and the run log. Shared by the scheduler, status and dashboard.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

import type { AgentId } from "./agents.js";

/** An agent that can be paused: Claude Code, Cursor or the local model server. */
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

export interface State {
  window?: WindowState;
  paused: Partial<Record<Tool, Pause>>;
  month: string;
  tasksThisMonth: number;
  lastTick?: string;
}

export const emptyState = (now: Date): State => ({ paused: {}, month: monthKey(now), tasksThisMonth: 0 });

export const monthKey = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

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
