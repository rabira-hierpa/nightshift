/**
 * TaskSource backed by a tasks.md file in each app repo.
 *
 * Format:
 * ```
 * # Tasks            (optional, ignored)
 *
 * ## MD-1: Add dark mode     (key optional: `KEY-n:` prefix; else key = `md-` + slugify(title, 30))
 * Status: Ready
 * Priority: P1
 * Size: S
 *
 * Free text brief…
 *
 * ### Acceptance criteria
 * - …
 * ```
 *
 * Metadata = consecutive `Name: value` lines directly after the heading (Status, Priority, Size,
 * Branch, PR, Issue, Blocked, Last run). Missing Status → Backlog. A task section ends at the next
 * `## ` heading (not `###`) or EOF. nightshift edits the file in your clone (not committed).
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { expandHome, type AppConfig } from "../../shared/config.js";
import { slugify } from "../git/git.js";
import { countTasksByStatus, type Task, type TaskSource, type TaskSummary, type TaskUpdate } from "./source.js";

const KNOWN_FIELDS = new Set(["status", "priority", "size", "branch", "pr", "issue", "blocked", "last run"]);

const FIELD_DISPLAY: Record<string, string> = {
  status: "Status",
  priority: "Priority",
  size: "Size",
  branch: "Branch",
  pr: "PR",
  issue: "Issue",
  blocked: "Blocked",
  "last run": "Last run",
};

export interface MdTask {
  key: string;
  title: string;
  fields: Record<string, string>;
  body: string;
  acceptanceCriteria: string;
  /** Inclusive start line index of the `## ` heading. */
  start: number;
  /** Exclusive end line index (start of next `## ` or lines.length). */
  end: number;
}

function priorityRank(p?: string): number {
  if (!p) return 999;
  const m = /^P(\d+)$/i.exec(p);
  return m ? Number(m[1]) : 999;
}

function metaLine(line: string): { name: string; value: string } | undefined {
  const m = /^([A-Za-z][A-Za-z ]*):[ \t]*(.*)$/.exec(line);
  if (!m) return undefined;
  const name = m[1]!.trim().toLowerCase();
  if (!KNOWN_FIELDS.has(name)) return undefined;
  return { name, value: m[2]!.trim() };
}

function splitAcceptanceFromBody(lines: string[]): { body: string; acceptanceCriteria: string } {
  const headingRe = /^###\s+acceptance criteria\s*$/i;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (headingRe.test(lines[i]!)) {
      start = i;
      break;
    }
  }
  if (start < 0) return { body: lines.join("\n").trim(), acceptanceCriteria: "" };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,3}\s+/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  const acceptanceCriteria = lines.slice(start + 1, end).join("\n").trim();
  const body = [...lines.slice(0, start), ...lines.slice(end)].join("\n").trim();
  return { body, acceptanceCriteria };
}

export function parseTasks(text: string): MdTask[] {
  const lines = text.split("\n");
  const tasks: MdTask[] = [];
  let i = 0;
  while (i < lines.length) {
    const heading = /^##\s+(.+)$/.exec(lines[i]!);
    if (!heading) {
      i++;
      continue;
    }
    const start = i;
    const rawTitle = heading[1]!.trim();
    i++;
    const fields: Record<string, string> = {};
    while (i < lines.length) {
      const meta = metaLine(lines[i]!);
      if (!meta) break;
      fields[meta.name] = meta.value;
      i++;
    }
    let end = lines.length;
    for (let j = i; j < lines.length; j++) {
      if (/^##\s+/.test(lines[j]!)) {
        end = j;
        break;
      }
    }
    const sectionBodyLines = lines.slice(i, end);
    const cut = sectionBodyLines.findIndex((l) => l.startsWith("### nightshift"));
    const beforeNightshift = cut >= 0 ? sectionBodyLines.slice(0, cut) : sectionBodyLines;
    const { body, acceptanceCriteria } = splitAcceptanceFromBody(beforeNightshift);
    // Only `KEY-n:` prefixes (e.g. MD-1:, NS-27:) count as keys — not ordinary "Fix: …" titles.
    const keyed = /^([A-Za-z][A-Za-z0-9]*-\d+):\s+(.+)$/.exec(rawTitle);
    const key = keyed ? keyed[1]! : `md-${slugify(rawTitle, 30)}`;
    const title = keyed ? keyed[2]! : rawTitle;
    tasks.push({ key, title, fields, body, acceptanceCriteria, start, end });
    i = end;
  }
  const seen = new Map<string, number>();
  for (const t of tasks) {
    const n = (seen.get(t.key) ?? 0) + 1;
    seen.set(t.key, n);
  }
  const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([k]) => k);
  if (dupes.length) throw new Error(`Duplicate task key(s) in tasks.md: ${dupes.join(", ")}`);
  return tasks;
}

