import { describe, expect, it } from "vitest";
import { identityHint, remoteAccess, scheduledNodeCheck } from "./checks.js";

describe("remoteAccess", () => {
  it("maps ok", () => {
    expect(remoteAccess({ ok: true, out: "abc", timedOut: false })).toEqual({ ok: true, kind: "ok", detail: "no prompt needed" });
  });

  it("maps auth output with gh auth setup-git hint", () => {
    const r = remoteAccess({ ok: false, out: "Authentication failed for https://github.com/x/y", timedOut: false });
    expect(r.ok).toBe(false);
    expect(r.kind).toBe("auth");
    expect(r.detail).toContain("gh auth setup-git");
  });

  it("maps network output and timedOut without gh hint", () => {
    const net = remoteAccess({ ok: false, out: "Could not resolve host: github.com", timedOut: false });
    expect(net.kind).toBe("network");
    expect(net.detail).not.toContain("gh auth setup-git");
    expect(net.detail).toContain("not a sign-in problem");

    const timed = remoteAccess({ ok: false, out: "still waiting", timedOut: true });
    expect(timed.kind).toBe("network");
    expect(timed.detail).not.toContain("gh auth setup-git");
  });

  it("maps other output", () => {
    const r = remoteAccess({ ok: false, out: "fatal: something else went wrong", timedOut: false });
    expect(r.kind).toBe("other");
    expect(r.detail).toContain("something else");
  });
});

describe("identityHint", () => {
  it("returns undefined when both are set", () => {
    expect(identityHint("Ada", "ada@example.com")).toBeUndefined();
  });

  it("returns git config commands when either is missing", () => {
    const hint = identityHint("", "");
    expect(hint).toContain("git config --global user.name");
    expect(hint).toContain("user.email");
    expect(identityHint("Ada", "")).toContain("user.email");
    expect(identityHint("", "a@b.c")).toContain("user.name");
  });
});

describe("scheduledNodeCheck", () => {
  it("fails with a nightshift install hint when the binary is missing", () => {
    const r = scheduledNodeCheck({
      installed: true,
      jobNode: "/opt/homebrew/Cellar/node@22/22.1.0/bin/node",
      exists: false,
      currentVersion: "22.3.0",
    });
    expect(r.ok).toBe(false);
    expect(r.info).toBe(false);
    expect(r.detail).toContain("nightshift install");
    expect(r.detail).toContain("/opt/homebrew/Cellar/node@22/22.1.0/bin/node");
  });

  it("is info-only when there is no installed job or no jobNode", () => {
    const noJob = scheduledNodeCheck({ installed: false, exists: false, currentVersion: "22.3.0" });
    expect(noJob.ok).toBe(false);
    expect(noJob.info).toBe(true);

    const noNode = scheduledNodeCheck({ installed: true, exists: false, currentVersion: "22.3.0" });
    expect(noNode.ok).toBe(false);
    expect(noNode.info).toBe(true);
  });

  it("fails with the hint when the job node has a different major", () => {
    const r = scheduledNodeCheck({
      installed: true,
      jobNode: "/opt/homebrew/opt/node@20/bin/node",
      exists: true,
      version: "v20.1.0",
      currentVersion: "22.3.0",
    });
    expect(r.ok).toBe(false);
    expect(r.info).toBe(false);
    expect(r.detail).toContain("nightshift install");
  });

  it("is ok when the job node has the same major as this terminal", () => {
    const r = scheduledNodeCheck({
      installed: true,
      jobNode: "/opt/homebrew/opt/node@22/bin/node",
      exists: true,
      version: "v22.9.0",
      currentVersion: "22.3.0",
    });
    expect(r.ok).toBe(true);
    expect(r.info).toBe(false);
  });
});
