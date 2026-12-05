import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { Client, isFullPage, isFullBlock, type BlockObjectRequest, type PageObjectResponse } from "@notionhq/client";

export type TaskStatus = "Backlog" | "Ready" | "Planning" | "Coding" | "Verifying" | "Blocked" | "In review" | "Done";

export const PRIORITIES = ["P1", "P2", "P3"] as const;
export const SIZES = ["S", "M", "L"] as const;

export interface NewTask {
  title: string;
  app: string;
  priority: "P1" | "P2" | "P3";
  size: "S" | "M" | "L";
  acceptanceCriteria: string;
  body?: string;
  status?: TaskStatus;
}

export interface Task {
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
  /** Page IDs from the "Depends on" relation: tasks that must be Done (merged) before this one starts. */
  dependsOn?: string[];
}

export type PageIcon = { type: "emoji"; emoji: string } | { type: "external"; url: string } | { type: "file_upload"; id: string };

const RICH_TEXT_LIMIT = 1900;

type Props = PageObjectResponse["properties"];

function plain(props: Props, name: string): string {
  const p = props[name];
  if (!p) return "";
  switch (p.type) {
    case "title":
      return p.title.map((t) => t.plain_text).join("");
    case "rich_text":
      return p.rich_text.map((t) => t.plain_text).join("");
    case "select":
      return p.select?.name ?? "";
    case "url":
      return p.url ?? "";
    case "unique_id":
      return p.unique_id.number === null ? "" : `${p.unique_id.prefix ? `${p.unique_id.prefix}-` : ""}${p.unique_id.number}`;
    default:
      return "";
  }
}

function richText(text: string): { type: "text"; text: { content: string } }[] {
  const chunks: { type: "text"; text: { content: string } }[] = [];
  for (let i = 0; i < text.length; i += RICH_TEXT_LIMIT) chunks.push({ type: "text", text: { content: text.slice(i, i + RICH_TEXT_LIMIT) } });
  return chunks.slice(0, 100);
}

export function newTaskProperties(t: NewTask): Record<string, unknown> {
  return {
    Task: { title: richText(t.title) },
    Status: { status: { name: t.status ?? "Ready" } },
    App: { select: { name: t.app } },
    Priority: { select: { name: t.priority } },
    Size: { select: { name: t.size } },
    "Acceptance criteria": { rich_text: richText(t.acceptanceCriteria) },
  };
}

export class TaskBoard {
  private readonly client: Client;

  constructor(
    token: string,
    private readonly dataSourceId: string,
  ) {
    this.client = new Client({ auth: token });
  }

  async ping(): Promise<string> {
    const ds = await this.client.dataSources.retrieve({ data_source_id: this.dataSourceId });
    return "title" in ds ? ds.title.map((t) => t.plain_text).join("") : this.dataSourceId;
  }

  /** One task with its brief (acceptance criteria and page text). */
  async getTask(pageId: string): Promise<Task> {
    const page = await this.client.pages.retrieve({ page_id: pageId });
    if (!isFullPage(page)) throw new Error(`Notion page ${pageId} not readable`);
    return this.toTask(page);
  }

  /** Highest-priority Ready task for one of the given apps, oldest first within a priority. */
  async nextReady(appNames: string[]): Promise<Task | undefined> {
    const res = await this.client.dataSources.query({
      data_source_id: this.dataSourceId,
      filter: {
        and: [{ property: "Status", status: { equals: "Ready" } }, { or: appNames.map((name) => ({ property: "App", select: { equals: name } })) }],
      },
      sorts: [
        { property: "Priority", direction: "ascending" },
        { timestamp: "created_time", direction: "ascending" },
      ],
      page_size: 10,
    });
    const page = res.results.find((r): r is PageObjectResponse => r.object === "page" && isFullPage(r));
    return page ? this.toTask(page) : undefined;
  }

