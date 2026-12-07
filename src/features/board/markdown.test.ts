import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MarkdownTaskSource, appendToTask, parseTasks, setField } from "./markdown.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempApp(tasks?: string) {
  const dir = mkdtempSync(join(tmpdir(), "ns-md-"));
  dirs.push(dir);
  if (tasks !== undefined) writeFileSync(join(dir, "tasks.md"), tasks);
  const app = { name: "Nota", repoPath: dir, githubRepo: "you/nota", baseBranch: "main", setupCommand: "", checks: [], createIssues: true, draftPullRequests: true, autoMerge: false };
  return { dir, app, src: new MarkdownTaskSource([app]) };
}

const SAMPLE = `# Tasks

## MD-1: Keyed task
Status: Ready
Priority: P1
Size: S

Brief for keyed.

### Acceptance criteria
- one
- two

### nightshift · Plan
old plan

## Unkeyed heading here
Priority: P2

Body only.

## MD-2: Backlog default
Status: Backlog

### Acceptance criteria
- x
`;

describe("parseTasks / setField / appendToTask", () => {
  it("parses keyed and unkeyed headings, defaults Backlog, splits acceptance, cuts nightshift", () => {
    const tasks = parseTasks(SAMPLE);
    expect(tasks).toHaveLength(3);
    expect(tasks[0]).toMatchObject({ key: "MD-1", title: "Keyed task", fields: { status: "Ready", priority: "P1", size: "S" } });
    expect(tasks[0]!.acceptanceCriteria).toBe("- one\n- two");
    expect(tasks[0]!.body).toContain("Brief for keyed");
    expect(tasks[0]!.body).not.toContain("nightshift");
    expect(tasks[0]!.body).not.toContain("Acceptance criteria");
    expect(tasks[1]!.key).toMatch(/^md-/);
    expect(tasks[1]!.fields.status).toBeUndefined();
    expect(tasks[2]!.fields.status).toBe("Backlog");
  });

  it("treats Fix: titles as unkeyed (not a KEY-n: prefix) and rejects duplicate keys", () => {
    const tasks = parseTasks(`## Fix: login\nStatus: Ready\n\n## Fix: logout\nStatus: Backlog\n`);
    expect(tasks).toHaveLength(2);
    expect(tasks[0]!.key).toMatch(/^md-/);
    expect(tasks[0]!.title).toBe("Fix: login");
    expect(tasks[1]!.key).toMatch(/^md-/);
    expect(tasks[1]!.title).toBe("Fix: logout");
    expect(tasks[0]!.key).not.toBe(tasks[1]!.key);
    expect(() => parseTasks(`## MD-1: One\nStatus: Ready\n\n## MD-1: Two\nStatus: Backlog\n`)).toThrow(/Duplicate task key/);
  });

  it("setField replaces, inserts and removes without touching other tasks", () => {
    const other = "## MD-2: Other\nStatus: Ready\n\nKeep me.\n";
    const text = `## MD-1: One\nStatus: Ready\nPriority: P1\n\nBody\n\n${other}`;
    const replaced = setField(text, "MD-1", "Status", "Planning");
    expect(replaced).toContain("Status: Planning");
    expect(replaced).toContain(other.trimEnd());
    const inserted = setField(replaced, "MD-1", "Branch", "feat/x");
    expect(inserted).toContain("Status: Planning");
    expect(inserted).toContain("Branch: feat/x");
    expect(inserted).toContain("Priority: P1");
    const removed = setField(inserted, "MD-1", "Priority", null);
    expect(removed).not.toContain("Priority:");
    expect(removed).toContain("Keep me.");
    expect(() => setField(text, "NOPE", "Status", "Ready")).toThrow(/No task NOPE/);
  });

  it("appendToTask inserts before the next ## heading", () => {
    const text = "## MD-1: One\nStatus: Ready\n\nBody\n\n## MD-2: Two\nStatus: Backlog\n";
    const out = appendToTask(text, "MD-1", "Plan", "do it");
    expect(out).toContain("### nightshift · Plan\n\ndo it");
    expect(out.indexOf("### nightshift · Plan")).toBeLessThan(out.indexOf("## MD-2"));
    expect(out).toContain("## MD-2: Two\nStatus: Backlog");
  });
});

describe("MarkdownTaskSource", () => {
  it("nextReady picks the P1 Ready task", async () => {
    const { src } = tempApp(`## MD-1: Low\nStatus: Ready\nPriority: P3\n\n## MD-2: High\nStatus: Ready\nPriority: P1\n\n## MD-3: Not\nStatus: Backlog\n`);
    const t = await src.nextReady(["Nota"]);
    expect(t?.key).toBe("MD-2");
  });

  it("update rewrites status/branch/blocked/last run", async () => {
    const { dir, src } = tempApp(`## MD-1: One\nStatus: Ready\nBlocked: old\n\nBody\n`);
    await src.update("Nota/MD-1", { status: "Planning", branch: "ns/md-1", blockedReason: null, touchLastRun: true });
    const text = readFileSync(join(dir, "tasks.md"), "utf8");
    expect(text).toContain("Status: Planning");
    expect(text).toContain("Branch: ns/md-1");
    expect(text).not.toContain("Blocked:");
    expect(text).toMatch(/Last run: \d{4}-/);
  });

  it("getTask after appendSection omits nightshift section from body", async () => {
    const { src } = tempApp(`## MD-1: One\nStatus: Ready\n\nBrief\n`);
    await src.appendSection("Nota/MD-1", "Plan", "the plan");
    const t = await src.getTask("Nota/MD-1");
    expect(t.body).toBe("Brief");
    expect(t.body).not.toContain("nightshift");
  });

  it("missing file → empty listTasks and ping throws", async () => {
    const { src } = tempApp();
    expect(await src.listTasks()).toEqual([]);
    await expect(src.ping()).rejects.toThrow(/No tasks\.md/);
  });
});
