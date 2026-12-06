/**
 * Moving a task between Board columns from the dashboard. nightshift owns Planning, Coding and Verifying, so they are never targets, and a task in one of them can't be moved.
 */
import type { TaskStatus, TaskSummary } from "../board/board.js";
import type { TaskSource } from "../board/source.js";
import { findTask } from "./ondemand.js";

export const MOVE_TARGETS: readonly TaskStatus[] = ["Backlog", "Ready", "Blocked", "In review", "Done"];
export const NIGHTSHIFT_OWNED: readonly string[] = ["Planning", "Coding", "Verifying"];

export interface MoveRequest {
  task: string;
  status: TaskStatus;
}

export function parseMoveRequest(body: unknown): MoveRequest {
  if (!body || typeof body !== "object") throw new Error("Send { task, status } as JSON.");
  const { task, status } = body as { task?: unknown; status?: unknown };
  if (typeof task !== "string" || !task.trim() || typeof status !== "string") {
    throw new Error("Send { task, status } as JSON.");
  }
  if (!(MOVE_TARGETS as readonly string[]).includes(status)) {
    throw new Error(
      `Can't move a task to ${status}. Pick Backlog, Ready, Blocked, In review or Done; Planning, Coding and Verifying are set by nightshift.`,
    );
  }
  return { task: task.trim(), status: status as TaskStatus };
}

export function checkMovable(task: TaskSummary): void {
  if (NIGHTSHIFT_OWNED.includes(task.status)) {
    throw new Error(`${task.key} is ${task.status}: nightshift is working on it. Wait for the run to finish.`);
  }
}

export async function moveTask(board: TaskSource, body: unknown): Promise<TaskSummary> {
  const req = parseMoveRequest(body);
  const all = await board.listTasks();
  const task = findTask(all, req.task);
  if (!task) throw new Error(`No task ${req.task} on the board.`);
  checkMovable(task);
  if (task.status === req.status) return task;
  await board.update(
    task.pageId,
    req.status === "Ready" ? { status: "Ready", blockedReason: null } : { status: req.status },
  );
  return {
    ...task,
    status: req.status,
    blockedReason: req.status === "Ready" ? undefined : task.blockedReason,
    updatedAt: new Date().toISOString(),
  };
}
