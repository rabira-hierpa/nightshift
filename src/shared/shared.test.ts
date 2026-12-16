import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configDir, defaultConfigPath, isInstalledPackage, migrateConfig, packageRoot, packageVersion, parseConfig } from "./config.js";
import { appleScriptString } from "./notify.js";
import { agentEnv, findOnPath, runShell } from "./proc.js";
import { clearNetworkRetries, emptyState, noteNetworkFailure, recordFollowUp } from "./state.js";

const cfg = parseConfig({
  notion: { dataSourceId: "ds" },
  apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app" }],
});

describe("config", () => {
  it("fills defaults and expands ~", () => {
    expect(cfg.window.hours).toBe(5);
    expect(cfg.window.weeklyMaxUtilization).toBe(0.8);
    expect(cfg.agents.cursor.args).toContain("-p");
    expect(cfg.agents.codex.enabled).toBe(true);
    expect(cfg.agents.codex.command).toBe("codex");
    expect(cfg.agents.codex.args).toContain("exec");
    expect(cfg.agents.local.enabled).toBe(false);
    expect(cfg.roles.plan).toEqual(["claude", "cursor", "codex", "local"]);
    expect(cfg.roles.code[0]).toBe("cursor");
    expect(cfg.apps[0]!.repoPath.startsWith("~")).toBe(false);
    expect(cfg.maxFollowUpRounds).toBe(3);
  });

  it("rejects weeklyMaxUtilization above 1", () => {
    expect(() =>
      parseConfig({
        notion: { dataSourceId: "ds" },
        window: { weeklyMaxUtilization: 1.1 },
        apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app" }],
      }),
    ).toThrow();
  });

  it("migrates the old claude/cursor model settings", () => {
    const raw = migrateConfig({ notion: { dataSourceId: "ds" }, claude: { planModel: "opus", reviewModel: "sonnet", timeoutMinutes: 20 }, cursor: { model: "auto" }, notify: { macos: false }, apps: [] }) as Record<string, any>;
    expect(raw.claude).toBeUndefined();
    expect(raw.cursor).toBeUndefined();
    expect(raw.agents.claude.models).toEqual({ plan: "opus", review: "sonnet" });
    expect(raw.agents.claude.timeoutMinutes).toBe(20);
    expect(raw.agents.cursor.models).toEqual({ code: "auto" });
    expect(raw.notify).toEqual({ desktop: false });
  });

  it("defaults source to notion when unset; github needs no notion; notion without block fails", () => {
    expect(cfg.source.type).toBe("notion");
    const gh = parseConfig({
      source: { type: "github" },
      apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-org/my-app" }],
    });
    expect(gh.source.type).toBe("github");
    expect(gh.notion).toBeUndefined();
    expect(() =>
      parseConfig({
        source: { type: "notion" },
        apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-org/my-app" }],
      }),
    ).toThrow();
  });

  it("fills screenshot defaults and rejects empty urls", () => {
    const parsed = parseConfig({
      notion: { dataSourceId: "ds" },
      apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app", screenshots: { startCommand: "npm run dev", urls: ["http://localhost:4173/"] } }],
    });
    expect(parsed.apps[0]!.screenshots!.viewports).toEqual([{ width: 1280, height: 800 }]);
    expect(parsed.apps[0]!.screenshots!.diffThreshold).toBe(0.001);
    expect(parsed.apps[0]!.screenshots!.ui).toBe(false);
    expect(() =>
      parseConfig({
        notion: { dataSourceId: "ds" },
        apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app", screenshots: { startCommand: "npm run dev", urls: [] } }],
      }),
    ).toThrow();
  });

  it("defaults autoMerge to false, keeps true when set, rejects non-boolean", () => {
    expect(cfg.apps[0]!.autoMerge).toBe(false);
    const on = parseConfig({
      notion: { dataSourceId: "ds" },
      apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app", autoMerge: true }],
    });
    expect(on.apps[0]!.autoMerge).toBe(true);
    expect(() =>
      parseConfig({
        notion: { dataSourceId: "ds" },
        apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app", autoMerge: "yes" }],
      }),
    ).toThrow();
  });

  it("packageVersion reads nightshift's package.json", () => {
    const expected = (JSON.parse(readFileSync(join(packageRoot(), "package.json"), "utf8")) as { version: string }).version;
    expect(packageVersion()).toBe(expected);
    expect(packageVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("packageVersion(dir)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ns-pkg-ver-"));
    writeFileSync(join(dir, "package.json"), '{"version":"9.8.7"}\n');
    expect(packageVersion(dir)).toBe("9.8.7");
  });

  it("isInstalledPackage detects node_modules installs", () => {
    expect(isInstalledPackage("/Users/me/.npm/_npx/abc/node_modules/nightshift")).toBe(true);
    expect(isInstalledPackage("/usr/local/lib/node_modules/@rabira-hierpa/nightshift")).toBe(true);
    expect(isInstalledPackage("C:\\Users\\me\\AppData\\npm-cache\\_npx\\x\\node_modules\\nightshift")).toBe(true);
    expect(isInstalledPackage("/Users/me/code/nightshift")).toBe(false);
  });

  it("configDir uses ~/.nightshift for installs and the root for clones", () => {
    expect(configDir("/x/.npm/_npx/a/node_modules/nightshift", "/home/me")).toBe(join("/home/me", ".nightshift"));
    expect(configDir("/code/nightshift", "/home/me")).toBe("/code/nightshift");
  });

  it("defaultConfigPath honors NIGHTSHIFT_CONFIG", () => {
    const prev = process.env.NIGHTSHIFT_CONFIG;
    const custom = join(mkdtempSync(join(tmpdir(), "ns-custom-")), "custom-nightshift.config.json");
    writeFileSync(custom, "{}\n");
    process.env.NIGHTSHIFT_CONFIG = custom;
    try {
      expect(defaultConfigPath()).toBe(custom);
    } finally {
      if (prev === undefined) delete process.env.NIGHTSHIFT_CONFIG;
      else process.env.NIGHTSHIFT_CONFIG = prev;
    }
  });

  it("honors a scheduled-job-style NIGHTSHIFT_CONFIG outside HOME and cwd", () => {
    const prevConfig = process.env.NIGHTSHIFT_CONFIG;
    const prevHome = process.env.HOME;
    const home = mkdtempSync(join(tmpdir(), "ns-home-"));
    const jobDir = mkdtempSync(join(tmpdir(), "ns-job-"));
    const scheduled = join(jobDir, "nightshift.config.json");
    writeFileSync(scheduled, "{}\n");
    process.env.HOME = home;
    process.env.NIGHTSHIFT_CONFIG = scheduled;
    try {
      expect(defaultConfigPath()).toBe(scheduled);
    } finally {
      if (prevConfig === undefined) delete process.env.NIGHTSHIFT_CONFIG;
      else process.env.NIGHTSHIFT_CONFIG = prevConfig;
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
  });

  it("honors NIGHTSHIFT_CONFIG when that file is under the current HOME", () => {
    const prevConfig = process.env.NIGHTSHIFT_CONFIG;
    const prevHome = process.env.HOME;
    const home = mkdtempSync(join(tmpdir(), "ns-home-"));
    const own = join(home, "nightshift.config.json");
    writeFileSync(own, "{}\n");
    process.env.HOME = home;
    process.env.NIGHTSHIFT_CONFIG = own;
    try {
      expect(defaultConfigPath()).toBe(own);
    } finally {
      if (prevConfig === undefined) delete process.env.NIGHTSHIFT_CONFIG;
      else process.env.NIGHTSHIFT_CONFIG = prevConfig;
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
  });
});

describe("helpers", () => {
  it("strips pay-per-token credentials from agent environments", () => {
    const env = agentEnv("claude", { ANTHROPIC_API_KEY: "sk", PATH: "/bin" });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.PATH).toBe("/bin");
    expect(env.NIGHTSHIFT).toBe("1");
  });

  it("finds programs on a given PATH", () => {
    expect(findOnPath("sh", "/bin:/usr/bin")).toMatch(/\/sh$/);
    expect(findOnPath("surely-not-a-program-xyz", "/bin")).toBeUndefined();
  });

  it("escapes AppleScript strings", () => {
    expect(appleScriptString('say "hi" \\ bye')).toBe('"say \\"hi\\" \\\\ bye"');
  });
});

describe("runShell", () => {
  it("keeps the caller's PATH (no login-profile reordering)", async () => {
    const PATH = "/usr/bin:/bin";
    const res = await runShell('printf %s "$PATH"', { cwd: process.cwd(), env: { HOME: process.env.HOME, PATH } });
    expect(res.stdout).toBe(PATH);
  });

  it("keeps PATH when bash would read .bashrc for a socket stdin", async () => {
    if (process.platform === "win32") return;
    const prev = process.env.SHELL;
    const home = mkdtempSync(join(tmpdir(), "ns-bashrc-"));
    writeFileSync(join(home, ".bashrc"), 'export PATH="/tmp/nightshift-bashrc-leak:$PATH"\n');
    process.env.SHELL = "/bin/bash";
    const PATH = "/usr/bin:/bin";
    try {
      const results = await Promise.all(
        Array.from({ length: 24 }, () => runShell('printf %s "$PATH"', { cwd: process.cwd(), env: { HOME: home, PATH } })),
      );
      for (const res of results) expect(res.stdout).toBe(PATH);
    } finally {
      if (prev === undefined) delete process.env.SHELL;
      else process.env.SHELL = prev;
    }
  });
});

describe("noteNetworkFailure / clearNetworkRetries", () => {
  it("requeues attempts 1..3 then clears at attempt 4", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    let s = emptyState(now);
    for (let n = 1; n <= 3; n++) {
      const r = noteNetworkFailure(s, "page-a", 3);
      expect(r.requeue).toBe(true);
      expect(r.attempt).toBe(n);
      expect(r.state.networkRetries?.["page-a"]).toBe(n);
      s = r.state;
    }
    const capped = noteNetworkFailure(s, "page-a", 3);
    expect(capped.requeue).toBe(false);
    expect(capped.attempt).toBe(4);
    expect(capped.state.networkRetries?.["page-a"]).toBeUndefined();
  });

  it("clearNetworkRetries removes the key and returns the same object when absent", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const base = emptyState(now);
    expect(clearNetworkRetries(base, "missing")).toBe(base);
    const withRetry = { ...base, networkRetries: { "page-a": 2, "page-b": 1 } };
    const cleared = clearNetworkRetries(withRetry, "page-a");
    expect(cleared.networkRetries).toEqual({ "page-b": 1 });
    expect(cleared).not.toBe(withRetry);
  });
});

