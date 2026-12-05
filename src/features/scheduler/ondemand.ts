/**
 * Starting work on demand, from the dashboard: "Run now" starts a run at once, and "Start now" on a
 * task puts it in Ready and starts a run that takes that task first. Budgets and the usage window
 * still apply; nothing here bypasses a pause or buys credits.
 */
import type { StateStore } from "../../shared/state.js";
import type { TaskSummary } from "../board/board.js";
import type { TaskSource } from "../board/source.js";
import { unmetDependencies } from "./deps.js";
import { startRunInBackground } from "./reset.js";

/** Statuses a task can be started from. Planning, Coding and Verifying are already running; In review and Done are finished. */
export const STARTABLE = new Set(["Backlog", "Ready", "Blocked"]);

/** Finds a task by Notion page ID (with or without dashes) or by its key, e.g. "NS-12". */
export function findTask(tasks: TaskSummary[], ref: string): TaskSummary | undefined {
  const id = ref.replace(/-/g, "").toLowerCase();
  return tasks.find((t) => t.key.toLowerCase() === ref.toLowerCase() || t.pageId.replace(/-/g, "").toLowerCase() === id);
}

export interface StartNowResult {
  /** A new run was started in the background. */
  runStarted: boolean;
  /** A run was already going: it picks the task up after its current one. */
  alreadyRunning: boolean;
  /** The task that was put in Ready, if one was given. */
  task?: string;
}

export async function startNow(store: StateStore, board: TaskSource, ref?: string): Promise<StartNowResult> {
  let task: TaskSummary | undefined;
  if (ref) {
    const all = await board.listTasks();
    task = findTask(all, ref);
    if (!task) throw new Error(`No task ${ref} on the board.`);
    const waitsOn = unmetDependencies(task, all);
    if (waitsOn.length) throw new Error(`${task.key} waits on ${waitsOn.join(", ")}. Merge that pull request first.`);
    if (!STARTABLE.has(task.status)) throw new Error(`${task.key} is ${task.status}; only Backlog, Ready or Blocked tasks can be started.`);
    if (!task.app) throw new Error(`${task.key} has no App set, so nightshift doesn't know which repository to work in.`);
    if (task.status !== "Ready") await board.update(task.pageId, { status: "Ready", blockedReason: null });
  }
  const running = !!store.runningPid();
  const runStarted = !running && startRunInBackground(store, task ? ["--task", task.pageId] : []);
  store.log(
    task
      ? `${task.key}: started from the dashboard${running ? "; a run is in progress, it takes the task next" : ""}`
      : `Run started from the dashboard${running ? ": a run is already in progress" : ""}`,
  );
  return { runStarted, alreadyRunning: running, task: task?.key };
}
