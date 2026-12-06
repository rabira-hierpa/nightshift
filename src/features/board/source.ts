/** Shared task types and the TaskSource interface used by the scheduler, pipeline, sync and dashboard. */

export type TaskStatus = "Backlog" | "Ready" | "Planning" | "Coding" | "Verifying" | "Blocked" | "In review" | "Done";

export const TASK_STATUSES: readonly TaskStatus[] = ["Backlog", "Ready", "Planning", "Coding", "Verifying", "Blocked", "In review", "Done"];

export interface Task {
  /**
   * The source's own id for this task: Notion page id, `owner/repo#12` for GitHub,
   * or `<app name>/<key>` for markdown.
   */
  pageId: string;
  url: string;
  /** "NS-12", from the unique ID property. */
  key: string;
  title: string;
  app: string;
  priority?: string;
  size?: string;
  acceptanceCriteria: string;
  githubIssue?: string;
  body: string;
}

export interface TaskUpdate {
  status?: TaskStatus;
  branch?: string;
  pr?: string;
  githubIssue?: string;
  blockedReason?: string | null;
  runLog?: string;
  touchLastRun?: boolean;
}

export interface TaskSummary {
  /**
   * The source's own id for this task: Notion page id, `owner/repo#12` for GitHub,
   * or `<app name>/<key>` for markdown.
   */
  pageId: string;
  key: string;
  title: string;
  app: string;
  status: string;
  priority?: string;
  pr?: string;
  blockedReason?: string;
  lastRun?: string;
  size?: string;
  createdAt: string;
  updatedAt: string;
  url: string;
  /** Page IDs from the "Depends on" relation: tasks that must be Done (merged) before this one starts. Notion only. */
  dependsOn?: string[];
}

export type PageIcon = { type: "emoji"; emoji: string } | { type: "external"; url: string } | { type: "file_upload"; id: string };

export interface TaskSource {
  /** Short human description for doctor ("connected to …"); throws when the source can't be read. */
  ping(): Promise<string>;
  getTask(id: string): Promise<Task>;
  nextReady(appNames: string[]): Promise<Task | undefined>;
  listTasks(): Promise<TaskSummary[]>;
  countByStatus(): Promise<Record<string, number>>;
  update(id: string, u: TaskUpdate): Promise<void>;
  appendSection(id: string, heading: string, body: string): Promise<void>;
  comment(id: string, text: string): Promise<void>;
  /** Optional, Notion only: page icons and the App select options. */
  setIcon?(id: string, icon: PageIcon): Promise<void>;
  uploadFile?(path: string): Promise<string>;
  ensureAppOptions?(names: string[]): Promise<string[]>;
  /** Optional, Notion only: the Status property's options, in Notion's order. */
  statusOptions?(): Promise<string[]>;
  /** Optional, Notion only: a link to the task database, for the dashboard's Open in Notion. */
  boardUrl?(): Promise<string>;
}

export async function countTasksByStatus(src: Pick<TaskSource, "listTasks">): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const t of await src.listTasks()) counts[t.status] = (counts[t.status] ?? 0) + 1;
  return counts;
}
