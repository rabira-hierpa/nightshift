import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCursorModels, parseRoleValue, saveAgentSettings, saveRoleValues } from "./models.js";

const tempConfig = (extra: object = {}): string => {
  const path = join(mkdtempSync(join(tmpdir(), "ns-models-")), "c.json");
  writeFileSync(path, JSON.stringify({ notion: { dataSourceId: "x" }, apps: [{ name: "A", repoPath: "/tmp", githubRepo: "o/r" }], ...extra }));
  return path;
};

describe("models", () => {
  it("parses cursor-agent's model list", () => {
    const out = "Available models\n\nauto - Auto (current, default)\ngpt-5.3-codex - Codex 5.3\ngrok-4.7-low-fast - Grok 4.7  Low Fast​​\n";
    expect(parseCursorModels(out)).toEqual([
      { id: "auto", label: "Auto" },
      { id: "gpt-5.3-codex", label: "Codex 5.3" },
      { id: "grok-4.7-low-fast", label: "Grok 4.7  Low Fast" },
    ]);
  });

  it("parses role values", () => {
    expect(parseRoleValue("claude:opus", "cursor")).toEqual({ agent: "claude", makeFirst: true, model: "opus" });
    expect(parseRoleValue("cursor", "claude")).toEqual({ agent: "cursor", makeFirst: true });
    expect(parseRoleValue("local:qwen3.5:9b", "claude")).toEqual({ agent: "local", makeFirst: true, model: "qwen3.5:9b" });
    expect(parseRoleValue("qwen3.5:9b", "local")).toEqual({ agent: "local", makeFirst: false, model: "qwen3.5:9b" });
    expect(parseRoleValue("default", "claude")).toEqual({ agent: "claude", makeFirst: false, model: null });
    expect(parseRoleValue("claude:default", "cursor")).toEqual({ agent: "claude", makeFirst: true, model: null });
  });

  it("saves CLI values: agent order and per-role models", () => {
    const path = tempConfig({ agents: { claude: { models: { plan: "opus" } } } });
    const cfg = saveRoleValues({ plan: "default", review: "sonnet", code: "local:qwen3:8b" }, path);
    expect(cfg.agents.claude.models).toEqual({ review: "sonnet" });
    expect(cfg.roles.code).toEqual(["local", "cursor", "claude", "codex"]);
    expect(cfg.agents.local.models.code).toBe("qwen3:8b");
    expect(JSON.parse(readFileSync(path, "utf8")).roles).toEqual({ code: ["local", "cursor", "claude", "codex"] });
  });

  it("migrates old model settings and saves the dashboard form", () => {
    const path = tempConfig({ claude: { planModel: "opus" }, cursor: { model: "auto" } });
    const cfg = saveAgentSettings({ roles: { plan: ["cursor"], code: ["cursor", "cursor", "claude"], review: ["claude"] }, models: { claude: { review: "haiku" }, cursor: {}, codex: {}, local: {} }, localDefault: "qwen3:8b" }, path);
    expect(cfg.roles).toEqual({ plan: ["cursor"], code: ["cursor", "claude"], review: ["claude"] });
    expect(cfg.agents.claude.models).toEqual({ plan: "opus", review: "haiku" });
    expect(cfg.agents.cursor.models).toEqual({ code: "auto" });
    expect(cfg.agents.local.model).toBe("qwen3:8b");
    expect(() => saveAgentSettings({ roles: { plan: [], code: ["cursor"], review: ["claude"] } }, path)).toThrow(/at least one/);
  });
});
