/**
 * TaskSource backed by GitHub Issues. Status is carried by `nightshift:<status>` labels
 * (e.g. nightshift:ready). Priority/size use optional P1/P2/P3 and size:S|M|L labels.
 * Plan/review/result text and the PR link are posted as issue comments.
 *
 * Blocked reasons are also comments (`nightshift · Blocked: …`). Each status→Blocked
 * update appends another comment; `blockedFromComments` reads the latest. Clearing
 * blockedReason (null) is a no-op — the old comment stays, but is only shown while
 * the issue is labelled nightshift:blocked.
 */
import type { AppConfig } from "../../shared/config.js";
import { TransientNetworkError, runWithNetworkRetry } from "../../shared/network.js";
import { tail } from "../../shared/proc.js";
import { slugify } from "../git/git.js";
import { countTasksByStatus, TASK_STATUSES, type Task, type TaskSource, type TaskStatus, type TaskSummary, type TaskUpdate } from "./source.js";

export const LABEL_PREFIX = "nightshift:";

const ISSUE_JSON = "number,title,body,labels,url,createdAt,updatedAt,comments";

const LABEL_COLORS: Record<TaskStatus, string> = {
  Backlog: "95a5a6",
  Ready: "2ecc71",
  Planning: "3498db",
  Coding: "9b59b6",
  Verifying: "f39c12",
  Blocked: "e74c3c",
  "In review": "1abc9c",
  Done: "27ae60",
};

export type GhRunner = (args: string[]) => Promise<string>;

export async function runGh(args: string[]): Promise<string> {
  const res = await runWithNetworkRetry("gh", args, { cwd: process.cwd(), timeoutMs: 60_000 });
  if (res.code !== 0) {
    const msg = `gh ${args.slice(0, 2).join(" ")} failed: ${tail(res.stderr || res.stdout, 800)}`;
    throw res.transient ? new TransientNetworkError(msg) : new Error(msg);
  }
  return res.stdout.trim();
}

export function statusLabel(s: TaskStatus): string {
  return LABEL_PREFIX + s.toLowerCase().replace(/ /g, "-");
}

export function statusFromLabels(names: string[]): TaskStatus | undefined {
  for (const name of names) {
    const lower = name.toLowerCase();
    for (const s of TASK_STATUSES) {
      if (statusLabel(s) === lower) return s;
    }
  }
  return undefined;
}

export function priorityFromLabels(names: string[]): string | undefined {
  for (const name of names) {
    const m = /^(?:priority:)?(P\d)$/i.exec(name);
    if (m) return m[1]!.toUpperCase();
  }
  return undefined;
}

export function sizeFromLabels(names: string[]): string | undefined {
  for (const name of names) {
    const m = /^size:(S|M|L)$/i.exec(name);
    if (m) return m[1]!.toUpperCase();
  }
  return undefined;
}

export function prFromComments(comments: { body: string }[]): string | undefined {
  let found: string | undefined;
  for (const c of comments) {
    const m = /nightshift · PR: (https:\/\/github\.com\/\S+\/pull\/\d+)/.exec(c.body ?? "");
    if (m) found = m[1];
  }
  return found;
}

export function blockedFromComments(comments: { body: string }[]): string | undefined {
  let found: string | undefined;
  for (const c of comments) {
    for (const line of (c.body ?? "").split("\n")) {
      const i = line.indexOf("nightshift · Blocked: ");
      if (i >= 0) found = line.slice(i + "nightshift · Blocked: ".length).trim();
    }
  }
  return found;
}

export function splitAcceptance(body: string): { acceptanceCriteria: string; body: string } {
  const lines = body.split("\n");
  const headingRe = /^(#{1,6})\s+acceptance criteria\s*$/i;
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = headingRe.exec(lines[i]!);
    if (m) {
      start = i;
      level = m[1]!.length;
      break;
    }
  }
  if (start < 0) return { acceptanceCriteria: "", body: body.trim() };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#{1,6})\s+/.exec(lines[i]!);
    if (m && m[1]!.length <= level) {
      end = i;
      break;
    }
  }
  const acceptanceCriteria = lines.slice(start + 1, end).join("\n").trim();
  const rest = [...lines.slice(0, start), ...lines.slice(end)].join("\n").trim();
  return { acceptanceCriteria, body: rest };
}

export async function ensureStatusLabels(repo: string, gh: GhRunner = runGh): Promise<void> {
  for (const s of TASK_STATUSES) {
    await gh(["label", "create", statusLabel(s), "--repo", repo, "--force", "--color", LABEL_COLORS[s], "--description", "nightshift status"]);
  }
}

interface GhLabel {
  name: string;
}

interface GhComment {
  body: string;
}

interface GhIssue {
  number: number;
  title: string;
  body?: string | null;
  labels: GhLabel[];
  url: string;
  createdAt: string;
  updatedAt: string;
  comments?: GhComment[];
}

function labelNames(issue: GhIssue): string[] {
  return (issue.labels ?? []).map((l) => l.name);
}

function idFor(issue: GhIssue, app: AppConfig): { pageId: string; key: string } {
  const repoName = app.githubRepo.split("/")[1]!;
  return {
    pageId: `${app.githubRepo}#${issue.number}`,
    key: `${slugify(repoName, 20)}-${issue.number}`,
  };
}

function priorityRank(p?: string): number {
  if (!p) return 999;
  const m = /^P(\d+)$/i.exec(p);
  return m ? Number(m[1]) : 999;
}

export class GitHubTaskSource implements TaskSource {
  private readonly labelled = new Set<string>();

  constructor(
    private readonly apps: AppConfig[],
    private readonly gh: GhRunner = runGh,
  ) {}

