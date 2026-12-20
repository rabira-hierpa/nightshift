import { describe, expect, it, vi } from "vitest";
import { parseConfig } from "../../shared/config.js";
import { checkSignIn, parseClaudeAuth, parseCodexLoginStatus, parseCursorStatus } from "./signin.js";

const cfg = parseConfig({
  notion: { dataSourceId: "ds" },
  apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app" }],
});

describe("parseClaudeAuth", () => {
  it("parses logged in with subscription", () => {
    const s = parseClaudeAuth(JSON.stringify({ loggedIn: true, authMethod: "subscription" }), "claude");
    expect(s.signedIn).toBe(true);
    expect(s.authMethod).toBe("subscription");
    expect(s.detail).toContain("loggedIn=true");
  });

  it("parses signed out with login hint", () => {
    const s = parseClaudeAuth(JSON.stringify({ loggedIn: false }), "claude");
    expect(s.signedIn).toBe(false);
    expect(s.detail).toContain("auth login");
  });

  it("returns raw text on invalid JSON", () => {
    const s = parseClaudeAuth("not-json", "claude");
    expect(s.signedIn).toBe(false);
    expect(s.detail).toBe("not-json");
  });
});

describe("parseCursorStatus", () => {
  it("treats ok signed-in text as signed in", () => {
    const s = parseCursorStatus(true, "Logged in as you\nplan: pro", "agent");
    expect(s.signedIn).toBe(true);
    expect(s.detail).toBe("Logged in as you plan: pro");
  });

  it("treats Not logged in as signed out", () => {
    const s = parseCursorStatus(true, "Not logged in", "agent");
    expect(s.signedIn).toBe(false);
    expect(s.detail).toContain("login");
  });

  it("treats non-zero exit as signed out", () => {
    const s = parseCursorStatus(false, "error", "agent");
    expect(s.signedIn).toBe(false);
  });
});

describe("parseCodexLoginStatus", () => {
  it("parses ChatGPT login", () => {
    const s = parseCodexLoginStatus(true, "Logged in using ChatGPT", "codex");
    expect(s.signedIn).toBe(true);
    expect(s.authMethod).toBe("chatgpt");
  });

  it("flags API-key login without echoing the key", () => {
    const s = parseCodexLoginStatus(true, "Logged in using an API key - sk-abc***", "codex");
    expect(s.signedIn).toBe(true);
    expect(s.authMethod).toBe("api_key");
    expect(s.detail).not.toContain("sk-abc");
  });

  it("treats Not logged in as signed out", () => {
    const s = parseCodexLoginStatus(false, "Not logged in", "codex");
    expect(s.signedIn).toBe(false);
    expect(s.detail).toContain("codex login");
  });
});

describe("checkSignIn", () => {
  it("returns undefined for local and probes configured commands for claude/cursor/codex", async () => {
    const probe = vi.fn(async (cmd: string) => {
      if (cmd === cfg.agents.claude.command) return { ok: true, out: JSON.stringify({ loggedIn: true, authMethod: "subscription" }), timedOut: false };
      if (cmd === cfg.agents.codex.command) return { ok: true, out: "Logged in using ChatGPT", timedOut: false };
      return { ok: true, out: "Logged in\nok", timedOut: false };
    });
    expect(await checkSignIn(cfg, "local", probe)).toBeUndefined();
    const claude = await checkSignIn(cfg, "claude", probe);
    expect(claude?.signedIn).toBe(true);
    expect(probe).toHaveBeenCalledWith(cfg.agents.claude.command, ["auth", "status", "--json"]);
    const cursor = await checkSignIn(cfg, "cursor", probe);
    expect(cursor?.signedIn).toBe(true);
    expect(probe).toHaveBeenCalledWith(cfg.agents.cursor.command, ["status"]);
    const codex = await checkSignIn(cfg, "codex", probe);
    expect(codex?.signedIn).toBe(true);
    expect(codex?.authMethod).toBe("chatgpt");
    expect(probe).toHaveBeenCalledWith(cfg.agents.codex.command, ["login", "status"]);
  });
});
