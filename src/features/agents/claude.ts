import type { Config } from "../../shared/config.js";
import { classifyClaudeRateLimit, classifyErrorText, LimitReachedError, normalizeUtilization, type ClaudeRateLimitInfo, type LimitHit } from "./limits.js";
import { agentEnv, run, tail } from "../../shared/proc.js";

type ClaudeConfig = Config["agents"]["claude"];

export interface ClaudeCall {
  cwd: string;
  prompt: string;
  /** JSON Schema the final answer must follow (Claude Code's --json-schema). Omit for a coding run. */
  schema?: object;
  /** Coding run: Claude may edit files and run commands in cwd (the task's worktree). */
  write?: boolean;
  model?: string;
  /** Live window usage from Claude's own rate-limit events. */
  onRateLimit?: (info: ClaudeRateLimitInfo) => void;
}

export interface ClaudeOutcome<T> {
  output: T;
  text: string;
  estimatedUsd: number;
  sessionId?: string;
}

interface StreamLine {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
  session_id?: string;
  errors?: string[];
  rate_limit_info?: ClaudeRateLimitInfo;
}

/** Read-only tools for planning and review. */
const READ_ONLY_ALLOWED = ["Read", "Grep", "Glob", "Bash(git log *)", "Bash(git diff *)", "Bash(git show *)", "Bash(git status *)", "Bash(ls *)"];
const WRITE_TOOLS = ["Edit", "Write", "NotebookEdit"];
/** Coding runs: edit files and run commands, inside the worktree nightshift made for the task. */
const CODING_ALLOWED = ["Read", "Grep", "Glob", "Edit", "Write", "NotebookEdit", "Bash"];

export function claudeArgs(cfg: ClaudeConfig, call: Pick<ClaudeCall, "schema" | "model" | "write">): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "dontAsk", "--permission-prompts", "none"];
  if (call.write) args.push("--allowedTools", CODING_ALLOWED.join(","));
  else args.push("--allowedTools", READ_ONLY_ALLOWED.join(","), "--disallowedTools", WRITE_TOOLS.join(","));
  if (call.schema) args.push("--json-schema", JSON.stringify(call.schema));
  if (call.model) args.push("--model", call.model);
  if (cfg.maxEstimatedUsdPerCall) args.push("--max-budget-usd", String(cfg.maxEstimatedUsdPerCall));
  return args;
}

/** Interprets one stream-json line. Returns a limit hit when the run must stop now. */
export function inspectClaudeLine(line: string, onRateLimit?: (info: ClaudeRateLimitInfo) => void): { parsed?: StreamLine; hit?: LimitHit } {
  if (!line.trim().startsWith("{")) return {};
  let parsed: StreamLine;
  try {
    parsed = JSON.parse(line) as StreamLine;
  } catch {
    return {};
  }
  if (parsed.type === "rate_limit_event" && parsed.rate_limit_info) {
    const info = { ...parsed.rate_limit_info, utilization: normalizeUtilization(parsed.rate_limit_info.utilization) };
    onRateLimit?.(info);
    return { parsed, hit: classifyClaudeRateLimit(info) };
  }
  return { parsed };
}

export async function callClaude<T>(cfg: ClaudeConfig, call: ClaudeCall): Promise<ClaudeOutcome<T>> {
  let result: StreamLine | undefined;
  let hit: LimitHit | undefined;

  const res = await run(cfg.command, claudeArgs(cfg, call), {
    cwd: call.cwd,
    env: agentEnv("claude"),
    timeoutMs: cfg.timeoutMinutes * 60_000,
    input: call.prompt,
    onStdoutLine: (line) => {
      const seen = inspectClaudeLine(line, call.onRateLimit);
      if (seen.parsed?.type === "result") result = seen.parsed;
      if (seen.hit) {
        hit = seen.hit;
        return "stop";
      }
    },
  });

  if (hit) throw new LimitReachedError(hit);
  if (res.timedOut) throw new Error(`Claude Code timed out after ${cfg.timeoutMinutes} min.`);

  const errorText = [result?.is_error ? result.result : "", ...(result?.errors ?? []), res.stderr].filter(Boolean).join("\n");
  if (!result || result.is_error || result.subtype !== "success") {
    const limit = classifyErrorText("claude", errorText);
    if (limit) throw new LimitReachedError(limit);
    throw new Error(`Claude Code failed (${result?.subtype ?? `exit ${res.code}`}): ${tail(errorText || res.stdout, 1500)}`);
  }
  if (call.schema && result.structured_output === undefined) {
    throw new Error(`Claude Code finished without structured output: ${tail(result.result ?? "", 800)}`);
  }
  return {
    output: result.structured_output as T,
    text: result.result ?? "",
    estimatedUsd: result.total_cost_usd ?? 0,
    sessionId: result.session_id,
  };
}
