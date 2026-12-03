import { describe, expect, it } from "vitest";
import { migrateConfig, parseConfig } from "./config.js";
import { appleScriptString } from "./notify.js";
import { agentEnv, findOnPath } from "./proc.js";

const cfg = parseConfig({
  notion: { dataSourceId: "ds" },
  apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app" }],
});

describe("config", () => {
  it("fills defaults and expands ~", () => {
    expect(cfg.window.hours).toBe(5);
    expect(cfg.agents.cursor.args).toContain("-p");
    expect(cfg.agents.local.enabled).toBe(false);
    expect(cfg.roles.code[0]).toBe("cursor");
    expect(cfg.apps[0]!.repoPath.startsWith("~")).toBe(false);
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
    const { runShell } = await import("./proc.js");
    const PATH = "/usr/bin:/bin";
    const res = await runShell('printf %s "$PATH"', { cwd: process.cwd(), env: { HOME: process.env.HOME, PATH } });
    expect(res.stdout).toBe(PATH);
  });
});
