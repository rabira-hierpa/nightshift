import type { Config } from "../../shared/config.js";
import { classifyErrorText, LimitReachedError, type LimitHit } from "./limits.js";
import { agentEnv, run, tail } from "../../shared/proc.js";

export interface CodexEvent {
  type?: string;
  item?: { type?: string; text?: string; message?: string };
  error?: { message?: string } | string;
  message?: string;
}

/**
 * Collects only error-ish text from Codex's output: non-JSON lines, error events and failed
 * turns. The agent's normal messages are left out, because code it writes may mention "limits".
 */
export function inspectCodexLine(line: string): { message?: string; errorText?: string } {
  const trimmed = line.trim();
  if (!trimmed) return {};
  if (!trimmed.startsWith("{")) return { errorText: trimmed };
  let parsed: CodexEvent;
  try {
    parsed = JSON.parse(trimmed) as CodexEvent;
  } catch {
    return { errorText: trimmed };
  }
  if (parsed.type === "item.completed" && parsed.item?.type === "agent_message") {
    return { message: parsed.item.text ?? "" };
  }
  if (parsed.item?.type === "error") {
    return { errorText: parsed.item.message };
  }
  if (parsed.type === "turn.failed") {
    const err = parsed.error;
    return { errorText: typeof err === "object" && err !== null ? (err.message ?? JSON.stringify(err)) : String(err ?? "") };
  }
  if (parsed.type === "error") {
    return { errorText: parsed.message ?? JSON.stringify(parsed) };
  }
  return {};
}

type CodexConfig = Config["agents"]["codex"];

export interface CodexCall {
  cwd: string;
  prompt: string;
  model?: string;
  /** Read-only run for planning or review: --sandbox read-only. */
  readOnly?: boolean;
}

const UNSAFE = ["--dangerously-bypass-approvals-and-sandbox", "--yolo", "--full-auto", "--sandbox", "-s", "--search"];

/** The arguments for one call. Always sets --sandbox; drops unsafe / conflicting flags from config. */
export function codexArgs(cfg: CodexConfig, call: Omit<CodexCall, "cwd">): string[] {
  const args: string[] = [];
  const raw = cfg.args;
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i]!;
    if (UNSAFE.includes(a)) {
      if (a === "--sandbox" || a === "-s") i++;
      continue;
    }
    args.push(a);
  }
  args.push("--sandbox", call.readOnly ? "read-only" : "workspace-write");
  if (call.model) args.push("--model", call.model);
  args.push(call.prompt);
  return args;
}

export async function callCodex(cfg: CodexConfig, call: CodexCall): Promise<{ summary: string }> {
  const errors: string[] = [];
  let lastMessage: string | undefined;
  let hit: LimitHit | undefined;
  let turnFailed = false;
  const args = codexArgs(cfg, { prompt: call.prompt, model: call.model, readOnly: call.readOnly });
  const cwd = call.cwd;

  const res = await run(cfg.command, args, {
    cwd,
    env: agentEnv("codex"),
    timeoutMs: cfg.timeoutMinutes * 60_000,
    onStdoutLine: (line) => {
      const trimmed = line.trim();
      if (trimmed.startsWith("{")) {
        try {
          if ((JSON.parse(trimmed) as CodexEvent).type === "turn.failed") turnFailed = true;
        } catch {
          /* inspectCodexLine handles parse errors */
        }
      }
      const seen = inspectCodexLine(line);
      if (seen.message !== undefined) lastMessage = seen.message;
      if (seen.errorText) {
        errors.push(seen.errorText);
        const limit = classifyErrorText("codex", seen.errorText);
        if (limit) {
          hit = limit;
          return "stop";
        }
      }
    },
  });

  if (hit) throw new LimitReachedError(hit);
  const errorText = [...errors, res.stderr].join("\n");
  const failed = res.code !== 0 || turnFailed;
  if (failed) {
    const limit = classifyErrorText("codex", errorText);
    if (limit) throw new LimitReachedError(limit);
    if (res.timedOut) throw new Error(`Codex timed out after ${cfg.timeoutMinutes} min.`);
    throw new Error(`Codex failed (exit ${res.code}): ${tail(errorText || res.stdout, 1500)}`);
  }
  return { summary: lastMessage ?? "" };
}
