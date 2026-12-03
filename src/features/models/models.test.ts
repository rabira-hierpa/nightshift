import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCursorModels, saveModels } from "./models.js";

describe("models", () => {
  it("parses cursor-agent's model list", () => {
    const out = "Available models\n\nauto - Auto (current, default)\ngpt-5.3-codex - Codex 5.3\ngrok-4.7-low-fast - Grok 4.7  Low Fast​​\n";
    expect(parseCursorModels(out)).toEqual([
      { id: "auto", label: "Auto" },
      { id: "gpt-5.3-codex", label: "Codex 5.3" },
      { id: "grok-4.7-low-fast", label: "Grok 4.7  Low Fast" },
    ]);
  });

  it("saves choices into the config and clears with 'default'", () => {
    const path = join(mkdtempSync(join(tmpdir(), "ns-models-")), "c.json");
    const raw = { notion: { dataSourceId: "x" }, claude: { planModel: "opus" }, apps: [{ name: "A", repoPath: "/tmp", githubRepo: "o/r" }] };
    writeFileSync(path, JSON.stringify(raw));
    const cfg = saveModels({ plan: "default", review: "sonnet", code: "gpt-5.3-codex" }, path);
    expect(cfg.claude.planModel).toBeUndefined();
    expect(cfg.claude.reviewModel).toBe("sonnet");
    expect(cfg.cursor.model).toBe("gpt-5.3-codex");
    expect(JSON.parse(readFileSync(path, "utf8")).claude).toEqual({ reviewModel: "sonnet" });
  });
});
