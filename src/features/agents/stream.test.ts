import { describe, expect, it } from "vitest";
import { parseConfig } from "../../shared/config.js";
import { PLAN_SCHEMA } from "../pipeline/prompts.js";
import { claudeArgs, inspectClaudeLine } from "./claude.js";
import { inspectCursorLine } from "./cursor.js";

const cfg = parseConfig({
  notion: { dataSourceId: "ds" },
  apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app" }],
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
