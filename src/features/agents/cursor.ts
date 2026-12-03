import type { Config } from "../../shared/config.js";
import { classifyErrorText, LimitReachedError, type LimitHit } from "./limits.js";
import { agentEnv, run, tail } from "../../shared/proc.js";

export interface CursorOutcome {
  summary: string;
}

interface CursorLine {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  error?: unknown;
  message?: unknown;
}

/**
 * Collects only error-ish text from Cursor's output: non-JSON lines, error events and failed
 * results. The agent's normal messages are left out, because code it writes may mention "limits".
 */
export function inspectCursorLine(line: string): { result?: CursorLine; errorText?: string } {
  const trimmed = line.trim();
  if (!trimmed) return {};
  if (!trimmed.startsWith("{")) return { errorText: trimmed };
  let parsed: CursorLine;
  try {
    parsed = JSON.parse(trimmed) as CursorLine;
  } catch {
    return { errorText: trimmed };
  }
  if (parsed.type === "result") {
    return parsed.is_error || (parsed.subtype && parsed.subtype !== "success") ? { result: parsed, errorText: String(parsed.result ?? parsed.subtype) } : { result: parsed };
  }
  if (parsed.type === "error" || parsed.is_error === true || /error/i.test(parsed.subtype ?? "")) {
    return { errorText: JSON.stringify(parsed.error ?? parsed.message ?? parsed) };
  }
  return {};
}

type CursorConfig = Config["agents"]["cursor"];

export interface CursorCall {
  cwd: string;
  prompt: string;
  model?: string;
  /** Read-only run for planning ("plan") or review ("ask"): no --force, and Cursor's own read-only mode. */
  readOnly?: "plan" | "ask";
}

/** The arguments for one call. Read-only runs drop --force/--yolo and add --mode. */
export function cursorArgs(cfg: CursorConfig, call: Omit<CursorCall, "cwd">): string[] {
  const args = call.readOnly ? [...cfg.args.filter((a) => a !== "--force" && a !== "-f" && a !== "--yolo"), "--mode", call.readOnly] : [...cfg.args];
  if (call.model) args.push("--model", call.model);
  args.push(call.prompt);
  return args;
}

export async function callCursor(cfg: CursorConfig, call: CursorCall): Promise<CursorOutcome> {
  const errors: string[] = [];
  let result: CursorLine | undefined;
  let hit: LimitHit | undefined;
  const args = cursorArgs(cfg, call);
  const cwd = call.cwd;

  const res = await run(cfg.command, args, {
    cwd,
    env: agentEnv("cursor"),
    timeoutMs: cfg.timeoutMinutes * 60_000,
    onStdoutLine: (line) => {
      const seen = inspectCursorLine(line);
      if (seen.result) result = seen.result;
      if (seen.errorText) {
        errors.push(seen.errorText);
        const limit = classifyErrorText("cursor", seen.errorText);
        if (limit) {
          hit = limit;
          return "stop";
        }
      }
    },
  });

  if (hit) throw new LimitReachedError(hit);
  const errorText = [...errors, res.stderr].join("\n");
  // A missing result line with exit 0 still counts as success: the diff is what gets verified.
  const failed = res.code !== 0 || result?.is_error === true;
  if (failed) {
    const limit = classifyErrorText("cursor", errorText);
    if (limit) throw new LimitReachedError(limit);
    if (res.timedOut) throw new Error(`Cursor timed out after ${cfg.timeoutMinutes} min.`);
    throw new Error(`Cursor failed (exit ${res.code}): ${tail(errorText || res.stdout, 1500)}`);
  }
  return { summary: result?.result ?? "" };
}
