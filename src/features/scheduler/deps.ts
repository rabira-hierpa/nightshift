/**
 * Task dependencies, from the board's "Depends on" relation. A Ready task waits until every task it
 * depends on is Done, which happens once its pull request is merged. Tasks that edit the same files
 * can then all sit in Ready: each starts from a base branch that already has the work before it, so
 * their pull requests come in order and don't conflict.
 */
import type { TaskSummary } from "../board/board.js";

const id = (pageId: string): string => pageId.replace(/-/g, "").toLowerCase();

export interface DependencyState { key: string; done: boolean }

/** Each dependency on the board as its key and whether it is Done. Ids not on the board are dropped (treated as met). */
export function dependencyStates(task: TaskSummary, all: TaskSummary[]): DependencyState[] {
  const byId = new Map(all.map((t) => [id(t.pageId), t]));
  return (task.dependsOn ?? [])
    .map((d) => byId.get(id(d)))
    .filter((d): d is TaskSummary => !!d)
    .map((d) => ({ key: d.key, done: d.status === "Done" }));
}

/** The keys of the tasks `task` still waits on. A dependency that is no longer on the board counts as met. */
export function unmetDependencies(task: TaskSummary, all: TaskSummary[]): string[] {
  return dependencyStates(task, all).filter((d) => !d.done).map((d) => d.key);
}

const rank = (p?: string): string => p || "P9";

export interface NextReady {
  /** The task to start: highest priority, then oldest, among Ready tasks whose dependencies are Done. */
  task?: TaskSummary;
  /** Ready tasks held back, with the keys they wait on. */
  waiting: { key: string; on: string[] }[];
}

export function pickNextReady(all: TaskSummary[], appNames: string[]): NextReady {
  const ready = all
    .filter((t) => t.status === "Ready" && appNames.includes(t.app))
    .sort((a, b) => rank(a.priority).localeCompare(rank(b.priority)) || a.createdAt.localeCompare(b.createdAt));
  const waiting: NextReady["waiting"] = [];
  for (const t of ready) {
    const on = unmetDependencies(t, all);
    if (!on.length) return { task: t, waiting };
    waiting.push({ key: t.key, on });
  }
  return { waiting };
}
