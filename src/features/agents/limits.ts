/**
 * Detects usage limits and paywalls in what Claude Code, Cursor and Codex print.
 * Pure functions: no I/O, so they are unit-tested against sample output.
 */

import type { Tool } from "../../shared/state.js";

export type { Tool };

export type LimitKind =
  /** The rolling usage window is used up; it comes back by itself. */
  | "window"
  /** A weekly cap is used up; it comes back by itself, later. */
  | "weekly"
  /** The plan's included usage is gone and only paid usage would continue. */
  | "paywall"
  /** Paid extra usage (credits/overage) is being consumed right now. Stop at once. */
  | "overage"
  /** Not signed in (or the key is wrong): only you can fix it. */
  | "auth";

export interface LimitHit {
  tool: Tool;
  kind: LimitKind;
  reason: string;
  resetsAt?: Date;
}

/** Shape of Claude Code's `rate_limit_event` (see SDKRateLimitInfo in @anthropic-ai/claude-agent-sdk). */
export interface ClaudeRateLimitInfo {
  status: "allowed" | "allowed_warning" | "rejected";
  resetsAt?: number;
  rateLimitType?: string;
  utilization?: number;
  overageStatus?: string;
  isUsingOverage?: boolean;
  overageInUse?: boolean;
}

/** resetsAt is epoch time; accept seconds or milliseconds. */
export function epochToDate(value: number | undefined): Date | undefined {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return undefined;
  return new Date(value < 1e12 ? value * 1000 : value);
}

/** Utilization may arrive as 0–1 or as a percentage. Returns 0–1. */
export function normalizeUtilization(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return value > 1 ? value / 100 : value;
}

export function classifyClaudeRateLimit(info: ClaudeRateLimitInfo): LimitHit | undefined {
  const resetsAt = epochToDate(info.resetsAt);
  if (info.isUsingOverage === true || info.overageInUse === true) {
    return { tool: "claude", kind: "overage", reason: "Claude Code started drawing on paid usage credits.", resetsAt };
  }
  if (info.status !== "rejected") return undefined;
  const type = info.rateLimitType ?? "";
  if (type === "five_hour") {
    return { tool: "claude", kind: "window", reason: "Claude's 5-hour usage window is used up.", resetsAt };
  }
  if (type.startsWith("seven_day")) {
    return { tool: "claude", kind: "weekly", reason: `Claude's weekly limit is used up (${type}).`, resetsAt };
  }
  if (type === "overage") {
    return { tool: "claude", kind: "paywall", reason: "Claude's plan usage is used up; only paid credits would continue.", resetsAt };
  }
  return { tool: "claude", kind: "window", reason: `Claude rejected the request for usage (${type || "unknown limit"}).`, resetsAt };
}

interface TextRule {
  pattern: RegExp;
  kind: LimitKind;
  reason: string;
}