  private parseId(id: string): { repo: string; number: number; app: AppConfig } {
    const i = id.lastIndexOf("#");
    if (i < 0) throw new Error(`Not a GitHub task id: ${id}`);
    const repo = id.slice(0, i);
    const number = Number(id.slice(i + 1));
    if (!Number.isFinite(number)) throw new Error(`Not a GitHub task id: ${id}`);
    const app = this.apps.find((a) => a.githubRepo === repo);
    if (!app) throw new Error(`Unknown GitHub repo in task id: ${repo}`);
    return { repo, number, app };
  }

  private async ensureLabels(repo: string): Promise<void> {
    if (this.labelled.has(repo)) return;
    await ensureStatusLabels(repo, this.gh);
    this.labelled.add(repo);
  }

  private toSummary(issue: GhIssue, app: AppConfig): TaskSummary | undefined {
    const names = labelNames(issue);
    const status = statusFromLabels(names);
    if (!status) return undefined;
    const comments = issue.comments ?? [];
    const { pageId, key } = idFor(issue, app);
    return {
      pageId,
      key,
      title: issue.title,
      app: app.name,
      status,
      priority: priorityFromLabels(names),
      size: sizeFromLabels(names),
      pr: prFromComments(comments),
      blockedReason: status === "Blocked" ? blockedFromComments(comments) : undefined,
      lastRun: issue.updatedAt,
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      url: issue.url,
    };
  }

  private toTask(issue: GhIssue, app: AppConfig): Task {
    const names = labelNames(issue);
    const split = splitAcceptance(issue.body ?? "");
    const { pageId, key } = idFor(issue, app);
    return {
      pageId,
      key,
      url: issue.url,
      title: issue.title,
      app: app.name,
      priority: priorityFromLabels(names),
      size: sizeFromLabels(names),
      acceptanceCriteria: split.acceptanceCriteria,
      body: split.body,
      githubIssue: issue.url,
    };
  }

  async ping(): Promise<string> {
    const names: string[] = [];
    for (const app of this.apps) {
      names.push(await this.gh(["repo", "view", app.githubRepo, "--json", "nameWithOwner", "--jq", ".nameWithOwner"]));
    }
    return `GitHub Issues in ${names.join(", ")}`;
  }

  async listTasks(): Promise<TaskSummary[]> {
    const out: TaskSummary[] = [];
    for (const app of this.apps) {
      const raw = await this.gh(["issue", "list", "--repo", app.githubRepo, "--state", "all", "--limit", "300", "--json", ISSUE_JSON]);
      const issues = JSON.parse(raw || "[]") as GhIssue[];
      for (const issue of issues) {
        const s = this.toSummary(issue, app);
        if (s) out.push(s);
      }
    }
    return out;
  }

  async countByStatus(): Promise<Record<string, number>> {
    return countTasksByStatus(this);
  }

  async nextReady(appNames: string[]): Promise<Task | undefined> {
    const wanted = new Set(appNames);
    const candidates: { issue: GhIssue; app: AppConfig }[] = [];
    for (const app of this.apps) {
      if (!wanted.has(app.name)) continue;
      const raw = await this.gh(["issue", "list", "--repo", app.githubRepo, "--state", "open", "--label", statusLabel("Ready"), "--limit", "50", "--json", ISSUE_JSON]);
      for (const issue of JSON.parse(raw || "[]") as GhIssue[]) candidates.push({ issue, app });
    }
    candidates.sort((a, b) => {
      const pr = priorityRank(priorityFromLabels(labelNames(a.issue))) - priorityRank(priorityFromLabels(labelNames(b.issue)));
      if (pr !== 0) return pr;
      return a.issue.createdAt.localeCompare(b.issue.createdAt);
    });
    const first = candidates[0];
    return first ? this.toTask(first.issue, first.app) : undefined;
  }

  async getTask(id: string): Promise<Task> {
    const { repo, number, app } = this.parseId(id);
    const raw = await this.gh(["issue", "view", String(number), "--repo", repo, "--json", ISSUE_JSON]);
    return this.toTask(JSON.parse(raw) as GhIssue, app);
  }

  async update(id: string, u: TaskUpdate): Promise<void> {
    const { repo, number } = this.parseId(id);
    // branch, githubIssue, runLog, touchLastRun, and blockedReason null are no-ops on GitHub Issues
    // (status/PR/blocked text live in labels and comments; there is nowhere else to store them).
    if (u.status) {
      await this.ensureLabels(repo);
      const raw = await this.gh(["issue", "view", String(number), "--repo", repo, "--json", "labels"]);
      const current = (JSON.parse(raw) as { labels: GhLabel[] }).labels ?? [];
      const toRemove = current.map((l) => l.name).filter((n) => statusFromLabels([n]) !== undefined && statusFromLabels([n]) !== u.status);
      const args = ["issue", "edit", String(number), "--repo", repo, "--add-label", statusLabel(u.status)];
      if (toRemove.length) args.push("--remove-label", toRemove.join(","));
      await this.gh(args);
    }
    if (u.pr) await this.comment(id, `nightshift · PR: ${u.pr}`);
    if (u.blockedReason) await this.comment(id, `nightshift · Blocked: ${u.blockedReason}`);
  }

  async appendSection(id: string, heading: string, body: string): Promise<void> {
    const { repo, number } = this.parseId(id);
    await this.gh(["issue", "comment", String(number), "--repo", repo, "--body", `### nightshift · ${heading}\n\n${body}`]);
  }

  async comment(id: string, text: string): Promise<void> {
    const { repo, number } = this.parseId(id);
    await this.gh(["issue", "comment", String(number), "--repo", repo, "--body", text]);
  }
}