  /** Every task on the board, newest first: the dashboard's task table. */
  async listTasks(): Promise<TaskSummary[]> {
    const tasks: TaskSummary[] = [];
    let cursor: string | undefined;
    do {
      const res = await this.client.dataSources.query({
        data_source_id: this.dataSourceId,
        start_cursor: cursor,
        page_size: 100,
        sorts: [{ timestamp: "last_edited_time", direction: "descending" }],
      });
      for (const r of res.results) {
        if (r.object !== "page" || !isFullPage(r)) continue;
        const p = r.properties;
        const status = p.Status?.type === "status" ? (p.Status.status?.name ?? "None") : "None";
        const lastRun = p["Last run"]?.type === "date" ? (p["Last run"].date?.start ?? undefined) : undefined;
        tasks.push({
          pageId: r.id,
          size: plain(p, "Size") || undefined,
          createdAt: r.created_time,
          updatedAt: r.last_edited_time,
          key: plain(p, "ID") || r.id.slice(0, 8),
          title: plain(p, "Task"),
          app: plain(p, "App"),
          status,
          priority: plain(p, "Priority") || undefined,
          pr: plain(p, "PR") || undefined,
          blockedReason: plain(p, "Blocked reason") || undefined,
          lastRun,
          url: r.url,
          dependsOn: p["Depends on"]?.type === "relation" ? p["Depends on"].relation.map((x) => x.id) : undefined,
        });
      }
      cursor = res.has_more ? (res.next_cursor ?? undefined) : undefined;
    } while (cursor);
    return tasks;
  }

