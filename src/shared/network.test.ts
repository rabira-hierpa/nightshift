import { describe, expect, it, vi } from "vitest";
import type { RunResult } from "./proc.js";
import { isAuthError, isTransientNetworkError, runWithNetworkRetry } from "./network.js";

const fail = (stderr: string, extra: Partial<RunResult> = {}): RunResult => ({
  code: 1,
  signal: null,
  stdout: "",
  stderr,
  timedOut: false,
  stoppedEarly: false,
  ...extra,
});

const ok = (): RunResult => ({
  code: 0,
  signal: null,
  stdout: "ok",
  stderr: "",
  timedOut: false,
  stoppedEarly: false,
});

describe("isTransientNetworkError / isAuthError", () => {
  it("is true for transient network samples", () => {
    expect(isTransientNetworkError("fatal: unable to access ...: Could not resolve host: github.com")).toBe(true);
    expect(isTransientNetworkError("Connection reset by peer")).toBe(true);
    expect(isTransientNetworkError("ssh: connect to host github.com port 22: Operation timed out")).toBe(true);
    expect(isTransientNetworkError("error connecting to api.github.com")).toBe(true);
    expect(isTransientNetworkError("HTTP 503")).toBe(true);
    expect(isTransientNetworkError("EAI_AGAIN")).toBe(true);
  });

  it("is false for auth, ECONNREFUSED, and ordinary failures", () => {
    expect(isTransientNetworkError("Authentication failed for https://github.com/x/y")).toBe(false);
    expect(isTransientNetworkError("could not read Username ... terminal prompts disabled")).toBe(false);
    expect(isTransientNetworkError("Permission denied (publickey)")).toBe(false);
    expect(isTransientNetworkError("ECONNREFUSED")).toBe(false);
    expect(isTransientNetworkError("merge conflict")).toBe(false);
  });

  it("isAuthError is true for the auth samples", () => {
    expect(isAuthError("Authentication failed for https://github.com/x/y")).toBe(true);
    expect(isAuthError("could not read Username ... terminal prompts disabled")).toBe(true);
    expect(isAuthError("Permission denied (publickey)")).toBe(true);
  });
});

describe("runWithNetworkRetry", () => {
  it("retries transient twice then succeeds", async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const runner = vi.fn(async () => {
      calls++;
      return calls < 3 ? fail("Could not resolve host: github.com") : ok();
    });
    const res = await runWithNetworkRetry("git", ["fetch"], { cwd: "." }, {
      runner: runner as never,
      sleep: async (ms) => void sleeps.push(ms),
    });
    expect(calls).toBe(3);
    expect(res.code).toBe(0);
    expect(res.transient).toBe(false);
    expect(sleeps).toEqual([2000, 10000]);
  });

  it("returns transient true when always failing", async () => {
    const runner = vi.fn(async () => fail("Connection reset by peer"));
    const res = await runWithNetworkRetry("git", ["fetch"], { cwd: "." }, {
      runner: runner as never,
      sleep: async () => undefined,
    });
    expect(runner).toHaveBeenCalledTimes(3);
    expect(res.transient).toBe(true);
  });

  it("does not retry auth failures", async () => {
    const runner = vi.fn(async () => fail("Authentication failed for https://github.com/x/y"));
    const res = await runWithNetworkRetry("git", ["fetch"], { cwd: "." }, {
      runner: runner as never,
      sleep: async () => undefined,
    });
    expect(runner).toHaveBeenCalledTimes(1);
    expect(res.transient).toBe(false);
  });

  it("treats timedOut as transient", async () => {
    const runner = vi.fn(async () => fail("", { timedOut: true }));
    const res = await runWithNetworkRetry("git", ["fetch"], { cwd: "." }, {
      runner: runner as never,
      sleep: async () => undefined,
    });
    expect(runner).toHaveBeenCalledTimes(3);
    expect(res.transient).toBe(true);
  });
});
