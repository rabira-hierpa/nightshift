import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_ROLES } from "../../shared/agents.js";
import { parseConfig } from "../../shared/config.js";
import { conform, extractJson } from "./json.js";
import { classifyHttpStatus, LimitReachedError } from "./limits.js";
import { assertEndpointAllowed, callLocal, isPrivateHost, toolCallsFromText } from "./local.js";
import { runTool, safePath } from "./local-tools.js";
import { resolveRoles } from "./registry.js";

const SCHEMA = { type: "object", required: ["verdict", "issues"], properties: { verdict: { type: "string", enum: ["approve", "request_changes"] }, issues: { type: "array", items: { type: "string" } } } };

describe("json answers", () => {
  it("finds the JSON in a reply", () => {
    expect(extractJson('<think>{"no":1}</think>Sure:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Here {"x":"}"} and then {"y":2}')).toEqual({ y: 2 });
    expect(() => extractJson("no json")).toThrow(/No JSON/);
  });

  it("checks and repairs an answer against the schema", () => {
    expect(conform({ verdict: "approve" }, SCHEMA)).toEqual({ verdict: "approve", issues: [] });
    expect(conform({ verdict: "approve", issues: "one" }, SCHEMA)).toEqual({ verdict: "approve", issues: ["one"] });
    expect(() => conform({ verdict: "maybe", issues: [] }, SCHEMA)).toThrow(/must be one of/);
  });
});

describe("roles", () => {
  it("gives each job the first usable agent", () => {
    expect(resolveRoles(DEFAULT_ROLES, (id) => id !== "cursor")).toEqual({ assignment: { plan: "claude", code: "claude", review: "claude" }, missing: [] });
    expect(resolveRoles({ ...DEFAULT_ROLES, code: ["cursor"] }, (id) => id === "claude").missing).toEqual(["code"]);
  });
});

describe("endpoint guard", () => {
  it("knows local and private hosts", () => {
    for (const h of ["localhost", "127.0.0.1", "10.0.0.5", "192.168.1.20", "172.20.0.1", "100.101.1.1", "gpu-box", "studio.local", "[::1]", "fd12::1"]) expect(isPrivateHost(h), h).toBe(true);
    for (const h of ["api.openai.com", "8.8.8.8", "172.32.0.1", "openrouter.ai"]) expect(isPrivateHost(h), h).toBe(false);
  });

  it("refuses hosted APIs unless allowed", () => {
    const local = parseConfig({ notion: { dataSourceId: "x" }, apps: [{ name: "A", repoPath: "/tmp", githubRepo: "o/r" }], agents: { local: { baseUrl: "https://api.openai.com/v1" } } }).agents.local;
    expect(() => assertEndpointAllowed(local)).toThrow(/allowRemote/);
    expect(() => assertEndpointAllowed({ ...local, allowRemote: true })).not.toThrow();
  });

  it("maps HTTP limits", () => {
    const now = new Date("2026-12-03T00:00:00Z");
    expect(classifyHttpStatus("local", 429, "slow down", "30", now)).toMatchObject({ kind: "window", resetsAt: new Date("2026-12-03T00:00:30Z") });
    expect(classifyHttpStatus("local", 402, "pay", null)?.kind).toBe("paywall");
    expect(classifyHttpStatus("local", 401, "bad key", null)?.kind).toBe("auth");
    expect(classifyHttpStatus("local", 500, "oops", null)).toBeUndefined();
  });

  it("reads tool calls written as text", () => {
    expect(toolCallsFromText('<tool_call>{"name":"read_file","arguments":{"path":"a"}}</tool_call>')[0]?.function).toEqual({ name: "read_file", arguments: '{"path":"a"}' });
  });
});

const repo = mkdtempSync(join(tmpdir(), "ns-local-"));
beforeAll(() => {
  execFileSync("git", ["init", "-q"], { cwd: repo });
  writeFileSync(join(repo, "hello.txt"), "hello world\n");
});

