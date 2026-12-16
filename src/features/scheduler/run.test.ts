import { describe, expect, it } from "vitest";
import { isEnvironmentError, MAX_NETWORK_REQUEUES } from "./run.command.js";

describe("run", () => {
  it("stops the run when a program is missing, not on ordinary failures", () => {
    expect(isEnvironmentError("spawn claude ENOENT")).toBe(true);
    expect(isEnvironmentError(".git/hooks/pre-push: line 10: bun: command not found")).toBe(true);
    expect(isEnvironmentError("Cursor finished without changing any files.")).toBe(false);
  });

  it("caps network requeues at 3 and does not treat DNS failures as environment errors", () => {
    expect(MAX_NETWORK_REQUEUES).toBe(3);
    expect(isEnvironmentError("Could not resolve host: github.com")).toBe(false);
  });
});
