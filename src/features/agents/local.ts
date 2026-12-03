/**
 * Local models through any OpenAI-compatible API (Ollama, LM Studio, llama.cpp, vLLM, LocalAI…).
 * nightshift runs the agent loop itself: the model calls tools (local-tools.ts) until it is done.
 * The model must support tool calls (function calling).
 */
import type { Config } from "../../shared/config.js";
import { classifyHttpStatus, LimitReachedError } from "./limits.js";
import { conform, extractJson, jsonInstructions } from "./json.js";
import { runTool, toolSpecs, type ToolSpec } from "./local-tools.js";

type LocalConfig = Config["agents"]["local"];

interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface ChatResponse {
  choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] }; finish_reason?: string }[];
}

export interface LocalCall {
  cwd: string;
  prompt: string;
  model?: string;
  /** Read-only run that ends with an answer matching this schema (plans, reviews). */
  schema?: object;
}

export interface LocalOutcome<T> {
  output?: T;
  summary: string;
  steps: number;
}

/** Loopback, private networks (incl. Tailscale's 100.64/10) and local-only host names. */
export function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h === "::1" || h.endsWith(".localhost")) return true;
  if (/\.(local|lan|home\.arpa|internal|ts\.net)$/.test(h) || (!h.includes(".") && !h.includes(":"))) return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  return /^f[cd][0-9a-f]{2}:/.test(h) || h.startsWith("fe80:");
}

/** Refuses endpoints that may bill per token, unless allowRemote is set. */
export function assertEndpointAllowed(cfg: LocalConfig): void {
  const host = new URL(cfg.baseUrl).hostname;
  if (!cfg.allowRemote && !isPrivateHost(host)) {
    throw new Error(`agents.local.baseUrl points at ${host}, outside this machine and your network. Hosted APIs can bill per token, which nightshift can't cap. Set agents.local.allowRemote to true if you really mean it.`);
  }
}

const endpoint = (cfg: LocalConfig, path: string): string => `${cfg.baseUrl.replace(/\/+$/, "")}${path}`;

function headers(cfg: LocalConfig): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  const key = cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : undefined;
  if (key) h.authorization = `Bearer ${key}`;
  return h;
}