const CLAUDE_TEXT_RULES: TextRule[] = [
  { pattern: /you'?ve hit your session limit/i, kind: "window", reason: "Claude's session (5-hour) limit was hit." },
  { pattern: /you'?ve hit your (weekly|opus|sonnet) limit/i, kind: "weekly", reason: "A Claude weekly limit was hit." },
  { pattern: /you'?ve hit your .*(spend limit|shared budget|usage limit)/i, kind: "paywall", reason: "A Claude spend limit was hit." },
  { pattern: /credit balance is too low/i, kind: "paywall", reason: "Claude reported a low credit balance (API billing?)." },
  { pattern: /usage credits|extra usage/i, kind: "paywall", reason: "Claude asked for usage credits." },
];

const AUTH_RULES: TextRule[] = [
  { pattern: /not (logged|signed) in|please (run \/login|log ?in|sign in)|authentication (required|failed)|invalid api key|unauthori[sz]ed|\b401\b/i, kind: "auth", reason: "Not signed in." },
];

const CURSOR_TEXT_RULES: TextRule[] = [
  { pattern: /on-demand usage is required|enable on-demand/i, kind: "paywall", reason: "Cursor's included usage is used up and it asks for on-demand usage." },
  { pattern: /upgrade your plan|upgrade to (pro|ultra|super|premium)/i, kind: "paywall", reason: "Cursor asks to upgrade the plan." },
  { pattern: /additional usage (limit|credits)|spend limit/i, kind: "paywall", reason: "Cursor hit a spend limit." },
  { pattern: /usage[ _]limit[ _](exceeded|hit|reached)|you'?ve hit your (usage )?limit|limit hit/i, kind: "paywall", reason: "Cursor reports its usage limit is reached." },
  { pattern: /out of (usage|credits)|insufficient (credits|balance)|payment required|\b402\b/i, kind: "paywall", reason: "Cursor reports no usage left." },
  { pattern: /too many requests|rate limit(ed)?\b|\b429\b/i, kind: "window", reason: "Cursor is rate limiting requests." },
];

/** Order matters: usage-limit (with "purchase more credits" in the same message) must win over the credits/paywall rule. */
const CODEX_TEXT_RULES: TextRule[] = [
  { pattern: /you'?ve hit your (weekly|7-day)/i, kind: "weekly", reason: "Codex's weekly limit is used up." },
  { pattern: /you'?ve hit your usage limit|usage_limit_reached|usage limit (reached|exceeded)/i, kind: "window", reason: "Codex's usage limit is used up; it resets by itself." },
  { pattern: /not included in your plan|usage_not_included|insufficient_quota|exceeded your current quota|purchase (more )?credits|payment required|\b402\b/i, kind: "paywall", reason: "Codex asks for credits or a different plan." },
  { pattern: /too many requests|rate limit(ed)?\b|\b429\b/i, kind: "window", reason: "Codex is rate limiting requests." },
];

/**
 * Scans error text. Call it only on error output (stderr, error events, failed results),
 * never on the agent's normal prose, which may mention limits while writing code.
 */
export function classifyErrorText(tool: Tool, text: string): LimitHit | undefined {
  const agentRules =
    tool === "claude" ? CLAUDE_TEXT_RULES : tool === "cursor" ? CURSOR_TEXT_RULES : tool === "codex" ? CODEX_TEXT_RULES : [];
  const rules = [...agentRules, ...AUTH_RULES];
  for (const rule of rules) {
    if (rule.pattern.test(text)) return { tool, kind: rule.kind, reason: `${rule.reason} Message: ${firstLine(text)}` };
  }
  return undefined;
}

function firstLine(text: string): string {
  const line = text.trim().split("\n").find((l) => l.trim().length > 0) ?? "";
  return line.length > 240 ? `${line.slice(0, 237)}…` : line;
}

/** Thrown through the pipeline so every layer stops and the run reports the limit. */
export class LimitReachedError extends Error {
  constructor(readonly hit: LimitHit) {
    super(`${hit.tool}: ${hit.reason}`);
    this.name = "LimitReachedError";
  }
}

/**
 * How long a tool stays paused after a hit. Window/weekly limits wait for their reset.
 * Paywall and overage pause until you run `nightshift resume`, because the monthly
 * budget is what ran out and only you should decide what happens next.
 */
export function pauseUntil(hit: LimitHit, now: Date, windowEnd: Date): Date | "manual" {
  if (hit.kind === "paywall" || hit.kind === "overage" || hit.kind === "auth") return "manual";
  if (hit.resetsAt && hit.resetsAt.getTime() > now.getTime()) return hit.resetsAt;
  if (hit.kind === "weekly") return new Date(now.getTime() + 24 * 3600_000);
  return windowEnd.getTime() > now.getTime() ? windowEnd : new Date(now.getTime() + 3600_000);
}

/**
 * An OpenAI-compatible server's HTTP error, as a limit when it is one: 429 waits (Retry-After, else
 * an hour), 402 is a paywall, 401/403 means the key is missing or wrong. Anything else is not a limit.
 */
export function classifyHttpStatus(tool: Tool, status: number, body: string, retryAfter: string | null, now = new Date()): LimitHit | undefined {
  const msg = firstLine(body) || `HTTP ${status}`;
  if (status === 429) {
    const secs = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined;
    const at = secs !== undefined ? new Date(now.getTime() + secs * 1000) : retryAfter && !Number.isNaN(Date.parse(retryAfter)) ? new Date(retryAfter) : new Date(now.getTime() + 3600_000);
    return { tool, kind: "window", reason: `The model server is rate limiting requests. Message: ${msg}`, resetsAt: at };
  }
  if (status === 402) return { tool, kind: "paywall", reason: `The model server asks for payment. Message: ${msg}` };
  if (status === 401 || status === 403) return { tool, kind: "auth", reason: `The model server refused the API key. Message: ${msg}` };
  return undefined;
}
