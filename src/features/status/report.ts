import type { TaskSummary } from "../board/board.js";

/** Overnight report lines: PRs ready for review, and blocked tasks with reasons. */
export function overnightReport(tasks: TaskSummary[]): string[] {
  const byNewest = (a: TaskSummary, b: TaskSummary) => b.updatedAt.localeCompare(a.updatedAt);
  const inReview = tasks.filter((t) => t.status === "In review").sort(byNewest);
  const blocked = tasks.filter((t) => t.status === "Blocked").sort(byNewest);

  const lines: string[] = ["Ready for review:"];
  if (!inReview.length) lines.push("  none");
  else for (const t of inReview) lines.push(`  ${t.key} ${t.title} (${t.app}) → ${t.pr ?? t.url}`);

  lines.push("Blocked:");
  if (!blocked.length) lines.push("  none");
  else {
    for (const t of blocked) {
      const reason = t.blockedReason ?? "no reason given";
      lines.push(t.pr ? `  ${t.key} ${t.title} (${t.app}): ${reason} → ${t.pr}` : `  ${t.key} ${t.title} (${t.app}): ${reason}`);
    }
  }
  return lines;
}