describe("recordFollowUp", () => {
  it("creates, increments, de-duplicates handled ids and keeps or updates ciSha", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const base = emptyState(now);
    const first = recordFollowUp(base, "page-a", { commentIds: ["c1", "c2"], ciSha: "abc" });
    expect(first.followUps?.["page-a"]).toEqual({ rounds: 1, handled: ["c1", "c2"], ciSha: "abc", conflictSha: undefined });
    expect(base.followUps).toBeUndefined();

    const second = recordFollowUp(first, "page-a", { commentIds: ["c2", "c3"] });
    expect(second.followUps?.["page-a"]).toEqual({ rounds: 2, handled: ["c1", "c2", "c3"], ciSha: "abc", conflictSha: undefined });
    expect(first.followUps?.["page-a"]?.rounds).toBe(1);

    const third = recordFollowUp(second, "page-a", { commentIds: [], ciSha: "def", conflictSha: "def" });
    expect(third.followUps?.["page-a"]).toEqual({ rounds: 3, handled: ["c1", "c2", "c3"], ciSha: "def", conflictSha: "def" });

    const other = recordFollowUp(third, "page-b", { commentIds: ["x"] });
    expect(other.followUps?.["page-a"]?.rounds).toBe(3);
    expect(other.followUps?.["page-b"]).toEqual({ rounds: 1, handled: ["x"], ciSha: undefined, conflictSha: undefined });
  });

  it("does not mutate the input state beyond the first call", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    const base = emptyState(now);
    const first = recordFollowUp(base, "page-a", { commentIds: ["c1"], ciSha: "abc" });
    const firstSnapshot = structuredClone(first);
    recordFollowUp(first, "page-a", { commentIds: ["c2"], ciSha: "def" });
    expect(base.followUps).toBeUndefined();
    expect(first).toEqual(firstSnapshot);
  });
});