async function request(cfg: LocalConfig, path: string, init: RequestInit): Promise<Response> {
  assertEndpointAllowed(cfg);
  let res: Response;
  try {
    res = await fetch(endpoint(cfg, path), { ...init, headers: { ...headers(cfg), ...(init.headers as Record<string, string> | undefined) } });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") throw e;
    const cause = (e as { cause?: { code?: string } }).cause?.code ?? (e instanceof Error ? e.message : String(e));
    // ECONNREFUSED in the message makes the scheduler stop the run instead of failing every task.
    throw new Error(`Can't reach the local model server at ${cfg.baseUrl} (${cause}). Is it running? ECONNREFUSED`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const hit = classifyHttpStatus("local", res.status, body, res.headers.get("retry-after"));
    if (hit) throw new LimitReachedError(hit);
    if (/does not support tools|tool(s)? (is|are) not supported|tool_choice/i.test(body)) {
      throw new Error(`The local model doesn't support tool calls, which nightshift needs. Pick a model that does (e.g. qwen3-coder, qwen2.5-coder, llama3.1+, gpt-oss). Server said: ${body.slice(0, 300)}`);
    }
    throw new Error(`Local model server error ${res.status}: ${body.slice(0, 500)}`);
  }
  return res;
}

/** The models the server offers (GET /models). */
export async function listLocalModels(cfg: LocalConfig, timeoutMs = 5000): Promise<string[]> {
  const res = await request(cfg, "/models", { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
  const body = (await res.json()) as { data?: { id?: string }[]; models?: { name?: string; id?: string }[] };
  return [...(body.data ?? []).map((m) => m.id), ...(body.models ?? []).map((m) => m.id ?? m.name)].filter((m): m is string => !!m);
}

/** The configured model for a role, else the default model, else the first one the server lists. */
export async function pickLocalModel(cfg: LocalConfig, model: string | undefined): Promise<string> {
  const chosen = model ?? cfg.model;
  if (chosen) return chosen;
  const listed = await listLocalModels(cfg);
  if (!listed[0]) throw new Error(`The local model server at ${cfg.baseUrl} lists no models. Pull one (e.g. \`ollama pull qwen3-coder\`) or set agents.local.model.`);
  return listed[0];
}

/** Some servers leave tool calls in the text, e.g. <tool_call>{"name":…,"arguments":…}</tool_call>. */
export function toolCallsFromText(content: string): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const m of content.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) {
    try {
      const v = JSON.parse(m[1]!) as { name?: string; arguments?: unknown };
      if (v.name) calls.push({ id: `text-${calls.length}`, type: "function", function: { name: v.name, arguments: typeof v.arguments === "string" ? v.arguments : JSON.stringify(v.arguments ?? {}) } });
    } catch {
      // not a tool call after all
    }
  }
  return calls;
}

const stripThinking = (s: string): string => s.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

/** Keeps the conversation under budget by blanking the oldest tool outputs. */
function trimHistory(messages: Message[], budgetChars: number): void {
  let total = messages.reduce((n, m) => n + (m.content?.length ?? 0) + JSON.stringify(m.tool_calls ?? "").length, 0);
  for (const m of messages) {
    if (total <= budgetChars) return;
    if (m.role === "tool" && m.content && m.content.length > 200) {
      total -= m.content.length - 40;
      m.content = "[output trimmed to save context]";
    }
  }
}

const SUBMIT = "submit_answer";
const FINISH = "finish";

export async function callLocal<T>(cfg: LocalConfig, call: LocalCall): Promise<LocalOutcome<T>> {
  const model = await pickLocalModel(cfg, call.model);
  const write = !call.schema;
  const tools: ToolSpec[] = [...toolSpecs(write)];
  tools.push(
    write
      ? { type: "function", function: { name: FINISH, description: "Call when the change is complete.", parameters: { type: "object", required: ["summary"], properties: { summary: { type: "string", description: "What you changed, briefly." } } } } }
      : { type: "function", function: { name: SUBMIT, description: "Give your final answer.", parameters: call.schema! } },
  );
  const system = write
    ? `You are a careful senior engineer working unattended in a git repository (the current folder). Use the tools to read the code, make the requested change with write_file/edit_file, and run the project's checks with run_command. Don't commit: nightshift does. When the change is complete, call ${FINISH} with a short summary.`
    : `You are a senior engineer working in a git repository (the current folder), read-only. Use the tools to read what you need, then call ${SUBMIT} with your answer. Don't guess about code you haven't read.`;
  const messages: Message[] = [
    { role: "system", content: system },
    { role: "user", content: call.schema ? `${call.prompt}\n\nWhen you're ready, call ${SUBMIT}. If you can't call tools, reply with the JSON instead.${jsonInstructions(call.schema)}` : call.prompt },
  ];

  const deadline = AbortSignal.timeout(cfg.timeoutMinutes * 60_000);
  let nudges = 0;
  for (let step = 1; step <= cfg.maxSteps; step++) {
    trimHistory(messages, 120_000);
    let res: Response;
    try {
      res = await request(cfg, "/chat/completions", {
        method: "POST",
        signal: deadline,
        body: JSON.stringify({ model, messages, tools, tool_choice: "auto", temperature: cfg.temperature, stream: false }),
      });
    } catch (e) {
      if (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError")) throw new Error(`Local model timed out after ${cfg.timeoutMinutes} min.`);
      throw e;
    }
    const msg = ((await res.json()) as ChatResponse).choices?.[0]?.message ?? {};
    const content = msg.content ?? "";
    const calls = msg.tool_calls?.length ? msg.tool_calls : toolCallsFromText(content);
    messages.push({ role: "assistant", content: content || null, ...(calls.length ? { tool_calls: calls } : {}) });

    if (!calls.length) {
      const text = stripThinking(content);
      if (write) return { summary: text, steps: step };
      try {
        return { output: conform<T>(extractJson(text), call.schema!), summary: text, steps: step };
      } catch (e) {
        if (++nudges > 2) throw new Error(`The local model didn't give a usable answer: ${e instanceof Error ? e.message : String(e)}`);
        messages.push({ role: "user", content: `${e instanceof Error ? e.message : String(e)}. Call ${SUBMIT} with the answer.` });
        continue;
      }
    }

    for (const tc of calls) {
      let args: Record<string, unknown> = {};
      try {
        args = tc.function.arguments ? (JSON.parse(tc.function.arguments) as Record<string, unknown>) : {};
      } catch {
        messages.push({ role: "tool", tool_call_id: tc.id, content: "Error: the arguments were not valid JSON." });
        continue;
      }
      if (tc.function.name === FINISH && write) return { summary: String(args.summary ?? ""), steps: step };
      if (tc.function.name === SUBMIT && !write) {
        try {
          return { output: conform<T>(args, call.schema!), summary: "", steps: step };
        } catch (e) {
          messages.push({ role: "tool", tool_call_id: tc.id, content: `Error: ${e instanceof Error ? e.message : String(e)}. Fix it and call ${SUBMIT} again.` });
          continue;
        }
      }
      messages.push({ role: "tool", tool_call_id: tc.id, content: await runTool({ cwd: call.cwd, write }, tc.function.name, args) });
    }
  }
  throw new Error(`The local model used all ${cfg.maxSteps} steps without finishing (agents.local.maxSteps).`);
}