export function setField(text: string, key: string, name: string, value: string | null): string {
  const lines = text.split("\n");
  const tasks = parseTasks(text);
  const task = tasks.find((t) => t.key === key);
  if (!task) throw new Error(`No task ${key} in tasks.md`);
  const display = FIELD_DISPLAY[name.toLowerCase()] ?? name;
  const fieldKey = name.toLowerCase();
  const collapsed = value === null || value === "" ? null : value.replace(/\s*\n\s*/g, " ").trim();

  // Find existing metadata line for this field within the task's metadata block.
  let metaEnd = task.start + 1;
  let existing = -1;
  for (let i = task.start + 1; i < task.end; i++) {
    const meta = metaLine(lines[i]!);
    if (!meta) break;
    metaEnd = i + 1;
    if (meta.name === fieldKey) existing = i;
  }

  if (collapsed === null) {
    if (existing < 0) return text;
    const next = [...lines.slice(0, existing), ...lines.slice(existing + 1)];
    return next.join("\n");
  }

  const line = `${display}: ${collapsed}`;
  if (existing >= 0) {
    const next = [...lines];
    next[existing] = line;
    return next.join("\n");
  }
  const next = [...lines.slice(0, metaEnd), line, ...lines.slice(metaEnd)];
  return next.join("\n");
}

export function appendToTask(text: string, key: string, heading: string, body: string): string {
  const lines = text.split("\n");
  const tasks = parseTasks(text);
  const task = tasks.find((t) => t.key === key);
  if (!task) throw new Error(`No task ${key} in tasks.md`);
  // Insert at end of task section (before next ## ), preserving the rest byte-for-byte.
  const head = lines.slice(0, task.end);
  const tail = lines.slice(task.end);
  const block = `### nightshift · ${heading}\n\n${body.trim()}`;
  if (head.length && head[head.length - 1] !== "") head.push("");
  head.push(...block.split("\n"));
  if (tail.length && head[head.length - 1] !== "") head.push("");
  return [...head, ...tail].join("\n");
}

export const TASKS_MD_TEMPLATE = `# Tasks

<!-- nightshift tasks.md: one ## heading per task. Set Status: Ready to queue it.
     Prefer a KEY-n: prefix (e.g. MD-1:) so renaming the title doesn't orphan plan files. -->

## MD-1: Example task
Status: Backlog
Priority: P3
Size: S

Describe the work here.

### Acceptance criteria
- [ ] Example criterion
`;

function fileFor(app: AppConfig, relPath: string): string {
  return isAbsolute(relPath) ? expandHome(relPath) : join(app.repoPath, relPath);
}

function parseId(id: string): { appName: string; key: string } {
  const i = id.lastIndexOf("/");
  if (i < 0) throw new Error(`Not a markdown task id: ${id}`);
  return { appName: id.slice(0, i), key: id.slice(i + 1) };
}

export class MarkdownTaskSource implements TaskSource {
  constructor(
    private readonly apps: AppConfig[],
    private readonly relPath = "tasks.md",
  ) {}

  private readApp(app: AppConfig): { file: string; text: string; mtime: string; tasks: MdTask[] } | undefined {
    const file = fileFor(app, this.relPath);
    if (!existsSync(file)) return undefined;
    const text = readFileSync(file, "utf8");
    const mtime = statSync(file).mtime.toISOString();
    return { file, text, mtime, tasks: parseTasks(text) };
  }

  async ping(): Promise<string> {
    const existing: string[] = [];
    let n = 0;
    for (const app of this.apps) {
      const data = this.readApp(app);
      if (!data) continue;
      existing.push(data.file);
      n += data.tasks.length;
    }
    if (!existing.length) throw new Error(`No ${this.relPath} in any app repo; run nightshift setup --source markdown`);
    return `${n} tasks in ${existing.join(", ")}`;
  }

