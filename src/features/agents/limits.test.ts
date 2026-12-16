import { describe, expect, it } from "vitest";
import { classifyClaudeRateLimit, classifyErrorText, epochToDate, normalizeUtilization, pauseUntil } from "./limits.js";

describe("classifyClaudeRateLimit", () => {
  it("lets normal traffic through", () => {
    expect(classifyClaudeRateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.4 })).toBeUndefined();
    expect(classifyClaudeRateLimit({ status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.9 })).toBeUndefined();
  });

  it("stops the moment paid overage is in use, even while allowed", () => {
    const hit = classifyClaudeRateLimit({ status: "allowed", isUsingOverage: true });
    expect(hit?.kind).toBe("overage");
    expect(classifyClaudeRateLimit({ status: "allowed", overageInUse: true })?.kind).toBe("overage");
  });

  it("maps rejected limits to window, weekly and paywall", () => {
    const reset = 1_800_000_000;
    const w = classifyClaudeRateLimit({ status: "rejected", rateLimitType: "five_hour", resetsAt: reset });
    expect(w?.kind).toBe("window");
    expect(w?.resetsAt?.getTime()).toBe(reset * 1000);
    expect(classifyClaudeRateLimit({ status: "rejected", rateLimitType: "seven_day_opus" })?.kind).toBe("weekly");
    expect(classifyClaudeRateLimit({ status: "rejected", rateLimitType: "overage" })?.kind).toBe("paywall");
  });
});

describe("classifyErrorText", () => {
  it("reads Claude Code's documented limit messages", () => {
    expect(classifyErrorText("claude", "You've hit your session limit · resets 3pm")?.kind).toBe("window");
    expect(classifyErrorText("claude", "You've hit your weekly limit")?.kind).toBe("weekly");
    expect(classifyErrorText("claude", "You've hit your monthly spend limit")?.kind).toBe("paywall");
    expect(classifyErrorText("claude", "Credit balance is too low")?.kind).toBe("paywall");
  });

  it("reads Cursor's paywall messages", () => {
    expect(classifyErrorText("cursor", '{"code":"usage_limit_exceeded","message":"On-demand usage is required."}')?.kind).toBe("paywall");
    expect(classifyErrorText("cursor", "Upgrade your plan to continue")?.kind).toBe("paywall");
    expect(classifyErrorText("cursor", "Limit Hit - Switch to Auto")?.kind).toBe("paywall");
    expect(classifyErrorText("cursor", "429 Too Many Requests")?.kind).toBe("window");
  });

  it("reads Codex's usage limits", () => {
    expect(
      classifyErrorText(
        "codex",
        "You've hit your usage limit. Upgrade to Pro (https://openai.com/chatgpt/pricing), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 4:28 PM.",
      )?.kind,
    ).toBe("window");
    expect(classifyErrorText("codex", "You've hit your weekly usage limit")?.kind).toBe("weekly");
    expect(classifyErrorText("codex", '{"error":{"code":"insufficient_quota"}}')?.kind).toBe("paywall");
    expect(classifyErrorText("codex", "Codex is not included in your plan")?.kind).toBe("paywall");
    expect(classifyErrorText("codex", "429 Too Many Requests")?.kind).toBe("window");
    expect(classifyErrorText("codex", "Not logged in")?.kind).toBe("auth");
    expect(classifyErrorText("codex", "TypeError: x is undefined")).toBeUndefined();
  });

  it("ignores ordinary failures", () => {
    expect(classifyErrorText("cursor", "TypeError: cannot read properties of undefined")).toBeUndefined();
    expect(classifyErrorText("claude", "ENOENT: no such file")).toBeUndefined();
  });
});

describe("helpers", () => {
  it("accepts epoch seconds or milliseconds", () => {
    expect(epochToDate(1_800_000_000)?.getTime()).toBe(1_800_000_000_000);
    expect(epochToDate(1_800_000_000_000)?.getTime()).toBe(1_800_000_000_000);
    expect(epochToDate(undefined)).toBeUndefined();
  });

  it("normalizes utilization to 0–1", () => {
    expect(normalizeUtilization(0.42)).toBe(0.42);
    expect(normalizeUtilization(85)).toBe(0.85);
  });

  it("pauses paywalls until a manual resume, windows until reset", () => {
    const now = new Date("2026-12-02T10:00:00Z");
    const end = new Date("2026-12-02T13:00:00Z");
    expect(pauseUntil({ tool: "cursor", kind: "paywall", reason: "" }, now, end)).toBe("manual");
    expect(pauseUntil({ tool: "claude", kind: "overage", reason: "" }, now, end)).toBe("manual");
    const reset = new Date("2026-12-02T11:30:00Z");
    expect(pauseUntil({ tool: "claude", kind: "window", reason: "", resetsAt: reset }, now, end)).toEqual(reset);
    expect(pauseUntil({ tool: "claude", kind: "window", reason: "" }, now, end)).toEqual(end);
  });
});
