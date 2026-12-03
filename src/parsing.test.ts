import { describe, expect, it } from "vitest";
import { claudeArgs, inspectClaudeLine } from "./claude.js";
import { parseConfig } from "./config.js";
import { inspectCursorLine } from "./cursor.js";
import { branchName, issueNumber, slugify } from "./git.js";
import { appleScriptString } from "./notify.js";
import { agentEnv } from "./proc.js";
import { PLAN_SCHEMA } from "./prompts.js";

const cfg = parseConfig({
  notion: { dataSourceId: "ds" },
  apps: [{ name: "Nota", repoPath: "~/rz-codes/amharic-stt", githubRepo: "rabira-hierpa/Nota" }],
});

describe("config", () => {
  it("fills defaults and expands ~", () => {
    expect(cfg.window.hours).toBe(5);
    expect(cfg.cursor.args).toContain("-p");
    expect(cfg.apps[0]!.repoPath.startsWith("~")).toBe(false);
  });
});

describe("claude stream", () => {
  it("passes the prompt on stdin and keeps Claude read-only", () => {
    const args = claudeArgs(cfg.claude, { schema: PLAN_SCHEMA, model: "opus" });
    expect(args).toEqual(expect.arrayContaining(["-p", "--permission-mode", "dontAsk", "--permission-prompts", "none", "--disallowedTools", "Edit,Write,NotebookEdit", "--model", "opus"]));
    expect(args).not.toContain("--max-budget-usd");
  });

  it("stops on a rejected rate-limit event and reports utilization", () => {
    let util: number | undefined;
    const line = JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", utilization: 100 } });
    const seen = inspectClaudeLine(line, (i) => (util = i.utilization));
    expect(seen.hit?.kind).toBe("window");
    expect(util).toBe(1);
  });

  it("ignores ordinary messages and non-JSON", () => {
    expect(inspectClaudeLine(JSON.stringify({ type: "assistant", message: { content: "usage limit" } })).hit).toBeUndefined();
    expect(inspectClaudeLine("Waiting for background work").parsed).toBeUndefined();
  });
});

describe("cursor stream", () => {
  it("treats only error output as error text", () => {
    expect(inspectCursorLine(JSON.stringify({ type: "assistant", message: "I added a usage limit check" })).errorText).toBeUndefined();
    expect(inspectCursorLine(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done" })).result?.result).toBe("done");
    expect(inspectCursorLine(JSON.stringify({ type: "result", is_error: true, result: "Upgrade your plan" })).errorText).toBe("Upgrade your plan");
    expect(inspectCursorLine("Error: usage_limit_exceeded").errorText).toBe("Error: usage_limit_exceeded");
  });
});

describe("helpers", () => {
  it("makes branch names", () => {
    expect(slugify("Copy note as Markdown!")).toBe("copy-note-as-markdown");
    expect(branchName({ key: "NS-1", title: "Copy note as Markdown" })).toBe("nightshift/ns-1-copy-note-as-markdown");
    expect(issueNumber("https://github.com/rabira-hierpa/Nota/issues/12")).toBe("12");
  });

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