  async listTasks(): Promise<TaskSummary[]> {
    const out: TaskSummary[] = [];
    for (const app of this.apps) {
      const data = this.readApp(app);
      if (!data) continue;
      for (const t of data.tasks) {
        out.push({
          pageId: `${app.name}/${t.key}`,
          key: t.key,
          title: t.title,
          app: app.name,
          status: t.fields.status ?? "Backlog",
          priority: t.fields.priority,
          size: t.fields.size,
          pr: t.fields.pr,
          blockedReason: t.fields.blocked,
          lastRun: t.fields["last run"],
          createdAt: data.mtime,
          updatedAt: data.mtime,
          url: pathToFileURL(data.file).href,
        });
      }
    }
    return out;
  }

  async countByStatus(): Promise<Record<string, number>> {
    return countTasksByStatus(this);
  }

  async nextReady(appNames: string[]): Promise<Task | undefined> {
    const wanted = new Set(appNames);
    const candidates: { app: AppConfig; task: MdTask; file: string; order: number }[] = [];
    let order = 0;
    for (const app of this.apps) {
      if (!wanted.has(app.name)) continue;
      const data = this.readApp(app);
      if (!data) continue;
      for (const t of data.tasks) {
        if ((t.fields.status ?? "Backlog").toLowerCase() !== "ready") continue;
        candidates.push({ app, task: t, file: data.file, order: order++ });
      }
    }
    candidates.sort((a, b) => {
      const pr = priorityRank(a.task.fields.priority) - priorityRank(b.task.fields.priority);
      if (pr !== 0) return pr;
      return a.order - b.order;
    });
    const first = candidates[0];
    if (!first) return undefined;
    return this.taskFrom(first.app, first.task, first.file);
  }

  private taskFrom(app: AppConfig, t: MdTask, file: string): Task {
    return {
      pageId: `${app.name}/${t.key}`,
      key: t.key,
      url: pathToFileURL(file).href,
      title: t.title,
      app: app.name,
      priority: t.fields.priority,
      size: t.fields.size,
      acceptanceCriteria: t.acceptanceCriteria,
      body: t.body,
      githubIssue: t.fields.issue,
    };
  }

  async getTask(id: string): Promise<Task> {
    const { appName, key } = parseId(id);
    const app = this.apps.find((a) => a.name === appName);
    if (!app) throw new Error(`Unknown app in task id: ${appName}`);
    const data = this.readApp(app);
    if (!data) throw new Error(`No ${this.relPath} for app ${appName}`);
    const t = data.tasks.find((x) => x.key === key);
    if (!t) throw new Error(`No task ${key} in tasks.md`);
    return this.taskFrom(app, t, data.file);
  }

  async update(id: string, u: TaskUpdate): Promise<void> {
    const { appName, key } = parseId(id);
    const app = this.apps.find((a) => a.name === appName);
    if (!app) throw new Error(`Unknown app in task id: ${appName}`);
    const file = fileFor(app, this.relPath);
    let text = readFileSync(file, "utf8");
    if (u.status !== undefined) text = setField(text, key, "Status", u.status);
    if (u.branch !== undefined) text = setField(text, key, "Branch", u.branch);
    if (u.pr !== undefined) text = setField(text, key, "PR", u.pr);
    if (u.githubIssue !== undefined) text = setField(text, key, "Issue", u.githubIssue);
    if (u.blockedReason !== undefined) text = setField(text, key, "Blocked", u.blockedReason);
    if (u.touchLastRun) text = setField(text, key, "Last run", new Date().toISOString());
    // runLog ignored for markdown
    writeFileSync(file, text);
  }

  async appendSection(id: string, heading: string, body: string): Promise<void> {
    const { appName, key } = parseId(id);
    const app = this.apps.find((a) => a.name === appName);
    if (!app) throw new Error(`Unknown app in task id: ${appName}`);
    const file = fileFor(app, this.relPath);
    const text = appendToTask(readFileSync(file, "utf8"), key, heading, body);
    writeFileSync(file, text);
  }

  async comment(id: string, text: string): Promise<void> {
    await this.appendSection(id, "Note", text);
  }
}
