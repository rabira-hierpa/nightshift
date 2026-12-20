/**
 * End-to-end run of one task against a real git repo, with fake `claude`, `cursor-agent`
 * and `gh` binaries on PATH and an in-memory task board.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parseConfig } from "../../shared/config.js";
import { LimitReachedError } from "../agents/limits.js";
import type { Task, TaskUpdate } from "../board/board.js";
import type { TaskSource } from "../board/source.js";
import { runTask } from "./pipeline.js";

const root = mkdtempSync(join(tmpdir(), "nightshift-test-"));
const bin = join(root, "bin");
const remote = join(root, "remote.git");
const repo = join(root, "app");
const oldPath = process.env.PATH;

function sh(cwd: string, cmd: string, args: string[]): string {
  return execFileSync(cmd, args, { cwd, encoding: "utf8" });
}

function script(name: string, body: string): void {
  const p = join(bin, name);
  writeFileSync(p, `#!/usr/bin/env node\n${body}`);
  chmodSync(p, 0o755);
}

beforeAll(() => {
  mkdirSync(bin, { recursive: true });
  // claude: plans or reviews depending on the prompt; FAKE_CLAUDE controls limits.
  script(
    "claude",
    `let input = "";
process.stdin.on("data", (c) => (input += c)).on("end", () => {
  const mode = process.env.FAKE_CLAUDE || "ok";
  const out = (o) => console.log(JSON.stringify(o));
  out({ type: "system", subtype: "init" });
  if (mode === "limit") { out({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1900000000 } }); setTimeout(() => {}, 60000); return; }
  if (mode === "overage") { out({ type: "rate_limit_event", rate_limit_info: { status: "allowed", isUsingOverage: true } }); setTimeout(() => {}, 60000); return; }
  out({ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.3, resetsAt: 1900000000 } });
  const isPlan = input.includes("You are the planner");
  const structured = isPlan
    ? { summary: "Add feature.txt", steps: [{ title: "Create file", details: "Write feature.txt", files: ["feature.txt"] }], testPlan: ["test -f feature.txt"], risks: [], outOfScope: ["README.md"] }
    : { verdict: process.env.FAKE_REVIEW || "approve", summary: "Looks right", issues: [] };
  if (!process.argv.includes("dontAsk") || !process.argv.includes("Edit,Write,NotebookEdit")) { out({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["not read-only"] }); process.exit(1); }
  out({ type: "result", subtype: "success", is_error: false, result: "done", structured_output: structured, total_cost_usd: 0.01, session_id: "s1" });
});`,
  );
  // cursor-agent: writes the feature, or prints Cursor's paywall error.
  script(
    "cursor-agent",
    `const fs = require("fs");
if (process.env.FAKE_CURSOR === "paywall") { console.error('{"code":"usage_limit_exceeded","message":"On-demand usage is required."}'); process.exit(1); }
fs.writeFileSync("feature.txt", "hello\\n");
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Created feature.txt" }));`,
  );
  script(
    "gh",
    `const a = process.argv.slice(2);
if (a[0] === "pr" && a[1] === "view") process.exit(1);
if (a[0] === "pr" && a[1] === "create") { console.log("https://github.com/acme/app/pull/7"); process.exit(0); }
if (a[0] === "issue" && a[1] === "create") { console.log("https://github.com/acme/app/issues/3"); process.exit(0); }
process.exit(1);`,
  );
  process.env.PATH = `${bin}:${oldPath}`;

  sh(root, "git", ["init", "--bare", "-b", "main", remote]);
  sh(root, "git", ["clone", remote, repo]);
  sh(repo, "git", ["config", "user.email", "t@example.com"]);
  sh(repo, "git", ["config", "user.name", "Test"]);
  writeFileSync(join(repo, "README.md"), "# app\n");
  sh(repo, "git", ["add", "."]);
  sh(repo, "git", ["commit", "-m", "init"]);
  sh(repo, "git", ["push", "origin", "main"]);
});

afterAll(() => {
  process.env.PATH = oldPath;
});

class FakeBoard {
  updates: TaskUpdate[] = [];
  sections: string[] = [];
  async update(_id: string, u: TaskUpdate): Promise<void> {
    this.updates.push(u);
  }
  async appendSection(_id: string, heading: string): Promise<void> {
    this.sections.push(heading);
  }
  async comment(): Promise<void> {}
  statuses(): string[] {
    return this.updates.flatMap((u) => (u.status ? [u.status] : []));
  }
}

let n = 0;
function makeTask(): Task {
  n += 1;
  return { pageId: `p${n}`, url: "", key: `NS-${n}`, title: `Add feature ${n}`, app: "App", acceptanceCriteria: "- feature.txt exists", body: "Add a file." };
}

const stateDir = join(root, "state");
const cfg = parseConfig({
  notion: { dataSourceId: "ds" },
  stateDir,
  maxFixRounds: 1,
  agents: { codex: { enabled: false } },
  apps: [{ name: "App", repoPath: repo, githubRepo: "acme/app", setupCommand: "", checks: ["test -f feature.txt"], createIssues: true }],
});
const app = cfg.apps[0]!;
const AGENTS = { plan: "claude", code: "cursor", review: "claude" } as const;

beforeEach(() => {
  delete process.env.FAKE_CLAUDE;
  delete process.env.FAKE_CURSOR;
  delete process.env.FAKE_REVIEW;
  for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.com" })) process.env[k] = v;
});

describe("runTask", () => {
  it("plans, codes, verifies, reviews, pushes and opens a PR", async () => {
    const board = new FakeBoard();
    const util: number[] = [];
    const task = makeTask();
    const out = await runTask({ cfg, agents: AGENTS, board: board as unknown as TaskSource, log: () => {}, onClaudeRateLimit: (i) => i.utilization !== undefined && util.push(i.utilization) }, task, app);

    expect(out.ok).toBe(true);
    expect(out.prUrl).toBe("https://github.com/acme/app/pull/7");
    expect(board.statuses()).toEqual(["Planning", "Coding", "Verifying", "In review"]);
    expect(board.updates.some((u) => u.githubIssue === "https://github.com/acme/app/issues/3")).toBe(true);
    expect(board.sections).toEqual(["Plan (Claude Code)", "Review (Claude Code)", "Result"]);
    expect(util).toContain(0.3);
    const branches = sh(remote, "git", ["branch", "--list"]);
    expect(branches).toContain(`nightshift/${task.key.toLowerCase()}-add-feature-${n}`);
    const log = sh(remote, "git", ["log", "--format=%s", `nightshift/${task.key.toLowerCase()}-add-feature-${n}`, "-1"]);
    expect(log.trim()).toBe(`${task.key}: Add feature ${n} (#3)`);
    expect(existsSync(join(stateDir, "plans", `${task.key}.json`))).toBe(true);
  });

  it("opens a draft and blocks the task when review keeps asking for changes", async () => {
    process.env.FAKE_REVIEW = "request_changes";
    const board = new FakeBoard();
    const out = await runTask({ cfg, agents: AGENTS, board: board as unknown as TaskSource, log: () => {}, onClaudeRateLimit: () => {} }, makeTask(), app);
    expect(out.ok).toBe(false);
    expect(board.statuses().at(-1)).toBe("Blocked");
  });

  it("still opens a PR when screenshot capture fails", async () => {
    const shotCfg = parseConfig({
      notion: { dataSourceId: "ds" },
      stateDir,
      maxFixRounds: 1,
      agents: { codex: { enabled: false } },
      apps: [
        {
          name: "App",
          repoPath: repo,
          githubRepo: "acme/app",
          setupCommand: "",
          checks: ["test -f feature.txt"],
          createIssues: true,
          screenshots: { startCommand: "true", urls: ["http://localhost:9/"], ui: true, browserCommand: join(root, "no-such-browser") },
        },
      ],
    });
    const board = new FakeBoard();
    const out = await runTask({ cfg: shotCfg, agents: AGENTS, board: board as unknown as TaskSource, log: () => {}, onClaudeRateLimit: () => {} }, makeTask(), shotCfg.apps[0]!);
    expect(out.prUrl).toBe("https://github.com/acme/app/pull/7");
    expect(board.updates.some((u) => u.runLog?.includes("Screenshots: capture failed"))).toBe(true);
  });

  it("stops with a window limit when Claude's 5-hour window is rejected", async () => {
    process.env.FAKE_CLAUDE = "limit";
    const err = await runTask({ cfg, agents: AGENTS, board: new FakeBoard() as unknown as TaskSource, log: () => {}, onClaudeRateLimit: () => {} }, makeTask(), app).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LimitReachedError);
    expect((err as LimitReachedError).hit.kind).toBe("window");
    expect((err as LimitReachedError).hit.resetsAt?.getTime()).toBe(1_900_000_000_000);
  });

  it("stops immediately if Claude starts using paid overage", async () => {
    process.env.FAKE_CLAUDE = "overage";
    const err = await runTask({ cfg, agents: AGENTS, board: new FakeBoard() as unknown as TaskSource, log: () => {}, onClaudeRateLimit: () => {} }, makeTask(), app).catch((e: unknown) => e);
    expect((err as LimitReachedError).hit.kind).toBe("overage");
  });

  it("stops on Cursor's paywall and resumes from the saved plan next time", async () => {
    process.env.FAKE_CURSOR = "paywall";
    const task = makeTask();
    const board = new FakeBoard();
    const err = await runTask({ cfg, agents: AGENTS, board: board as unknown as TaskSource, log: () => {}, onClaudeRateLimit: () => {} }, task, app).catch((e: unknown) => e);
    expect((err as LimitReachedError).hit).toMatchObject({ tool: "cursor", kind: "paywall" });

    delete process.env.FAKE_CURSOR;
    const again = new FakeBoard();
    const out = await runTask({ cfg, agents: AGENTS, board: again as unknown as TaskSource, log: () => {}, onClaudeRateLimit: () => {} }, task, app);
    expect(out.ok).toBe(true);
    expect(again.sections[0]).toBe("Review (Claude Code)"); // no second plan
    expect(JSON.parse(readFileSync(join(stateDir, "plans", `${task.key}.json`), "utf8")).summary).toBe("Add feature.txt");
  });
});
