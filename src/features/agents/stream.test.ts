import { describe, expect, it } from "vitest";
import { parseConfig } from "../../shared/config.js";
import { PLAN_SCHEMA } from "../pipeline/prompts.js";
import { claudeArgs, inspectClaudeLine } from "./claude.js";
import { codexArgs, inspectCodexLine } from "./codex.js";
import { cursorArgs, inspectCursorLine } from "./cursor.js";
import { conform, extractJson } from "./json.js";

const cfg = parseConfig({
  notion: { dataSourceId: "ds" },
  apps: [{ name: "Nota", repoPath: "~/code/my-app", githubRepo: "your-user/my-app" }],
});

describe("claude stream", () => {
  it("passes the prompt on stdin and keeps Claude read-only", () => {
    const args = claudeArgs(cfg.agents.claude, { schema: PLAN_SCHEMA, model: "opus" });
    expect(args).toEqual(expect.arrayContaining(["-p", "--permission-mode", "dontAsk", "--permission-prompts", "none", "--disallowedTools", "Edit,Write,NotebookEdit", "--model", "opus"]));
    expect(args).not.toContain("--max-budget-usd");
    expect(args).toContain("--json-schema");
  });

  it("lets Claude edit when it is the coding agent", () => {
    const args = claudeArgs(cfg.agents.claude, { write: true });
    expect(args.join(" ")).toContain("Edit,Write");
    expect(args).not.toContain("--disallowedTools");
    expect(args).not.toContain("--json-schema");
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

describe("cursor args", () => {
  it("drops --force and sets a read-only mode for plans and reviews", () => {
    const plan = cursorArgs(cfg.agents.cursor, { cwd: "/r", prompt: "x", readOnly: "plan", model: "auto" });
    expect(plan).not.toContain("--force");
    expect(plan).toEqual(expect.arrayContaining(["--mode", "plan", "--model", "auto"]));
    expect(cursorArgs(cfg.agents.cursor, { cwd: "/r", prompt: "x" })).toContain("--force");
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

describe("codex args", () => {
  it("sets sandbox and keeps the prompt last", () => {
    const ro = codexArgs(cfg.agents.codex, { prompt: "do the plan", readOnly: true });
    expect(ro).toEqual(expect.arrayContaining(["--sandbox", "read-only"]));
    expect(ro.at(-1)).toBe("do the plan");
    expect(codexArgs(cfg.agents.codex, { prompt: "write code" })).toEqual(expect.arrayContaining(["--sandbox", "workspace-write"]));
  });

  it("drops unsafe flags and keeps exactly one --sandbox", () => {
    const unsafe = {
      ...cfg.agents.codex,
      args: ["exec", "--json", "--dangerously-bypass-approvals-and-sandbox", "--full-auto", "--sandbox", "danger-full-access"],
    };
    const args = codexArgs(unsafe, { prompt: "x", model: "gpt-5" });
    expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(args).not.toContain("--full-auto");
    expect(args).not.toContain("danger-full-access");
    expect(args.filter((a) => a === "--sandbox")).toHaveLength(1);
    expect(args).toEqual(expect.arrayContaining(["--model", "gpt-5"]));
  });
});

describe("codex stream", () => {
  it("treats only error output as error text", () => {
    const msg = inspectCodexLine(
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "I added a usage limit check" } }),
    );
    expect(msg.message).toBe("I added a usage limit check");
    expect(msg.errorText).toBeUndefined();
    expect(inspectCodexLine(JSON.stringify({ type: "turn.failed", error: { message: "You've hit your usage limit" } })).errorText).toBe(
      "You've hit your usage limit",
    );
    expect(inspectCodexLine(JSON.stringify({ type: "error", message: "boom" })).errorText).toBe("boom");
    expect(inspectCodexLine("plain failure line").errorText).toBe("plain failure line");
  });

  it("extracts a JSON answer from an agent_message", () => {
    const schema = {
      type: "object",
      properties: { title: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
      required: ["title", "tags"],
      additionalProperties: false,
    };
    const text = 'Here is the answer:\n```json\n{"title":"ok"}\n```';
    const seen = inspectCodexLine(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }));
    expect(conform(extractJson(seen.message!), schema)).toEqual({ title: "ok", tags: [] });
  });
});