  async countByStatus(): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const t of await this.listTasks()) counts[t.status] = (counts[t.status] ?? 0) + 1;
    return counts;
  }

  async createTask(t: NewTask): Promise<{ pageId: string; url: string; key: string }> {
    const children: BlockObjectRequest[] = [];
    if (t.body) {
      for (const para of t.body.split(/\n{2,}/)) {
        if (para.trim()) children.push({ object: "block", type: "paragraph", paragraph: { rich_text: richText(para) } });
      }
    }
    const page = await this.client.pages.create({
      parent: { type: "data_source_id", data_source_id: this.dataSourceId },
      properties: newTaskProperties(t) as Parameters<Client["pages"]["create"]>[0]["properties"],
      children: children.slice(0, 100),
    });
    const pageId = page.id;
    if (isFullPage(page)) {
      return { pageId, url: page.url, key: plain(page.properties, "ID") || pageId.slice(0, 8) };
    }
    return { pageId, url: "", key: pageId.slice(0, 8) };
  }

  private async toTask(page: PageObjectResponse): Promise<Task> {
    const p = page.properties;
    return {
      pageId: page.id,
      url: page.url,
      key: plain(p, "ID") || page.id.slice(0, 8),
      title: plain(p, "Task"),
      app: plain(p, "App"),
      priority: plain(p, "Priority") || undefined,
      size: plain(p, "Size") || undefined,
      acceptanceCriteria: plain(p, "Acceptance criteria"),
      githubIssue: plain(p, "GitHub issue") || undefined,
      body: await this.pageText(page.id),
    };
  }

  /** The task page's own text (not child pages), for the agents' brief. */
  async pageText(pageId: string): Promise<string> {
    const lines: string[] = [];
    let cursor: string | undefined;
    do {
      const res = await this.client.blocks.children.list({ block_id: pageId, start_cursor: cursor, page_size: 100 });
      for (const block of res.results) {
        if (!isFullBlock(block)) continue;
        const text = (rt: { plain_text: string }[]): string => rt.map((t) => t.plain_text).join("");
        switch (block.type) {
          case "paragraph":
            lines.push(text(block.paragraph.rich_text));
            break;
          case "heading_1":
            lines.push(`# ${text(block.heading_1.rich_text)}`);
            break;
          case "heading_2":
            lines.push(`## ${text(block.heading_2.rich_text)}`);
            break;
          case "heading_3":
            lines.push(`### ${text(block.heading_3.rich_text)}`);
            break;
          case "bulleted_list_item":
            lines.push(`- ${text(block.bulleted_list_item.rich_text)}`);
            break;
          case "numbered_list_item":
            lines.push(`1. ${text(block.numbered_list_item.rich_text)}`);
            break;
          case "to_do":
            lines.push(`- [${block.to_do.checked ? "x" : " "}] ${text(block.to_do.rich_text)}`);
            break;
          case "quote":
            lines.push(`> ${text(block.quote.rich_text)}`);
            break;
          case "code":
            lines.push("```", text(block.code.rich_text), "```");
            break;
          default:
            break;
        }
      }
      cursor = res.has_more ? (res.next_cursor ?? undefined) : undefined;
    } while (cursor);
    // Stop before sections nightshift itself appends, so a re-run doesn't read its own old plan.
    const cut = lines.findIndex((l) => l.startsWith("## nightshift"));
    return (cut >= 0 ? lines.slice(0, cut) : lines).join("\n").trim();
  }

  async update(pageId: string, u: TaskUpdate): Promise<void> {
    const properties: Record<string, unknown> = {};
    if (u.status) properties.Status = { status: { name: u.status } };
    if (u.branch !== undefined) properties.Branch = { rich_text: richText(u.branch) };
    if (u.pr !== undefined) properties.PR = { url: u.pr };
    if (u.githubIssue !== undefined) properties["GitHub issue"] = { url: u.githubIssue };
    if (u.blockedReason !== undefined) properties["Blocked reason"] = { rich_text: u.blockedReason ? richText(u.blockedReason) : [] };
    if (u.runLog !== undefined) properties["Run log"] = { rich_text: richText(u.runLog) };
    if (u.touchLastRun) properties["Last run"] = { date: { start: new Date().toISOString() } };
    await this.client.pages.update({ page_id: pageId, properties: properties as Parameters<Client["pages"]["update"]>[0]["properties"] });
  }

  /** Appends a "nightshift · …" section to the task page (plans, reviews, run summaries). */
  async appendSection(pageId: string, heading: string, body: string): Promise<void> {
    const children: BlockObjectRequest[] = [{ object: "block", type: "heading_2", heading_2: { rich_text: richText(`nightshift · ${heading}`) } }];
    for (const para of body.split(/\n{2,}/)) {
      if (para.trim()) children.push({ object: "block", type: "paragraph", paragraph: { rich_text: richText(para) } });
    }
    for (let i = 0; i < children.length; i += 100) {
      await this.client.blocks.children.append({ block_id: pageId, children: children.slice(i, i + 100) });
    }
  }

  async setIcon(pageId: string, icon: PageIcon): Promise<void> {
    const body =
      icon.type === "emoji"
        ? { type: "emoji" as const, emoji: icon.emoji }
        : icon.type === "external"
          ? { type: "external" as const, external: { url: icon.url } }
          : { type: "file_upload" as const, file_upload: { id: icon.id } };
    await this.client.pages.update({ page_id: pageId, icon: body as Parameters<Client["pages"]["update"]>[0]["icon"] });
  }

  /** Uploads a local file to Notion and returns its file upload id. */
  async uploadFile(path: string): Promise<string> {
    const filename = basename(path);
    const ext = extname(path).slice(1).toLowerCase();
    const contentType = ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml" } as Record<string, string>)[ext] ?? "application/octet-stream";
    const created = await this.client.fileUploads.create({ mode: "single_part", filename, content_type: contentType });
    await this.client.fileUploads.send({ file_upload_id: created.id, file: { filename, data: new Blob([readFileSync(path)], { type: contentType }) } });
    return created.id;
  }

  /** Makes sure the board's App field offers every configured app (adding an app in settings). */
  async ensureAppOptions(names: string[]): Promise<string[]> {
    const ds = await this.client.dataSources.retrieve({ data_source_id: this.dataSourceId });
    const app = "properties" in ds ? ds.properties.App : undefined;
    if (!app || app.type !== "select") return [];
    const have = new Set(app.select.options.map((o) => o.name));
    const missing = names.filter((n) => !have.has(n));
    if (!missing.length) return [];
    const options = [...app.select.options.map((o) => ({ id: o.id })), ...missing.map((name) => ({ name }))];
    await this.client.dataSources.update({ data_source_id: this.dataSourceId, properties: { App: { select: { options } } } as Parameters<Client["dataSources"]["update"]>[0]["properties"] });
    return missing;
  }

  async comment(pageId: string, text: string): Promise<void> {
    await this.client.comments.create({ parent: { page_id: pageId }, rich_text: richText(text) });
  }
}