describe("local tools", () => {
  it("keeps paths inside the repo and out of .git", () => {
    expect(safePath(repo, "src/a.ts")).toMatch(/src[\\/]a\.ts$/);
    expect(() => safePath(repo, "../x")).toThrow(/outside/);
    expect(() => safePath(repo, "/etc/passwd")).toThrow(/outside/);
    expect(() => safePath(repo, ".git/config")).toThrow(/off limits/);
    symlinkSync(tmpdir(), join(repo, "escape"));
    expect(() => safePath(repo, "escape/file")).toThrow(/points outside/);
  });

  it("reads, searches and edits; refuses writes in read-only runs", async () => {
    expect(await runTool({ cwd: repo, write: false }, "read_file", { path: "hello.txt" })).toBe("1\thello world\n2\t\n");
    expect(await runTool({ cwd: repo, write: false }, "search", { pattern: "wor.d" })).toContain("hello.txt:1:hello world");
    expect(await runTool({ cwd: repo, write: false }, "write_file", { path: "x", content: "y" })).toMatch(/read-only/);
    expect(await runTool({ cwd: repo, write: true }, "edit_file", { path: "hello.txt", old_text: "world", new_text: "there" })).toMatch(/Edited/);
    expect(readFileSync(join(repo, "hello.txt"), "utf8")).toBe("hello there\n");
    expect(await runTool({ cwd: repo, write: true }, "edit_file", { path: "hello.txt", old_text: "nope", new_text: "x" })).toMatch(/not found/);
  });
});

/** A scripted OpenAI-compatible server: each request gets the next reply. */
let server: Server;
let replies: object[] = [];
const requests: { messages: { role: string; content: string | null }[]; tools: { function: { name: string } }[] }[] = [];
let baseUrl = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "tiny-coder" }] }));
      requests.push(JSON.parse(body));
      const next = replies.shift();
      if (!next) {
        res.statusCode = 429;
        res.setHeader("retry-after", "60");
        return res.end("too many requests");
      }
      res.end(JSON.stringify({ choices: [{ message: next }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const call = (id: string, name: string, args: object) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const localCfg = () => parseConfig({ notion: { dataSourceId: "x" }, apps: [{ name: "A", repoPath: "/tmp", githubRepo: "o/r" }], agents: { local: { enabled: true, baseUrl } } }).agents.local;

describe("local agent loop", () => {
  it("codes with tools until it calls finish", async () => {
    mkdirSync(join(repo, "src"), { recursive: true });
    replies = [
      { content: null, tool_calls: [call("1", "list_files", {})] },
      { content: null, tool_calls: [call("2", "write_file", { path: "src/new.txt", content: "made\n" }), call("3", "run_command", { command: "cat src/new.txt" })] },
      { content: null, tool_calls: [call("4", "finish", { summary: "Added src/new.txt" })] },
    ];
    requests.length = 0;
    const out = await callLocal(localCfg(), { cwd: repo, prompt: "Add src/new.txt" });
    expect(out).toMatchObject({ summary: "Added src/new.txt", steps: 3 });
    expect(readFileSync(join(repo, "src/new.txt"), "utf8")).toBe("made\n");
    expect(requests[0]!.tools.map((t) => t.function.name)).toContain("write_file");
    const toolResults = requests[2]!.messages.filter((m) => m.role === "tool").map((m) => m.content);
    expect(toolResults[1]).toBe("Wrote src/new.txt (1 lines).");
    expect(toolResults[2]).toMatch(/^exit 0\nmade/);
  });

  it("answers in the schema's shape, read-only, and nudges a bad answer", async () => {
    replies = [
      { content: "I think it's fine." },
      { content: null, tool_calls: [call("1", "submit_answer", { verdict: "approve", issues: [] })] },
    ];
    requests.length = 0;
    const out = await callLocal<{ verdict: string }>(localCfg(), { cwd: repo, prompt: "Review", schema: SCHEMA });
    expect(out.output).toEqual({ verdict: "approve", issues: [] });
    expect(requests[0]!.tools.map((t) => t.function.name)).not.toContain("write_file");
    expect(requests[1]!.messages.at(-1)?.content).toMatch(/submit_answer/);
  });

  it("turns a 429 into a timed pause", async () => {
    replies = [];
    const err = await callLocal(localCfg(), { cwd: repo, prompt: "x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LimitReachedError);
    expect((err as LimitReachedError).hit).toMatchObject({ tool: "local", kind: "window" });
  });

  it("says so when the server isn't running", async () => {
    const cfg = { ...localCfg(), baseUrl: "http://127.0.0.1:9/v1" };
    await expect(callLocal(cfg, { cwd: repo, prompt: "x" })).rejects.toThrow(/Can't reach the local model server/);
  });
});
