import type { TaskSummary } from "../board/board.js";

const IN_PROGRESS = new Set(["Planning", "Coding", "Verifying"]);

/** Overnight report: three points per app — PRs ready, blocked (why), in progress. */
export function overnightReport(tasks: TaskSummary[]): string[] {
  const byNewest = (a: TaskSummary, b: TaskSummary) => b.updatedAt.localeCompare(a.updatedAt);
  const relevant = tasks.filter((t) => t.status === "In review" || t.status === "Blocked" || IN_PROGRESS.has(t.status));
  const apps = [...new Set(relevant.map((t) => t.app).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (!apps.length) {
    return ["Ready for review: none", "Blocked: none", "In progress: none"];
  }

  const lines: string[] = [];
  for (const app of apps) {
    const mine = relevant.filter((t) => t.app === app);
    const inReview = mine.filter((t) => t.status === "In review").sort(byNewest);
    const blocked = mine.filter((t) => t.status === "Blocked").sort(byNewest);
    const inProgress = mine.filter((t) => IN_PROGRESS.has(t.status)).sort(byNewest);

    lines.push(`${app}:`);
    lines.push(`  Ready for review: ${formatReview(inReview)}`);
    lines.push(`  Blocked: ${formatBlocked(blocked)}`);
    lines.push(`  In progress: ${formatInProgress(inProgress)}`);
  }
  return lines;
}

function formatReview(tasks: TaskSummary[]): string {
  if (!tasks.length) return "none";
  return tasks.map((t) => `${t.key} ${t.title} → ${t.pr ?? t.url}`).join("; ");
}

function formatBlocked(tasks: TaskSummary[]): string {
  if (!tasks.length) return "none";
  return tasks
    .map((t) => {
      const reason = t.blockedReason ?? "no reason given";
      return t.pr ? `${t.key} ${t.title}: ${reason} → ${t.pr}` : `${t.key} ${t.title}: ${reason}`;
    })
    .join("; ");
}

function formatInProgress(tasks: TaskSummary[]): string {
  if (!tasks.length) return "none";
  return tasks.map((t) => `${t.key} ${t.title} (${t.status})`).join("; ");
}
