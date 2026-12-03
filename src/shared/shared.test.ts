import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.js";
import { appleScriptString } from "./notify.js";
import { agentEnv } from "./proc.js";

const cfg = parseConfig({
  notion: { dataSourceId: "ds" },
  apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app" }],
});

describe("config", () => {
  it("fills defaults and expands ~", () => {
    expect(cfg.window.hours).toBe(5);
    expect(cfg.cursor.args).toContain("-p");
    expect(cfg.apps[0]!.repoPath.startsWith("~")).toBe(false);
  });
});

describe("helpers", () => {
  it("strips pay-per-token credentials from agent environments", () => {
    const env = agentEnv("claude", { ANTHROPIC_API_KEY: "sk", PATH: "/bin" });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.PATH).toBe("/bin");
    expect(env.NIGHTSHIFT).toBe("1");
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
